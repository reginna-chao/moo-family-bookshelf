/**
 * A book's optional series fields (`seriesId` / `seriesTitle` / `seriesOrder`)
 * through the real routes: `PUT` / `PATCH` / `GET /api/user/:id/books` and
 * `GET /api/family/:id/bookshelf`.
 *
 * The contract: the three travel as one unit. A complete valid set is stored
 * and served to the owner and to the family; anything else drops all three
 * while the request still answers 200 and the book is saved. A bad series must
 * never cost the reader their sync, so there is no 400 and no truncation. The
 * full value table lives in `worker/tests/unit/bookSeries.test.ts`; the rows
 * here are the shapes the contract names.
 *
 * Every invalid row sits between two books with a valid set, so a parser that
 * dropped every series, or stopped at the first bad one, fails as well.
 *
 * The family and both members' pointers are seeded directly to KV (as in
 * `bookshelfUrlLength.test.ts`); the books always arrive through the real PUT.
 * USER1 uploads and USER2 reads the family bookshelf, so what is asserted there
 * is what another member sees.
 */
import { describe, it, expect, beforeEach } from "vitest";
import app from "../../src/index";
import {
  BoolFlag,
  kvKeys,
  type BookEntry,
  type UserBooksRecord,
} from "../../src/kv/schema";
import { createMockKV } from "../helpers/mockKv";
import { seedAuthToken } from "../helpers/auth";
import { USER1, USER2 } from "../helpers/ids";

const FAMILY_ID = "abcd-1234";
const BOOK_A = "210439468000101";
const BOOK_B = "210439468000102";
const BOOK_C = "210439468000103";

const SERIES = {
  seriesId: "210439468000900",
  seriesTitle: "測試系列",
  seriesOrder: 2,
};

let kv: KVNamespace;
let ownerToken: string;
let memberToken: string;

/** A shared book as the server stores it, plus whatever `extra` carries. */
function book(bookId: string, extra: Record<string, unknown> = {}) {
  return {
    bookId,
    title: `Title ${bookId}`,
    author: "Author",
    isbn: "",
    coverUrl: "",
    readmooUrl: "",
    category: "",
    isShared: BoolFlag.TRUE,
    ...extra,
  };
}

async function request(
  path: string,
  token: string,
  method = "GET",
  body?: unknown,
): Promise<Response> {
  return app.request(
    path,
    {
      method,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    },
    { KV: kv, DEV_MODE: "1" },
  );
}

const BOOKS_PATH = `/api/user/${USER1}/books`;

function putBooks(books: unknown[]): Promise<Response> {
  return request(BOOKS_PATH, ownerToken, "PUT", { books });
}

/** USER1's books as USER1 reads them back. */
async function ownBooks(): Promise<BookEntry[]> {
  const res = await request(BOOKS_PATH, ownerToken);
  expect(res.status).toBe(200);
  const json = (await res.json()) as { data: { books: BookEntry[] } };
  return json.data.books;
}

/** USER1's books as USER2 sees them on the family bookshelf. */
async function booksSeenByFamily(): Promise<BookEntry[]> {
  const res = await request(`/api/family/${FAMILY_ID}/bookshelf`, memberToken);
  expect(res.status).toBe(200);
  const json = (await res.json()) as {
    data: { members: { userId: string; books: BookEntry[] }[] };
  };
  const owner = json.data.members.find((m) => m.userId === USER1);
  expect(owner).toBeDefined();
  return owner!.books;
}

async function storedBooks(): Promise<BookEntry[] | undefined> {
  const record = await kv.get<UserBooksRecord>(kvKeys.user(USER1), "json");
  return record?.books;
}

