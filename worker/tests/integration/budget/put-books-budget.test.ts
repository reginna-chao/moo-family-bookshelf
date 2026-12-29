/**
 * KV operation budget — PUT /api/user/{id}/books, and PATCH with public shelves.
 *
 * WHAT THIS FILE IS (issue #162). It pins the EXACT number AND identity of the
 * KV reads/writes one personal-shelf save performs TODAY, so any change to this
 * hot path's KV bill fails a test and has to be changed on purpose. It is a
 * tripwire, not a statement that the current bill is correct.
 *
 * WHY THE ANNOTATION BELOW MATTERS. Several pinned entries ARE the waste that
 * issue #160 exists to remove. Without saying so here, a later implementer
 * reads a test-backed set of numbers as the right answer and preserves them —
 * the same mechanism by which the "known limitation" comment in
 * middleware/rateLimit.ts stopped reading as a debt note and started reading as
 * a permanent authorisation. #162 exists to stop that repeating.
 *
 * PER-KEY CLASSIFICATION
 * - Per-IP counter — REMOVED by #160 item 1. The standard tier is now counted
 *   by Cloudflare's native Rate Limiting binding (the `rateLimit` middleware): zero KV
 *   operations, so `ratelimit:{ip}:{minuteBucket}` is gone from both arrays.
 *   The binding call it was replaced by is pinned in `calls` below instead.
 * - `ratelimit:user:put-books:{userId}:{hourBucket}` — 1 get
 *   (peekPerUserRateLimit) + 1 put (chargePerUserRateLimit); scope
 *   "put-books", ceiling 30 per 3600s (routes/user.ts, `putUserBooksRoute`).
 *   Note the HOURLY bucket index — it is
 *   `floor(now / 3_600_000)`, not the per-minute index the other budgets use,
 *   and that is exactly why this pair SURVIVED #160 item 1: the platform
 *   accepts only a 10s or 60s period and this Worker configures 60
 *   (BINDING_PERIOD_SECONDS), so every hourly ceiling stays on KV BY DESIGN.
 *   It is not leftover waste, and the next reader must not
 *   "finish the job" by deleting it — see `bindingForWindow` in
 *   middleware/rateLimit.ts. The key stays on the AUTHENTICATED caller, never
 *   on a body/path target id (security-ux Invariant 6).
 * - `token:{hash}` — auth middleware (`authMiddleware`, middleware/auth.ts). Real cost.
 * - `token:deleting:{callerId}` — `accountDeletionGuard`'s one post-handler read on every
 *   authenticated non-GET (#468). Real cost: it is how a new route is covered with nothing to add.
 * - `user:{userId}` (get `getUserBooksRecord`, put `putUserBooksRecord`),
 *   `member:{userId}` (`getMemberFamilyId`) and `publicshelves:{userId}`
 *   (`getPublicShelves`) — three parallel reads plus the
 *   record write. Real cost, NOT part of #160: the pointer read is what keeps a
 *   stale books save from resurrecting a revoked share token.
 * - `family:{familyId}` — resolveDisplayName (routes/user.ts, reached from
 *   `putUserBooksRoute`) because the caller is in a family; the family record is authoritative
 *   for displayName. Real cost, NOT part of #160. A caller with no
 *   `member:{userId}` entry does not pay it.
 *
 * PUBLIC SHELVES. The first case seeds none, deliberately: no
 * `publicshelves:{userId}` record and no legacy `publicSharing` field, so
 * `refreshPublicSnapshots` (services/publicShelf.ts) does nothing and the numbers
 * are the FLOOR of a books save. Each unexpired shelf then adds one read (is its
 * snapshot still there?) and one write (the refresh), so five shelves cost 12 / 7 on
 * PUT and 11 / 7 on PATCH, which reads no family record unless it renames. An
 * expired shelf adds nothing. The snapshot keys are compared as a set: they run in
 * parallel, so their order is not part of the budget.
 *
 * THE RATE LIMITING BINDINGS ARE INJECTED, deliberately: every production
 * deploy carries all four (worker/wrangler.toml), and a request sent without
 * them falls back to the KV counters — which would re-pin numbers no deployed
 * Worker produces. See tests/helpers/rateLimitBindings.ts.
 *
 * NO DEV_MODE ON THE MEASURED REQUEST, deliberately: both rate-limit layers
 * short-circuit under it (`rateLimit`, `enforcePerUserRateLimit`), which would hide the per-IP
 * binding call pinned in `calls` AND the hourly counter's get + put. See the
 * scope caveat at the end of tests/helpers/kvOps.ts.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import app from "../../../src/index";
import { createMockKV } from "../../helpers/mockKv";
import { watchKvOps } from "../../helpers/kvOps";
import { createRateLimitBindings } from "../../helpers/rateLimitBindings";
import { seedAuthToken } from "../../helpers/auth";
import { hashAuthToken } from "../../../src/utils/crypto";
import {
  BoolFlag,
  kvKeys,
  MAX_PUBLIC_SHELVES,
  type BookEntry,
  type FamilyRecord,
  type PublicShelf,
  type UserBooksRecord,
} from "../../../src/kv/schema";
import { writePublicSnapshot } from "../../../src/services/publicShelf";
import { USER1, USER2 } from "../../helpers/ids";

const FAMILY_ID = "abcd-1234";
const PATH = `/api/user/${USER1}/books`;
/** Unique per file so the per-IP counter cannot be shared with another suite. */
const CALLER_IP = "10.0.0.5";
const PINNED_NOW = Date.parse("2026-03-01T12:00:00.000Z");
/** The "put-books" scope uses a 3600s window (routes/user.ts, `putUserBooksRoute`). */
const HOUR_BUCKET = Math.floor(PINNED_NOW / 3_600_000);

