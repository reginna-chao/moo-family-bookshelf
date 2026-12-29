/**
 * Hand-picked public shelves (`selectionMode: "explicit"` + `bookIds`), end to end.
 *
 * The snapshot writer and the anonymous read both filter by the pick list; the
 * two filters as pure functions, corrupt selections included, are in
 * `worker/tests/unit/publicShelfService.test.ts`, the body rules in
 * `worker/tests/unit/publicShelfSelection.test.ts`.
 *
 * Read-side filter: when a switch to `explicit` stores the list and its snapshot
 * write then fails, the snapshot still holds every shared book. The list is the
 * owner's decision, so the public page must already follow it. The case asserts
 * the snapshot really is the old, wider one, or it would prove nothing about the
 * read side.
 *
 * Stored picks that are not shared: the server accepts them (a KV read can lag a
 * save by up to 60 seconds, so refusing would reject a book shared a moment ago).
 * They stay in the list, hidden by both filters, and return on their own once
 * shared again.
 *
 * Check order: title, then expiresDays, then book selection, all before any KV
 * read of the handler. `ORDER_CASES` sends several mistakes at once.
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
  type PublicShelfSnapshot,
  type PublicShelvesRecord,
  type UserBooksRecord,
} from "../../src/kv/schema";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

const USER = ALICE;
const SHELVES_PATH = `/api/user/${USER}/public-shelf`;
const UNKNOWN_SHELF_ID = "99999999-9999-4999-8999-999999999999";
const [B1, B2, B3, B4, B5] = [1, 2, 3, 4, 5].map((n) => `21043946800010${n}`);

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

function makeBook(bookId: string, isShared = BoolFlag.TRUE): BookEntry {
  return {
    bookId,
    title: `Title ${bookId}`,
    author: "Author",
    isbn: "",
    coverUrl: `https://cdn.readmoo.com/${bookId}.jpg`,
    readmooUrl: `https://readmoo.com/book/${bookId}`,
    category: "",
    isShared,
  };
}

/** B1–B4 shared, B5 not. */
function baselineBooks(): BookEntry[] {
  return [B1, B2, B3, B4]
    .map((id) => makeBook(id))
    .concat(makeBook(B5, BoolFlag.FALSE));
}

async function createShelf(extra: object = {}): Promise<PublicShelf> {
  const res = await call("POST", SHELVES_PATH, {
    title: "書單",
    expiresDays: null,
    ...extra,
  });
  return (await dataOf(res, 201)).shelf;
}

const pick = (...bookIds: string[]) => ({ selectionMode: "explicit", bookIds });

function updateShelf(shelf: PublicShelf, body: unknown): Promise<Response> {
  return call("PUT", `${SHELVES_PATH}/${shelf.shelfId}`, body);
}

function setShared(bookId: string, isShared: BoolFlag): Promise<Response> {
  return call("PATCH", `/api/user/${USER}/books`, {
    changes: [{ bookId, isShared }],
  });
}

function saveAllBooks(books: BookEntry[]): Promise<Response> {
  return call("PUT", `/api/user/${USER}/books`, { books });
}

/** bookIds on the anonymous public page. */
async function publicBookIds(shareToken: string): Promise<string[]> {
  const res = await app.request(
    `/api/public/${shareToken}`,
    {},
    { KV: kv, DEV_MODE: "1" },
  );
  const data = await dataOf(res, 200);
  return data.books.map((b: Json) => b.bookId);
}

async function snapshotBookIds(shareToken: string): Promise<string[] | null> {
  const snapshot = await kv.get<PublicShelfSnapshot>(
    kvKeys.publicShelf(shareToken),
    "json",
  );
  return snapshot && snapshot.books.map((b) => b.bookId);
}

async function storedShelves(): Promise<PublicShelf[]> {
  const record = await kv.get<PublicShelvesRecord>(
    kvKeys.publicShelves(USER),
    "json",
  );
  return record?.shelves ?? [];
}

