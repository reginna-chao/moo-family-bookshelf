import {
  describe,
  it,
  expect,
  vi,
  beforeEach,
  afterEach,
  type MockInstance,
} from "vitest";
import {
  borrowedBooksApi,
  sanitizeBorrowedBooksResponse,
} from "moo-family-bookshelf-shared/borrow/borrowedBooks";
import type { ApiResponse } from "moo-family-bookshelf-shared/api/types";

/**
 * The remembered-borrows reply check and request (`shared/src/borrow/borrowedBooks.ts`), which both
 * `ApiClient`s use for `borrowedBooks.get`. A self-hosted server may answer anything: only strings
 * shaped like a real Readmoo book id survive, each once; a reply without a `bookIds` array reads as an
 * empty list; an `error` passes through alone. At most ONE `[borrowedBooksValidation]` warning per
 * reply, however many elements are bad: every case asserts the exact call list, not "was called".
 * Each app's own `client.test.ts` proves its client is wired to this module.
 */

const USER = "a1".repeat(32);
const ID_1 = "210000000000001";
const ID_2 = "210000000000002";

let warnSpy: MockInstance<typeof console.warn>;

beforeEach(() => {
  warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("sanitizeBorrowedBooksResponse", () => {
  it.each([
    { name: "an empty list", bookIds: [], expected: [] },
    {
      name: "real ids, in order",
      bookIds: [ID_2, ID_1],
      expected: [ID_2, ID_1],
    },
    {
      name: "a repeated id, once",
      bookIds: [ID_1, ID_2, ID_1],
      expected: [ID_1, ID_2],
    },
  ])("returns $name without a warning", ({ bookIds, expected }) => {
    expect(sanitizeBorrowedBooksResponse({ data: { bookIds } })).toEqual({
      data: expected,
    });
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it.each([
    { name: "a missing data field", data: undefined },
    { name: "null data", data: null },
    { name: "a bare array", data: [ID_1] },
    { name: "a string", data: ID_1 },
    { name: "an object without bookIds", data: {} },
    { name: "null bookIds", data: { bookIds: null } },
    { name: "a string bookIds", data: { bookIds: ID_1 } },
    {
      name: "an array-like object bookIds",
      data: { bookIds: { 0: ID_1, length: 1 } },
    },
  ])("reads $name as an empty list and warns once", ({ data }) => {
    expect(sanitizeBorrowedBooksResponse({ data })).toEqual({ data: [] });
    expect(warnSpy.mock.calls).toEqual([
      [
        "[borrowedBooksValidation] malformed borrowed-books payload: expected a bookIds array, treating as empty",
      ],
    ]);
  });

  it("drops every unusable entry, keeps the rest, and warns once with the total", () => {
    const bad: unknown[] = [
      42,
      210000000000003,
      null,
      undefined,
      true,
      { bookId: ID_1 },
      [ID_1],
      "",
      "short",
      "12345678",
      "1".repeat(33),
      `${ID_1} `,
      "__proto__",
    ];

    const result = sanitizeBorrowedBooksResponse({
      data: { bookIds: [ID_1, ...bad, ID_2] },
    });

    expect(result).toEqual({ data: [ID_1, ID_2] });
    expect(warnSpy.mock.calls).toEqual([
      [`[borrowedBooksValidation] dropped ${bad.length} malformed book id(s)`],
    ]);
  });

  it("forwards an error alone, dropping the data beside it", () => {
    const error = { code: "NOT_FOUND", message: "Not Found" };
    expect(
      sanitizeBorrowedBooksResponse({ error, data: { bookIds: [ID_1] } }),
    ).toEqual({ error });
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it("still validates the data beside a null error", () => {
    const res = {
      error: null,
      data: { bookIds: [ID_1, 7] },
    } as unknown as ApiResponse<unknown>;
    expect(sanitizeBorrowedBooksResponse(res)).toEqual({ data: [ID_1] });
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });
});

describe("borrowedBooksApi", () => {
  it("GETs /api/user/:id/borrowed-books and returns the validated ids", async () => {
    const get = vi
      .fn<(path: string) => Promise<ApiResponse<unknown>>>()
      .mockResolvedValue({ data: { bookIds: [ID_1, "short"] } });

    await expect(borrowedBooksApi({ get }).get(USER)).resolves.toEqual({
      data: [ID_1],
    });
    expect(get.mock.calls).toEqual([[`/api/user/${USER}/borrowed-books`]]);
  });

  it("rejects a malformed userId before anything is sent", async () => {
    const get = vi.fn<(path: string) => Promise<ApiResponse<unknown>>>();

    await expect(borrowedBooksApi({ get }).get("../other")).rejects.toThrow(
      "Invalid userId",
    );
    expect(get).not.toHaveBeenCalled();
  });
});