/** Real-shaped (12+ digit) bookIds: PUT drops a NEW short id (`dropNewMalformedBookIds`),
 *  so a short one would measure a save that discards half its payload. */
const STORED_BOOK_ID = "210439468000101";
const NEW_BOOK_ID = "210439468000102";

let kv: KVNamespace;

/** Book shape accepted by parseBooks (routes/user.ts); "" coverUrl is valid. */
function book(bookId: string, isShared: BoolFlag): BookEntry {
  return {
    bookId,
    title: `Title ${bookId}`,
    author: "Author",
    isbn: "",
    coverUrl: "",
    readmooUrl: "",
    category: "",
    isShared,
  };
}

/** Caller in a 2-member family with an existing books record; returns their token. */
async function seedMemberWithBooks(): Promise<string> {
  const family: FamilyRecord = {
    familyId: FAMILY_ID,
    ownerId: USER1,
    members: [
      { userId: USER1, displayName: "Alice", canLend: BoolFlag.TRUE },
      { userId: USER2, displayName: "Bob", canLend: BoolFlag.TRUE },
    ],
    maxMembers: 2,
    createdAt: new Date(PINNED_NOW).toISOString(),
  };
  await kv.put(kvKeys.family(FAMILY_ID), JSON.stringify(family));
  await kv.put(kvKeys.member(USER1), FAMILY_ID);
  await kv.put(kvKeys.member(USER2), FAMILY_ID);

  const existing: UserBooksRecord = {
    schemaVersion: 1,
    userId: USER1,
    displayName: "Alice",
    books: [book(STORED_BOOK_ID, BoolFlag.FALSE)],
    lastUpdated: new Date(PINNED_NOW).toISOString(),
  };
  await kv.put(kvKeys.user(USER1), JSON.stringify(existing));

  return seedAuthToken(kv, USER1);
}

/** The production maximum of shelves, each with its snapshot; `expired` turns the first one expired. */
async function seedFullShelves(expired: boolean): Promise<string[]> {
  const shelves = Array.from(
    { length: MAX_PUBLIC_SHELVES },
    (_, i): PublicShelf => ({
      shelfId: `0000000${i}-0000-4000-8000-000000000000`,
      shareToken: String(i).repeat(32),
      title: `Shelf ${i}`,
      expiresDays: null,
      createdAt: PINNED_NOW,
      expiresAt: null,
      selectionMode: "all-shared",
    }),
  );
  for (const shelf of shelves)
    await writePublicSnapshot(kv, USER1, shelf, [
      book(STORED_BOOK_ID, BoolFlag.TRUE),
    ]);
  if (expired) {
    shelves[0] = { ...shelves[0], expiresDays: 7, expiresAt: PINNED_NOW - 1 };
  }
  await kv.put(kvKeys.publicShelves(USER1), JSON.stringify({ shelves }));
  return shelves
    .slice(expired ? 1 : 0)
    .map((shelf) => kvKeys.publicShelf(shelf.shareToken));
}

const PUT_BODY = {
  books: [
    book(STORED_BOOK_ID, BoolFlag.TRUE),
    book(NEW_BOOK_ID, BoolFlag.FALSE),
  ],
};
const PATCH_BODY = {
  changes: [{ bookId: STORED_BOOK_ID, isShared: BoolFlag.TRUE }],
};

