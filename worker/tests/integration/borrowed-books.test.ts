import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { Hono } from "hono";
import app from "../../src/index";
import { userBorrowedBooksRoutes } from "../../src/routes/userBorrowedBooks";
import type { Env } from "../../src/utils/env";
import { createMockKV } from "../helpers/mockKv";
import { watchKvOps } from "../helpers/kvOps";
import { authTokenKey, seedAuthToken } from "../helpers/auth";
import { rateLimitBindings } from "../helpers/rateLimitBindings";
import { BoolFlag, kvKeys, type FamilyRecord } from "../../src/kv/schema";
import { USER1, USER2 } from "../helpers/ids";

/**
 * `GET /api/user/:id/borrowed-books` — the ids of the books the caller has
 * borrowed, from `borrowedbooks:{userId}`. How that key gets written is
 * `borrowedBooksMemory.test.ts`; corrupt shapes are
 * `tests/unit/borrowedBooks.test.ts`.
 *
 * ORDER: 401 (global `authMiddleware`) → 400 (path format) → 403 (another user's
 * id) → one read → `200 { data: { bookIds } }`. The handler never answers 404:
 * clients read `NOT_FOUND` as "this Worker predates the route", so no record and
 * a corrupt one are both `[]`. There is no per-user ceiling of its own.
 *
 * SELF ONLY. Two members of one family still cannot read each other's list; the
 * refusal is the same 403 whether or not the target has one.
 *
 * Requests are production-shaped: no DEV_MODE, the Rate Limiting binding stubs and
 * a unique `cf-connecting-ip` per call. The handler's own 401 is reached by
 * mounting the route without the global middleware ("handler guard").
 */

const PATH = `/api/user/${USER1}/borrowed-books`;
const LIST_KEY = kvKeys.borrowedBooks(USER1);
const BOOK_IDS = ["210439468000101", "210439468000102"];
const FAMILY_ID = "abcd-1234";

let kv: KVNamespace;
let ipCounter = 0;

function get(path: string, token?: string): Promise<Response> {
  ipCounter += 1;
  const headers: Record<string, string> = {
    "cf-connecting-ip": `10.47.0.${ipCounter}`,
  };
  if (token) headers["Authorization"] = `Bearer ${token}`;
  return Promise.resolve(
    app.request(path, { headers }, { KV: kv, ...rateLimitBindings() }),
  );
}

function seedList(raw = JSON.stringify({ bookIds: BOOK_IDS })): Promise<void> {
  return kv.put(LIST_KEY, raw);
}

async function seedSharedFamily(): Promise<void> {
  const member = (userId: string) => ({
    userId,
    displayName: "Member",
    canLend: BoolFlag.TRUE,
  });
  const record: FamilyRecord = {
    familyId: FAMILY_ID,
    ownerId: USER1,
    members: [member(USER1), member(USER2)],
    maxMembers: 2,
    createdAt: "2026-03-01T12:00:00.000Z",
  };
  await kv.put(kvKeys.family(FAMILY_ID), JSON.stringify(record));
  await kv.put(kvKeys.member(USER1), FAMILY_ID);
  await kv.put(kvKeys.member(USER2), FAMILY_ID);
}

beforeEach(() => {
  kv = createMockKV();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("GET /api/user/:id/borrowed-books", () => {
  it("returns the remembered ids in stored order", async () => {
    const token = await seedAuthToken(kv, USER1);
    await seedList();

    const res = await get(PATH, token);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { bookIds: BOOK_IDS } });
  });

  it.each([
    { label: "no record", raw: null },
    { label: "a corrupt record", raw: "{not json" },
  ])(
    "answers 200 with an empty list for $label, never 404",
    async ({ raw }) => {
      const token = await seedAuthToken(kv, USER1);
      if (raw !== null) await seedList(raw);

      const res = await get(PATH, token);

      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ data: { bookIds: [] } });
    },
  );

  it("reads only the token and the list, and writes nothing", async () => {
    const token = await seedAuthToken(kv, USER1);
    await seedList();
    const ops = watchKvOps(kv);

    expect((await get(PATH, token)).status).toBe(200);

    expect(ops.getKeys()).toEqual([await authTokenKey(token), LIST_KEY]);
    expect(ops.writeTrail()).toEqual([]);
  });

  it("answers 401 without a token", async () => {
    await seedList();

    const res = await get(PATH);

    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ error: { code: "UNAUTHORIZED" } });
  });

  it.each([
    { label: "a stranger", inFamily: false },
    { label: "a member of the same family", inFamily: true },
  ])(
    "refuses $label with 403 and never reads the list",
    async ({ inFamily }) => {
      if (inFamily) await seedSharedFamily();
      await seedList();
      const token = await seedAuthToken(kv, USER2);
      const ops = watchKvOps(kv);

      const res = await get(PATH, token);

      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({
        error: {
          code: "FORBIDDEN",
          message: "Cannot access another user's data",
        },
      });
      expect(ops.getKeys()).toEqual([await authTokenKey(token)]);
    },
  );

  it("answers 400 INVALID_USER_ID for a malformed id", async () => {
    const token = await seedAuthToken(kv, USER1);

    const res = await get("/api/user/not-an-id/borrowed-books", token);

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      error: { code: "INVALID_USER_ID" },
    });
  });
});

describe("GET /api/user/:id/borrowed-books — handler guard", () => {
  it("answers 401 UNAUTHORIZED with no authenticated caller and touches no KV key", async () => {
    const bare = new Hono<{ Bindings: Env }>().route(
      "/api/user",
      userBorrowedBooksRoutes,
    );
    await seedList();
    const ops = watchKvOps(kv);

    const res = await bare.request(PATH, {}, { KV: kv });

    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({
      error: { code: "UNAUTHORIZED", message: "Authentication required" },
    });
    expect(ops.getKeys()).toEqual([]);
  });
});