beforeEach(async () => {
  kv = createMockKV();
  ownerToken = await seedAuthToken(kv, USER1);
  memberToken = await seedAuthToken(kv, USER2);
  await kv.put(
    kvKeys.family(FAMILY_ID),
    JSON.stringify({
      familyId: FAMILY_ID,
      ownerId: USER1,
      members: [
        { userId: USER1, displayName: "Owner", canLend: BoolFlag.TRUE },
        { userId: USER2, displayName: "Member", canLend: BoolFlag.TRUE },
      ],
      maxMembers: 2,
      createdAt: new Date().toISOString(),
    }),
  );
  await kv.put(kvKeys.member(USER1), FAMILY_ID);
  await kv.put(kvKeys.member(USER2), FAMILY_ID);
});

describe("book series — PUT /api/user/:id/books", () => {
  it("returns a valid set to the owner and to the family", async () => {
    const books = [book(BOOK_A, SERIES), book(BOOK_B)];

    expect((await putBooks(books)).status).toBe(200);

    expect(await ownBooks()).toStrictEqual(books);
    expect(await booksSeenByFamily()).toStrictEqual(books);
  });

  it("stores the strings trimmed", async () => {
    const padded = { ...SERIES, seriesId: " 42 ", seriesTitle: " 測試系列\n" };

    expect((await putBooks([book(BOOK_A, padded)])).status).toBe(200);

    expect(await storedBooks()).toStrictEqual([
      book(BOOK_A, { ...SERIES, seriesId: "42" }),
    ]);
  });

  // `undefined` is dropped by JSON.stringify, so those rows send no such key.
  it.each<[string, Record<string, unknown>]>([
    ["an empty seriesId", { seriesId: "" }],
    ["an empty seriesTitle", { seriesTitle: "" }],
    ["a 65-character seriesId", { seriesId: "1".repeat(65) }],
    ["a 201-character seriesTitle", { seriesTitle: "書".repeat(201) }],
    ["a non-string seriesTitle", { seriesTitle: { zh: "測試系列" } }],
    ['the string "1" as seriesOrder', { seriesOrder: "1" }],
    ["a seriesOrder of 0", { seriesOrder: 0 }],
    ["a fractional seriesOrder", { seriesOrder: 1.5 }],
    ["a seriesOrder of 100001", { seriesOrder: 100_001 }],
    ["no seriesId", { seriesId: undefined }],
    ["no seriesTitle", { seriesTitle: undefined }],
    ["no seriesOrder", { seriesOrder: undefined }],
  ])(
    "saves the book without any series field when it has %s",
    async (_label, bad) => {
      const first = book(BOOK_A, SERIES);
      const last = book(BOOK_C, { ...SERIES, seriesOrder: 3 });

      const res = await putBooks([
        first,
        book(BOOK_B, { ...SERIES, ...bad }),
        last,
      ]);

      expect(res.status).toBe(200);
      const expected = [first, book(BOOK_B), last];
      expect(await storedBooks()).toStrictEqual(expected);
      expect(await ownBooks()).toStrictEqual(expected);
      expect(await booksSeenByFamily()).toStrictEqual(expected);
    },
  );

  it("removes a stored series when the next upload carries none", async () => {
    expect((await putBooks([book(BOOK_A, SERIES)])).status).toBe(200);
    expect(await storedBooks()).toStrictEqual([book(BOOK_A, SERIES)]);

    expect((await putBooks([book(BOOK_A)])).status).toBe(200);

    expect(await storedBooks()).toStrictEqual([book(BOOK_A)]);
  });
});

describe("book series — PATCH /api/user/:id/books", () => {
  it("keeps every stored series when a share flag changes", async () => {
    const untouched = book(BOOK_B, { ...SERIES, seriesOrder: 3 });
    expect((await putBooks([book(BOOK_A, SERIES), untouched])).status).toBe(
      200,
    );

    const res = await request(BOOKS_PATH, ownerToken, "PATCH", {
      changes: [{ bookId: BOOK_A, isShared: BoolFlag.FALSE }],
    });

    expect(res.status).toBe(200);
    expect(await ownBooks()).toStrictEqual([
      book(BOOK_A, { ...SERIES, isShared: BoolFlag.FALSE }),
      untouched,
    ]);
    expect(await booksSeenByFamily()).toStrictEqual([untouched]);
  });
});