/** The measured request plus the binding calls it made. */
async function measuredRequest(
  token: string,
  method = "PUT",
  body: unknown = PUT_BODY,
) {
  const { bindings, calls } = createRateLimitBindings();
  const res = await app.request(
    PATH,
    {
      method,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
        "cf-connecting-ip": CALLER_IP,
      },
      body: JSON.stringify(body),
    },
    { KV: kv, ...bindings },
  );
  return { res, calls };
}

beforeEach(() => {
  kv = createMockKV();
  // Pin Date so the hourly counter's bucket index in the expected keys is exact.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(PINNED_NOW);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("KV budget: PUT /api/user/:id/books", () => {
  it("performs exactly 7 KV reads and 2 KV writes for a family member with no public shelves", async () => {
    const token = await seedMemberWithBooks();

    const ops = watchKvOps(kv);
    const { res, calls } = await measuredRequest(token);

    expect(res.status).toBe(200);

    expect(ops.getKeys()).toEqual([
      // auth middleware, `authMiddleware`
      kvKeys.authToken(await hashAuthToken(token)),
      // HOURLY per-userId counter read, `peekPerUserRateLimit` — on KV by design
      // (BINDING_PERIOD_SECONDS is 60; no binding serves an hour).
      `ratelimit:user:put-books:${USER1}:${HOUR_BUCKET}`,
      // handler, `putUserBooksRoute` — three parallel reads, recorded in array order
      kvKeys.user(USER1),
      kvKeys.member(USER1),
      kvKeys.publicShelves(USER1),
      // resolveDisplayName — only paid by a caller in a family
      kvKeys.family(FAMILY_ID),
      // accountDeletionGuard, after the handler
      kvKeys.accountDeleting(USER1),
    ]);

    expect(ops.putKeys()).toEqual([
      // HOURLY per-userId counter write, `chargePerUserRateLimit` — same design note.
      `ratelimit:user:put-books:${USER1}:${HOUR_BUCKET}`,
      // handler, `putUserBooksRecord` — the rebuilt books record
      kvKeys.user(USER1),
    ]);

    // No public shelves seeded, so no snapshot write and no snapshot delete.
    expect(ops.deleteKeys()).toEqual([]);

    // Only the per-IP tier moved off KV: exactly ONE binding call, while the
    // hourly `put-books` pair stays in the arrays above.
    expect(calls).toEqual([
      { name: "RATE_LIMIT_60_PER_MIN", key: `ratelimit:${CALLER_IP}` },
    ]);
  });
});

describe("KV budget: saving books with public shelves", () => {
  const SAVES = [
    { method: "PUT", body: PUT_BODY, familyReads: 1, floor: [7, 2] },
    { method: "PATCH", body: PATCH_BODY, familyReads: 0, floor: [6, 2] },
  ];
  const CASES = SAVES.flatMap((save) => [
    { ...save, label: "five unexpired shelves", expired: false, live: 5 },
    { ...save, label: "one of five expired", expired: true, live: 4 },
  ]);

  it.each(CASES)(
    "$method with $label adds one read and one write per unexpired shelf",
    async ({ method, body, familyReads, floor, expired, live }) => {
      const token = await seedMemberWithBooks();
      const snapshotKeys = await seedFullShelves(expired);
      expect(snapshotKeys).toHaveLength(live);

      const ops = watchKvOps(kv);
      const { res } = await measuredRequest(token, method, body);
      expect(res.status).toBe(200);

      const counter = `ratelimit:user:put-books:${USER1}:${HOUR_BUCKET}`;
      expect(ops.getKeys().sort()).toEqual(
        [
          kvKeys.authToken(await hashAuthToken(token)),
          counter,
          kvKeys.user(USER1),
          kvKeys.member(USER1),
          kvKeys.publicShelves(USER1),
          ...Array.from({ length: familyReads }, () =>
            kvKeys.family(FAMILY_ID),
          ),
          kvKeys.accountDeleting(USER1),
          ...snapshotKeys,
        ].sort(),
      );
      expect(ops.putKeys().sort()).toEqual(
        [counter, kvKeys.user(USER1), ...snapshotKeys].sort(),
      );
      expect(ops.deleteKeys()).toEqual([]);
      // The totals docs/architecture.md states, spelled out.
      expect([ops.getKeys().length, ops.putKeys().length]).toEqual([
        floor[0] + live,
        floor[1] + live,
      ]);
    },
  );
});