beforeEach(async () => {
  kv = createMockKV();
  authToken = await seedAuthToken(kv, USER);
  const record: UserBooksRecord = {
    schemaVersion: 1,
    userId: USER,
    displayName: "Alice",
    books: baselineBooks(),
    lastUpdated: "2026-01-01T00:00:00.000Z",
  };
  await kv.put(kvKeys.user(USER), JSON.stringify(record));
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("An explicit shelf's public page", () => {
  it("shows exactly the three picked books, in the owner's list order", async () => {
    const shelf = await createShelf(pick(B4, B1, B2));

    expect(shelf).toMatchObject(pick(B4, B1, B2));
    expect(await publicBookIds(shelf.shareToken)).toEqual([B1, B2, B4]);
    expect(await snapshotBookIds(shelf.shareToken)).toEqual([B1, B2, B4]);
  });

  it.each([
    {
      label: "PATCH",
      set: (isShared: BoolFlag) => setShared(B2, isShared),
    },
    {
      label: "PUT",
      set: (isShared: BoolFlag) =>
        saveAllBooks(
          baselineBooks().map((b) =>
            b.bookId === B2 ? { ...b, isShared } : b,
          ),
        ),
    },
  ])(
    "drops a pick that $label un-shares and brings it back once shared again",
    async ({ set }) => {
      const shelf = await createShelf(pick(B1, B2, B3));

      expect((await set(BoolFlag.FALSE)).status).toBe(200);
      expect(await publicBookIds(shelf.shareToken)).toEqual([B1, B3]);
      expect(await snapshotBookIds(shelf.shareToken)).toEqual([B1, B3]);
      // The pick itself is kept, which is what brings the book back.
      expect((await storedShelves())[0].bookIds).toEqual([B1, B2, B3]);

      expect((await set(BoolFlag.TRUE)).status).toBe(200);
      expect(await publicBookIds(shelf.shareToken)).toEqual([B1, B2, B3]);
    },
  );

  it("does not add a book shared later, while an all-shared shelf does", async () => {
    const picked = await createShelf(pick(B1));
    const all = await createShelf();

    expect((await setShared(B5, BoolFlag.TRUE)).status).toBe(200);

    expect(await publicBookIds(picked.shareToken)).toEqual([B1]);
    expect(await publicBookIds(all.shareToken)).toEqual([B1, B2, B3, B4, B5]);
  });

  it("accepts a pick that is not shared yet and shows it once it is", async () => {
    const shelf = await createShelf(pick(B1, B5));
    expect(await publicBookIds(shelf.shareToken)).toEqual([B1]);

    expect((await setShared(B5, BoolFlag.TRUE)).status).toBe(200);

    expect(await publicBookIds(shelf.shareToken)).toEqual([B1, B5]);
  });
});

describe("Changing the selection when the snapshot write fails", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it.each([
    { label: "switching all-shared to explicit", before: {}, was: 4 },
    { label: "removing picks", before: pick(B1, B2, B3), was: 3 },
  ])("$label already narrows the public page", async ({ before, was }) => {
    const shelf = await createShelf(before);
    failFirstWriteTo(kv, "put", kvKeys.publicShelf(shelf.shareToken));

    expect((await updateShelf(shelf, pick(B2))).status).toBe(500);

    // The wider snapshot is still stored: only the read side can narrow it.
    expect(await snapshotBookIds(shelf.shareToken)).toHaveLength(was);
    expect((await storedShelves())[0]).toMatchObject(pick(B2));
    expect(await publicBookIds(shelf.shareToken)).toEqual([B2]);
  });

  it("switching explicit to all-shared shows the old picks only, until the next save", async () => {
    const shelf = await createShelf(pick(B2));
    failFirstWriteTo(kv, "put", kvKeys.publicShelf(shelf.shareToken));

    const res = await updateShelf(shelf, { selectionMode: "all-shared" });

    expect(res.status).toBe(500);
    expect(await publicBookIds(shelf.shareToken)).toEqual([B2]);
    expect((await setShared(B5, BoolFlag.FALSE)).status).toBe(200);
    expect(await publicBookIds(shelf.shareToken)).toEqual([B1, B2, B3, B4]);
  });
});

describe("PUT public-shelf — changing the selection", () => {
  it("switches all-shared to explicit", async () => {
    const shelf = await createShelf();

    const { shelf: updated } = await dataOf(
      await updateShelf(shelf, pick(B3)),
      200,
    );

    expect(updated).toStrictEqual({ ...shelf, ...pick(B3) });
    expect(await storedShelves()).toStrictEqual([updated]);
    expect(await publicBookIds(shelf.shareToken)).toEqual([B3]);
  });

  it("switches explicit to all-shared and drops the stored bookIds", async () => {
    const shelf = await createShelf(pick(B3));

    const { shelf: updated } = await dataOf(
      await updateShelf(shelf, { selectionMode: "all-shared" }),
      200,
    );

    expect(updated.selectionMode).toBe("all-shared");
    expect("bookIds" in updated).toBe(false);
    expect("bookIds" in (await storedShelves())[0]).toBe(false);
    expect(await publicBookIds(shelf.shareToken)).toEqual([B1, B2, B3, B4]);
  });

  it("changes the title, the deadline and the picks in one request", async () => {
    const shelf = await createShelf(pick(B1));

    const { shelf: updated } = await dataOf(
      await updateShelf(shelf, {
        title: "新名稱",
        expiresDays: 7,
        ...pick(B2),
      }),
      200,
    );

    expect(updated).toMatchObject({
      title: "新名稱",
      expiresDays: 7,
      ...pick(B2),
    });
    expect(await publicBookIds(shelf.shareToken)).toEqual([B2]);
  });

  it("edits one shelf without touching the others", async () => {
    const first = await createShelf(pick(B1));
    const second = await createShelf();

    expect((await updateShelf(second, pick(B2))).status).toBe(200);

    expect((await storedShelves())[0]).toStrictEqual(first);
    expect(await publicBookIds(first.shareToken)).toEqual([B1]);
  });
});

describe("A body without the selection fields behaves as before", () => {
  it("creates an all-shared shelf that carries no bookIds field", async () => {
    const shelf = await createShelf();

    expect(Object.keys(shelf).sort()).toEqual([
      "createdAt",
      "expiresAt",
      "expiresDays",
      "selectionMode",
      "shareToken",
      "shelfId",
      "title",
    ]);
    expect(shelf.selectionMode).toBe("all-shared");
    expect(await storedShelves()).toStrictEqual([shelf]);
    expect(await publicBookIds(shelf.shareToken)).toEqual([B1, B2, B3, B4]);
  });

  it.each([
    { label: "all-shared", extra: {}, shown: [B1, B2, B3, B4] },
    { label: "explicit", extra: pick(B1), shown: [B1] },
  ])(
    "a title edit leaves an $label shelf's selection alone",
    async ({ extra, shown }) => {
      const shelf = await createShelf(extra);

      const { shelf: updated } = await dataOf(
        await updateShelf(shelf, { title: "新名稱" }),
        200,
      );

      expect(updated).toStrictEqual({ ...shelf, title: "新名稱" });
      expect(await publicBookIds(shelf.shareToken)).toEqual(shown);
    },
  );
});

describe("The selection contract over HTTP", () => {
  const INVALID: { label: string; fields: object }[] = [
    { label: "bookIds alone", fields: { bookIds: [B1] } },
    {
      label: "all-shared with bookIds",
      fields: { ...pick(B1), selectionMode: "all-shared" },
    },
    {
      label: "explicit without bookIds",
      fields: { selectionMode: "explicit" },
    },
    { label: "explicit with an empty list", fields: pick() },
    {
      label: "explicit with 1001 ids",
      fields: pick(...Array.from({ length: 1001 }, (_, i) => `b${i}`)),
    },
    { label: "a null mode", fields: { selectionMode: null } },
    { label: "null bookIds", fields: { bookIds: null } },
    { label: "an unknown mode", fields: { selectionMode: "by-category" } },
  ];

  it.each(INVALID)(
    "POST refuses $label with INVALID_BOOK_SELECTION and stores nothing",
    async ({ fields }) => {
      const ops = watchKvOps(kv);

      const res = await call("POST", SHELVES_PATH, {
        title: "書單",
        expiresDays: 30,
        ...fields,
      });

      expect(res.status).toBe(400);
      expect(((await res.json()) as Json).error.code).toBe(
        "INVALID_BOOK_SELECTION",
      );
      expect(ops.writeTrail()).toEqual([]);
    },
  );

  it.each(INVALID)(
    "PUT refuses $label with INVALID_BOOK_SELECTION and changes nothing",
    async ({ fields }) => {
      const shelf = await createShelf(pick(B1));
      const ops = watchKvOps(kv);

      const res = await updateShelf(shelf, fields);

      expect(res.status).toBe(400);
      expect(((await res.json()) as Json).error.code).toBe(
        "INVALID_BOOK_SELECTION",
      );
      expect(ops.writeTrail()).toEqual([]);
      expect(await storedShelves()).toStrictEqual([shelf]);
    },
  );

  it("stores duplicated ids once", async () => {
    const shelf = await createShelf(pick(B2, B1, B2));

    expect(shelf.bookIds).toEqual([B2, B1]);
  });

  const ORDER_CASES: {
    label: string;
    method: string;
    fields: object;
    code: string;
  }[] = [
    {
      label: "title before expiresDays and selection",
      method: "POST",
      fields: { title: "", expiresDays: 15, selectionMode: "x" },
      code: "INVALID_TITLE",
    },
    {
      label: "expiresDays before selection",
      method: "POST",
      fields: { title: "書單", expiresDays: 15, selectionMode: "x" },
      code: "INVALID_EXPIRES_DAYS",
    },
    {
      label: "title before expiresDays and selection",
      method: "PUT",
      fields: { title: "", expiresDays: 15, selectionMode: "x" },
      code: "INVALID_TITLE",
    },
    {
      label: "expiresDays before selection",
      method: "PUT",
      fields: { expiresDays: 15, bookIds: [B1] },
      code: "INVALID_EXPIRES_DAYS",
    },
    {
      label: "no known field at all",
      method: "PUT",
      fields: { color: "red" },
      code: "INVALID_PAYLOAD",
    },
  ];
  const pathFor = (method: string) =>
    method === "POST" ? SHELVES_PATH : `${SHELVES_PATH}/${UNKNOWN_SHELF_ID}`;

  it.each(ORDER_CASES)(
    "$method reports $label: $code",
    async ({ method, fields, code }) => {
      const res = await call(method, pathFor(method), fields);

      expect(res.status).toBe(400);
      expect(((await res.json()) as Json).error.code).toBe(code);
    },
  );

  it.each(["POST", "PUT"])(
    "%s refuses a bad selection before the handler reads any KV key",
    async (method) => {
      const ops = watchKvOps(kv);

      const res = await call(method, pathFor(method), {
        title: "書單",
        expiresDays: 30,
        selectionMode: "explicit",
      });

      expect(((await res.json()) as Json).error.code).toBe(
        "INVALID_BOOK_SELECTION",
      );
      // The auth middleware's read and accountDeletionGuard's; nothing in between.
      expect(ops.getKeys()).toEqual([
        await authTokenKey(authToken),
        kvKeys.accountDeleting(USER),
      ]);
    },
  );

  it("charges the hourly write limit for a refused selection", async () => {
    // Without DEV_MODE, so the limiter really runs before the body checks.
    const ops = watchKvOps(kv);

    const res = await call(
      "POST",
      SHELVES_PATH,
      { title: "書單", expiresDays: 30, bookIds: [B1] },
      rateLimitBindings(),
    );

    expect(res.status).toBe(400);
    expect(ops.putKeys()).toEqual([
      expect.stringMatching(`^ratelimit:user:public-shelf:${USER}:`),
    ]);
  });
});

describe("POST reset-token on an explicit shelf", () => {
  it("keeps the type and the picks under the new link, and the old link answers 404", async () => {
    const shelf = await createShelf(pick(B3, B1));

    const { shelf: reset } = await dataOf(
      await call("POST", `${SHELVES_PATH}/${shelf.shelfId}/reset-token`),
      200,
    );

    expect(reset.shareToken).not.toBe(shelf.shareToken);
    expect(reset).toStrictEqual({ ...shelf, shareToken: reset.shareToken });
    expect(await storedShelves()).toStrictEqual([reset]);
    expect(await publicBookIds(reset.shareToken)).toEqual([B1, B3]);
    const old = await call("GET", `/api/public/${shelf.shareToken}`);
    expect(old.status).toBe(404);
    expect(((await old.json()) as Json).error.code).toBe(
      "PUBLIC_SHELF_NOT_FOUND",
    );
  });
});
