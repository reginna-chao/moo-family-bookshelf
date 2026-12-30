/**
 * The optional access code of a public shelf, end to end: `accessCodeEnabled` on
 * create and update, the renewal in reset-token, and the check on the anonymous
 * `GET /api/public/:shareToken` (`X-Shelf-Code`). The code functions on their own:
 * `worker/tests/unit/publicShelfAccess.test.ts`.
 *
 * What the check is compared with: the shelf in the owner's LIST, never the
 * snapshot. `public:{token}` must not hold the code, and switching a code on
 * closes the link even when the snapshot write after it fails.
 *
 * Order on the public read: snapshot → `expiresAt` → list → deletion mark → code →
 * `user:{userId}`. A dead link therefore answers the same 404 with any header, so
 * the 403 never tells a visitor more than "this link is live", and a refused
 * visitor costs no read of the book record. The read trails pin both.
 *
 * 403 bodies: compared whole, plus the owner's details are searched for in the raw
 * text. The 200 of the same shelf does carry them, which keeps that search honest.
 *
 * `UNUSABLE`: values corrupted or hand-edited KV data can hold. They are present,
 * so the link stays closed for everyone until the owner resets it or switches the
 * code off.
 *
 * KV assertions run with DEV_MODE, which skips the rate limits: the handler alone is
 * pinned. The hourly write limit's own counter is covered by its own case.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import app from "../../src/index";
import { createMockKV } from "../helpers/mockKv";
import { seedAuthToken, authTokenKey } from "../helpers/auth";
import { failFirstWriteTo, watchKvOps } from "../helpers/kvOps";
import { rateLimitBindings } from "../helpers/rateLimitBindings";
import { ALICE } from "../helpers/ids";
import {
  BoolFlag,
  kvKeys,
  type BookEntry,
  type PublicShelf,
  type PublicShelvesRecord,
  type UserBooksRecord,
} from "../../src/kv/schema";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

const USER = ALICE;
const SHELVES_PATH = `/api/user/${USER}/public-shelf`;
const UNKNOWN_TOKEN = "f0".repeat(16);
const UNKNOWN_SHELF_ID = "99999999-9999-4999-8999-999999999999";
const TITLE = "Alice 的書單";
const BOOK_ID = "210439468000101";
const CODE_PATTERN = /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{8}$/;
const ON = { accessCodeEnabled: BoolFlag.TRUE };
const OFF = { accessCodeEnabled: BoolFlag.FALSE };
const DAY_MS = 86_400_000;

const REQUIRED_BODY = {
  error: {
    code: "ACCESS_CODE_REQUIRED",
    message: "This public shelf requires an access code",
  },
};
const INVALID_BODY = {
  error: { code: "ACCESS_CODE_INVALID", message: "Incorrect access code" },
};

const UNUSABLE: { label: string; stored: unknown }[] = [
  { label: "null", stored: null },
  { label: "an empty string", stored: "" },
  { label: "a number", stored: 23456789 },
  { label: "a lower-case code", stored: "k7mp3xqt" },
  { label: "a short code", stored: "K7MP3XQ" },
];

const BOOK: BookEntry = {
  bookId: BOOK_ID,
  title: "測試書籍",
  author: "Author",
  isbn: "",
  coverUrl: "https://cdn.readmoo.com/1.jpg",
  readmooUrl: `https://readmoo.com/book/${BOOK_ID}`,
  category: "",
  isShared: BoolFlag.TRUE,
};

/** A shelf that carries a code. */
type ProtectedShelf = PublicShelf & { accessCode: string };

let kv: KVNamespace;
let authToken: string;

async function call(
  method: string,
  path: string,
  body?: unknown,
  env: Record<string, unknown> = { DEV_MODE: "1" },
): Promise<Response> {
  const init: RequestInit = {
    method,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${authToken}`,
    },
  };
  if (body !== undefined) init.body = JSON.stringify(body);
  return app.request(path, init, { KV: kv, ...env });
}

async function dataOf(res: Response, status: number): Promise<Json> {
  expect(res.status).toBe(status);
  return ((await res.json()) as Json).data;
}

async function errorCodeOf(res: Response, status: number): Promise<string> {
  expect(res.status).toBe(status);
  return ((await res.json()) as Json).error.code;
}

async function createShelf(extra: object = {}): Promise<PublicShelf> {
  const res = await call("POST", SHELVES_PATH, {
    title: TITLE,
    expiresDays: null,
    ...extra,
  });
  return (await dataOf(res, 201)).shelf;
}

const createProtected = (extra: object = {}): Promise<ProtectedShelf> =>
  createShelf({ ...ON, ...extra }) as Promise<ProtectedShelf>;

function updateShelf(shelf: PublicShelf, body: unknown): Promise<Response> {
  return call("PUT", `${SHELVES_PATH}/${shelf.shelfId}`, body);
}

async function updated(
  shelf: PublicShelf,
  body: unknown,
): Promise<PublicShelf> {
  return (await dataOf(await updateShelf(shelf, body), 200)).shelf;
}

async function resetLink(
  shelf: PublicShelf,
  body?: unknown,
): Promise<PublicShelf> {
  const path = `${SHELVES_PATH}/${shelf.shelfId}/reset-token`;
  return (await dataOf(await call("POST", path, body), 200)).shelf;
}

/** The anonymous public read; `code` undefined = no header at all. */
async function visit(shareToken: string, code?: string): Promise<Response> {
  const headers: Record<string, string> =
    code === undefined ? {} : { "X-Shelf-Code": code };
  return app.request(
    `/api/public/${shareToken}`,
    { headers },
    { KV: kv, DEV_MODE: "1" },
  );
}

async function listedShelves(): Promise<PublicShelf[]> {
  return (await dataOf(await call("GET", SHELVES_PATH), 200)).shelves;
}

async function storedShelves(): Promise<PublicShelf[]> {
  const record = await kv.get<PublicShelvesRecord>(
    kvKeys.publicShelves(USER),
    "json",
  );
  return record?.shelves ?? [];
}

/** Overwrite the stored code of the only shelf with whatever KV might hold. */
async function storeRawCode(stored: unknown): Promise<void> {
  const [shelf] = await storedShelves();
  await kv.put(
    kvKeys.publicShelves(USER),
    JSON.stringify({ shelves: [{ ...shelf, accessCode: stored }] }),
  );
}

/** A code of the right format that is not `code`. */
function otherCode(code: string): string {
  return (code[0] === "2" ? "3" : "2") + code.slice(1);
}

function moveClockBy(ms: number): void {
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + ms });
}

function ownerRecord(extra: object = {}): UserBooksRecord {
  return {
    schemaVersion: 1,
    userId: USER,
    displayName: "Alice",
    books: [BOOK],
    lastUpdated: "2026-01-01T00:00:00.000Z",
    ...extra,
  };
}

beforeEach(async () => {
  kv = createMockKV();
  authToken = await seedAuthToken(kv, USER);
  await kv.put(kvKeys.user(USER), JSON.stringify(ownerRecord()));
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("Creating a shelf with accessCodeEnabled", () => {
  it("1 returns a code, stores it and shows it in the owner's list", async () => {
    const shelf = await createProtected();

    expect(shelf.accessCode).toMatch(CODE_PATTERN);
    expect(await storedShelves()).toStrictEqual([shelf]);
    expect(await listedShelves()).toStrictEqual([shelf]);
  });

  it.each([
    { label: "0", extra: OFF },
    { label: "no field", extra: {} },
  ])("$label makes a shelf without a code", async ({ extra }) => {
    const shelf = await createShelf(extra);

    expect("accessCode" in shelf).toBe(false);
    expect("accessCode" in (await storedShelves())[0]).toBe(false);
    expect((await visit(shelf.shareToken)).status).toBe(200);
  });

  it("gives every shelf its own code", async () => {
    const first = await createProtected();
    const second = await createProtected();

    expect(second.accessCode).not.toBe(first.accessCode);
    expect((await visit(second.shareToken, first.accessCode)).status).toBe(403);
  });
});

describe("Switching the code of an existing shelf", () => {
  it("1 on its own closes an open link at once", async () => {
    const shelf = await createShelf();
    expect((await visit(shelf.shareToken)).status).toBe(200);

    const next = await updated(shelf, ON);

    expect(next.accessCode).toMatch(CODE_PATTERN);
    expect(next).toStrictEqual({ ...shelf, accessCode: next.accessCode });
    expect(await storedShelves()).toStrictEqual([next]);
    expect((await visit(shelf.shareToken)).status).toBe(403);
    expect((await visit(shelf.shareToken, next.accessCode)).status).toBe(200);
  });

  it("sending 1 again keeps the code", async () => {
    const shelf = await createProtected();

    expect(await updated(shelf, ON)).toStrictEqual(shelf);
    expect(await storedShelves()).toStrictEqual([shelf]);
  });

  it("0 removes the code and opens the link", async () => {
    const shelf = await createProtected();

    const next = await updated(shelf, OFF);

    expect("accessCode" in next).toBe(false);
    expect("accessCode" in (await storedShelves())[0]).toBe(false);
    expect((await visit(shelf.shareToken)).status).toBe(200);
  });

  it("off and on again makes a new code, and the old one stops working", async () => {
    const shelf = await createProtected();
    await updated(shelf, OFF);

    const next = await updated(shelf, ON);

    expect(next.accessCode).toMatch(CODE_PATTERN);
    expect(next.accessCode).not.toBe(shelf.accessCode);
    expect((await visit(shelf.shareToken, shelf.accessCode)).status).toBe(403);
    expect((await visit(shelf.shareToken, next.accessCode)).status).toBe(200);
  });

  it.each([
    { label: "the title", body: { title: "新名稱" } },
    { label: "the deadline", body: { expiresDays: 7 } },
    {
      label: "the picks",
      body: { selectionMode: "explicit", bookIds: [BOOK_ID] },
    },
  ])("changing only $label keeps the code", async ({ body }) => {
    const shelf = await createProtected();

    const next = await updated(shelf, body);

    expect(next).toMatchObject({ ...body, accessCode: shelf.accessCode });
    expect((await visit(shelf.shareToken)).status).toBe(403);
  });

  it("changes the title and the code in one request", async () => {
    const shelf = await createShelf();

    const next = await updated(shelf, { title: "新名稱", ...ON });

    expect(next.title).toBe("新名稱");
    expect(next.accessCode).toMatch(CODE_PATTERN);
  });

  it("leaves the owner's other shelves alone", async () => {
    const open = await createShelf();
    const shelf = await createShelf();

    await updated(shelf, ON);

    expect((await storedShelves())[0]).toStrictEqual(open);
    expect((await visit(open.shareToken)).status).toBe(200);
  });

  it("works on an expired shelf, which then reopens protected", async () => {
    const shelf = await createShelf({ expiresDays: 7 });
    moveClockBy(8 * DAY_MS);

    const next = await updated(shelf, ON);
    expect(next.accessCode).toMatch(CODE_PATTERN);

    await updated(shelf, { expiresDays: 7 });
    expect((await visit(shelf.shareToken)).status).toBe(403);
    expect((await visit(shelf.shareToken, next.accessCode)).status).toBe(200);
  });

  it("already protects the link when the snapshot write after it fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const shelf = await createShelf();
    failFirstWriteTo(kv, "put", kvKeys.publicShelf(shelf.shareToken));

    expect((await updateShelf(shelf, ON)).status).toBe(500);

    expect((await visit(shelf.shareToken)).status).toBe(403);
  });

  it("protects an un-migrated owner's shelf, which had no code until then", async () => {
    const shelf = await createShelf();
    await kv.delete(kvKeys.publicShelves(USER));
    await kv.put(
      kvKeys.user(USER),
      JSON.stringify(ownerRecord({ publicSharing: { shelves: [shelf] } })),
    );
    expect((await visit(shelf.shareToken)).status).toBe(200);

    const next = await updated(shelf, ON);

    expect(await storedShelves()).toStrictEqual([next]);
    expect((await visit(shelf.shareToken)).status).toBe(403);
    expect((await visit(shelf.shareToken, next.accessCode)).status).toBe(200);
  });
});

describe("POST reset-token and the access code", () => {
  it("renews the code together with the link, in the same list write", async () => {
    const shelf = await createProtected();
    const ops = watchKvOps(kv);

    const reset = await resetLink(shelf);

    expect(ops.writeTrail()).toEqual([
      `put ${kvKeys.publicShelf(reset.shareToken)}`,
      `put ${kvKeys.publicShelves(USER)}`,
      `delete ${kvKeys.publicShelf(shelf.shareToken)}`,
    ]);
    expect(reset.accessCode).toMatch(CODE_PATTERN);
    expect(reset.accessCode).not.toBe(shelf.accessCode);
    expect(reset).toStrictEqual({
      ...shelf,
      shareToken: reset.shareToken,
      accessCode: reset.accessCode,
    });
    expect(await storedShelves()).toStrictEqual([reset]);
  });

  it("refuses the old code on the new link, and the old link is gone", async () => {
    const shelf = await createProtected();
    const reset = await resetLink(shelf);

    const oldCode = await visit(reset.shareToken, shelf.accessCode);
    expect(await errorCodeOf(oldCode, 403)).toBe("ACCESS_CODE_INVALID");
    expect((await visit(reset.shareToken, reset.accessCode)).status).toBe(200);
    for (const code of [undefined, shelf.accessCode, reset.accessCode]) {
      const res = await visit(shelf.shareToken, code);
      expect(await errorCodeOf(res, 404)).toBe("PUBLIC_SHELF_NOT_FOUND");
    }
  });

  it("does not add a code to a shelf without one", async () => {
    const reset = await resetLink(await createShelf());

    expect("accessCode" in reset).toBe(false);
    expect("accessCode" in (await storedShelves())[0]).toBe(false);
    expect((await visit(reset.shareToken)).status).toBe(200);
  });

  it("ignores accessCodeEnabled in its body", async () => {
    const protectedShelf = await resetLink(await createProtected(), OFF);
    const openShelf = await resetLink(await createShelf(), ON);

    expect(protectedShelf.accessCode).toMatch(CODE_PATTERN);
    expect("accessCode" in openShelf).toBe(false);
  });
});

describe("An accessCodeEnabled that is not 0 or 1", () => {
  const METHODS = ["POST", "PUT"];
  const VALUES: unknown[] = [
    null,
    true,
    false,
    "1",
    "0",
    "",
    2,
    -1,
    0.5,
    [],
    {},
  ];
  const CASES = METHODS.flatMap((method) =>
    VALUES.map((value) => ({ method, value, shown: JSON.stringify(value) })),
  );
  const pathFor = (method: string) =>
    method === "POST" ? SHELVES_PATH : `${SHELVES_PATH}/${UNKNOWN_SHELF_ID}`;

  it.each(CASES)(
    "$method refuses $shown before the handler touches KV",
    async ({ method, value }) => {
      const ops = watchKvOps(kv);

      const res = await call(method, pathFor(method), {
        title: TITLE,
        expiresDays: 30,
        accessCodeEnabled: value,
      });

      expect(await errorCodeOf(res, 400)).toBe("INVALID_ACCESS_CODE_ENABLED");
      // The auth middleware's read and accountDeletionGuard's; nothing in between.
      expect(ops.getKeys()).toEqual([
        await authTokenKey(authToken),
        kvKeys.accountDeleting(USER),
      ]);
      expect(ops.writeTrail()).toEqual([]);
    },
  );

  it("counts as a sent field, so PUT names it instead of an empty body", async () => {
    const res = await call("PUT", pathFor("PUT"), { accessCodeEnabled: null });

    expect(await errorCodeOf(res, 400)).toBe("INVALID_ACCESS_CODE_ENABLED");
  });

  it.each(METHODS)("%s keeps a protected shelf protected", async (method) => {
    const shelf = await createProtected();
    const path =
      method === "POST" ? SHELVES_PATH : `${SHELVES_PATH}/${shelf.shelfId}`;

    const res = await call(method, path, {
      title: "新名稱",
      expiresDays: null,
      accessCodeEnabled: false,
    });

    expect(res.status).toBe(400);
    expect(await storedShelves()).toStrictEqual([shelf]);
  });

  it.each(METHODS)("%s reports a bad book selection first", async (method) => {
    const res = await call(method, pathFor(method), {
      title: TITLE,
      expiresDays: 30,
      selectionMode: "explicit",
      accessCodeEnabled: null,
    });

    expect(await errorCodeOf(res, 400)).toBe("INVALID_BOOK_SELECTION");
  });

  it.each(METHODS)(
    "%s still charges the hourly write limit",
    async (method) => {
      // Without DEV_MODE, so the limiter really runs before the body checks.
      const ops = watchKvOps(kv);

      const res = await call(
        method,
        pathFor(method),
        { title: TITLE, expiresDays: 30, accessCodeEnabled: 2 },
        rateLimitBindings(),
      );

      expect(res.status).toBe(400);
      expect(ops.putKeys()).toEqual([
        expect.stringMatching(`^ratelimit:user:public-shelf:${USER}:`),
      ]);
    },
  );
});

describe("GET /api/public/:shareToken on a protected shelf", () => {
  const wrong = (shelf: ProtectedShelf) => otherCode(shelf.accessCode);
  const REFUSED: {
    label: string;
    send: (shelf: ProtectedShelf) => string | undefined;
    body: object;
  }[] = [
    { label: "no header", send: () => undefined, body: REQUIRED_BODY },
    { label: "an empty header", send: () => "", body: REQUIRED_BODY },
    { label: "a wrong code", send: wrong, body: INVALID_BODY },
    {
      label: "half a code",
      send: (s) => s.accessCode.slice(0, 4),
      body: INVALID_BODY,
    },
    {
      label: "a code with one character too many",
      send: (s) => `${s.accessCode}2`,
      body: INVALID_BODY,
    },
  ];

  it.each(REFUSED)(
    "answers 403 to $label without a word about the shelf",
    async ({ send, body }) => {
      const shelf = await createProtected();

      const res = await visit(shelf.shareToken, send(shelf));

      expect(res.status).toBe(403);
      const text = await res.text();
      expect(JSON.parse(text)).toStrictEqual(body);
      for (const secret of [
        TITLE,
        BOOK.title,
        BOOK_ID,
        USER,
        shelf.shelfId,
        shelf.accessCode,
      ]) {
        expect(text).not.toContain(secret);
      }
    },
  );

  it.each([
    { label: "as stored", type: (code: string) => code },
    { label: "in lower case", type: (code: string) => code.toLowerCase() },
    {
      label: "in lower case with the hyphen",
      type: (code: string) =>
        `${code.slice(0, 4)}-${code.slice(4)}`.toLowerCase(),
    },
  ])("serves the shelf when the code is sent $label", async ({ type }) => {
    const shelf = await createProtected();

    const res = await visit(shelf.shareToken, type(shelf.accessCode));

    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).toContain(TITLE);
    expect(text).toContain(BOOK_ID);
    expect(text).not.toContain(shelf.accessCode);
  });

  it.each(REFUSED)(
    "for $label reads no book record and writes nothing",
    async ({ send }) => {
      const shelf = await createProtected();
      const ops = watchKvOps(kv);

      expect((await visit(shelf.shareToken, send(shelf))).status).toBe(403);

      expect(ops.getKeys()).toEqual([
        kvKeys.publicShelf(shelf.shareToken),
        kvKeys.publicShelves(USER),
        kvKeys.accountDeleting(USER),
      ]);
      expect(ops.writeTrail()).toEqual([]);
    },
  );

  it("for the right code reads the book record last and writes nothing", async () => {
    const shelf = await createProtected();
    const ops = watchKvOps(kv);

    expect((await visit(shelf.shareToken, shelf.accessCode)).status).toBe(200);

    expect(ops.getKeys()).toEqual([
      kvKeys.publicShelf(shelf.shareToken),
      kvKeys.publicShelves(USER),
      kvKeys.accountDeleting(USER),
      kvKeys.user(USER),
    ]);
    expect(ops.writeTrail()).toEqual([]);
  });
});

describe("A dead link answers the same 404 whatever code is sent", () => {
  const DEAD: {
    label: string;
    kill: (shelf: ProtectedShelf) => Promise<string>;
  }[] = [
    { label: "unknown", kill: async () => UNKNOWN_TOKEN },
    {
      label: "expired",
      kill: async (shelf) => {
        moveClockBy(8 * DAY_MS);
        return shelf.shareToken;
      },
    },
    {
      label: "deleted, its snapshot left behind",
      kill: async (shelf) => {
        const key = kvKeys.publicShelf(shelf.shareToken);
        const snapshot = (await kv.get(key)) as string;
        await call("DELETE", `${SHELVES_PATH}/${shelf.shelfId}`);
        await kv.put(key, snapshot);
        return shelf.shareToken;
      },
    },
    {
      label: "hidden by a pending account deletion",
      kill: async (shelf) => {
        await kv.put(kvKeys.accountDeleting(USER), "1");
        return shelf.shareToken;
      },
    },
  ];

  it.each(DEAD)("$label", async ({ kill }) => {
    const shelf = await createProtected({ expiresDays: 7 });
    expect((await visit(shelf.shareToken)).status).toBe(403);
    const token = await kill(shelf);
    const unknown = await (await visit(UNKNOWN_TOKEN)).text();

    for (const code of [
      undefined,
      otherCode(shelf.accessCode),
      shelf.accessCode,
    ]) {
      const res = await visit(token, code);
      expect(res.status).toBe(404);
      expect(await res.text()).toBe(unknown);
    }
    expect(unknown).toContain("PUBLIC_SHELF_NOT_FOUND");
  });
});

describe("Where the code is stored", () => {
  /** Every KV key whose value contains `text`. */
  async function keysHolding(text: string): Promise<string[]> {
    const { keys } = await kv.list();
    const values = await Promise.all(keys.map(({ name }) => kv.get(name)));
    return keys.map((k) => k.name).filter((_, i) => values[i]?.includes(text));
  }

  it.each([
    { label: "after creating", run: async (s: PublicShelf) => s },
    {
      label: "after a title change, which rewrites the snapshot",
      run: (s: PublicShelf) => updated(s, { title: "新名稱" }),
    },
    {
      label: "after a books save, which rewrites the snapshot",
      run: async (s: PublicShelf) => {
        const res = await call("PUT", `/api/user/${USER}/books`, {
          books: [BOOK],
        });
        expect(res.status).toBe(200);
        return s;
      },
    },
    {
      label: "after resetting the link",
      run: (s: PublicShelf) => resetLink(s),
    },
  ])("only in the owner's list, $label", async ({ run }) => {
    const shelf = await run(await createProtected());

    expect(shelf.accessCode).toMatch(CODE_PATTERN);
    expect(await keysHolding(shelf.accessCode as string)).toEqual([
      kvKeys.publicShelves(USER),
    ]);
    const snapshot = await kv.get<object>(
      kvKeys.publicShelf(shelf.shareToken),
      "json",
    );
    expect(Object.keys(snapshot ?? {}).sort()).toEqual([
      "books",
      "createdAt",
      "expiresAt",
      "shelfId",
      "title",
      "userId",
    ]);
  });

  it("nowhere any more once the shelf is deleted", async () => {
    const shelf = await createProtected();

    const res = await call("DELETE", `${SHELVES_PATH}/${shelf.shelfId}`);

    expect(res.status).toBe(204);
    expect(await keysHolding(shelf.accessCode)).toEqual([]);
  });
});

describe("A stored code nobody could type", () => {
  it.each(UNUSABLE)("$label keeps the link closed", async ({ stored }) => {
    const { shareToken, accessCode } = await createProtected();
    await storeRawCode(stored);

    const none = await visit(shareToken);
    expect(await errorCodeOf(none, 403)).toBe("ACCESS_CODE_REQUIRED");
    for (const code of [accessCode, "K7MP3XQT", String(stored) || "x"]) {
      const res = await visit(shareToken, code);
      expect(await errorCodeOf(res, 403)).toBe("ACCESS_CODE_INVALID");
    }
  });

  it.each(UNUSABLE)("$label is handed to the owner as it is", async (row) => {
    await createProtected();
    await storeRawCode(row.stored);

    expect((await listedShelves())[0].accessCode).toStrictEqual(row.stored);
  });

  it.each(UNUSABLE)("$label is repaired by a reset", async ({ stored }) => {
    const shelf = await createProtected();
    await storeRawCode(stored);

    const reset = await resetLink(shelf);

    expect(reset.accessCode).toMatch(CODE_PATTERN);
    expect((await visit(reset.shareToken, reset.accessCode)).status).toBe(200);
  });

  it.each(UNUSABLE)("$label is replaced by sending 1", async ({ stored }) => {
    const shelf = await createProtected();
    await storeRawCode(stored);

    const next = await updated(shelf, ON);

    expect(next.accessCode).toMatch(CODE_PATTERN);
    expect((await visit(shelf.shareToken, next.accessCode)).status).toBe(200);
  });

  it.each(UNUSABLE)("$label is removed by sending 0", async ({ stored }) => {
    const shelf = await createProtected();
    await storeRawCode(stored);

    expect("accessCode" in (await updated(shelf, OFF))).toBe(false);
    expect((await visit(shelf.shareToken)).status).toBe(200);
  });
});

describe("GET /api/public/:shareToken on a shelf without a code", () => {
  it("answers exactly as before, and ignores the header", async () => {
    const shelf = await createShelf({ expiresDays: 7 });
    const expected = JSON.stringify({
      data: {
        title: TITLE,
        books: [BOOK],
        createdAt: shelf.createdAt,
        expiresAt: shelf.expiresAt,
      },
    });

    for (const code of [undefined, "", "K7MP3XQT", "not a code"]) {
      const res = await visit(shelf.shareToken, code);
      expect(res.status).toBe(200);
      expect(await res.text()).toBe(expected);
    }
  });
});
