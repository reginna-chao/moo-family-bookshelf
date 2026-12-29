import { describe, it, expect } from "vitest";
import {
  hiddenPickCount,
  isShelfExpired,
  MAX_SHELF_BOOK_IDS,
  newestFirst,
  picksToSave,
  readMaxShelves,
  visibleShelfBooks,
} from "moo-family-bookshelf-shared/publicShelf/shelfList";

/**
 * `shared/src/publicShelf/shelfList.ts`: the book filter both clients and the Worker's two public-page
 * filters use, and the rules around a list of shelves.
 *
 * `visibleShelfBooks` fails closed: a mode or a `bookIds` it does not understand shows nothing, never
 * every shared book.
 */

const book = (bookId: string, isShared = 1) => ({ bookId, isShared });

const ids = (books: { bookId: string }[]) => books.map((b) => b.bookId);

/** b1 and b3 are shared, b2 is not. */
const BOOKS = [book("b1"), book("b2", 0), book("b3")];

describe("readMaxShelves", () => {
  it.each([1, 5, 100])("accepts %s", (value) => {
    expect(readMaxShelves(value)).toBe(value);
  });

  it.each([undefined, null, 0, -1, 101, 2.5, NaN, Infinity, "5", true, [5]])(
    "reads %s as a server that sent no limit",
    (value) => {
      expect(readMaxShelves(value)).toBeNull();
    },
  );
});

describe("visibleShelfBooks", () => {
  it.each([
    { name: "a record without a mode", shelf: {}, expected: ["b1", "b3"] },
    {
      name: "all-shared",
      shelf: { selectionMode: "all-shared" },
      expected: ["b1", "b3"],
    },
    {
      name: "all-shared with leftover bookIds",
      shelf: { selectionMode: "all-shared", bookIds: ["b1"] },
      expected: ["b1", "b3"],
    },
    {
      name: "explicit, in the order of the books and without the unshared pick",
      shelf: { selectionMode: "explicit", bookIds: ["b3", "b2", "b1"] },
      expected: ["b1", "b3"],
    },
    {
      name: "explicit with one pick and one unknown id",
      shelf: { selectionMode: "explicit", bookIds: ["b3", "gone"] },
      expected: ["b3"],
    },
    {
      name: "explicit with no picks",
      shelf: { selectionMode: "explicit", bookIds: [] },
      expected: [],
    },
    {
      name: "explicit without bookIds",
      shelf: { selectionMode: "explicit" },
      expected: [],
    },
    {
      name: "explicit with bookIds that is not a list",
      shelf: { selectionMode: "explicit", bookIds: "b1" },
      expected: [],
    },
    {
      name: "an unknown mode",
      shelf: { selectionMode: "by-tag", bookIds: ["b1"] },
      expected: [],
    },
    {
      name: "a null mode",
      shelf: { selectionMode: null },
      expected: [],
    },
  ])("shows $expected for $name", ({ shelf, expected }) => {
    expect(ids(visibleShelfBooks(shelf, BOOKS))).toEqual(expected);
  });

  it("shows only books whose isShared is exactly 1", () => {
    const odd = [
      book("two", 2),
      { bookId: "true", isShared: true as unknown as number },
      book("one"),
    ];

    expect(ids(visibleShelfBooks({}, odd))).toEqual(["one"]);
  });
});

describe("hiddenPickCount", () => {
  it.each([
    {
      name: "explicit: picks still on the shelf but not shared",
      shelf: { selectionMode: "explicit", bookIds: ["b1", "b2", "gone"] },
      expected: 1,
    },
    {
      name: "explicit with every pick shared",
      shelf: { selectionMode: "explicit", bookIds: ["b1", "b3"] },
      expected: 0,
    },
    {
      name: "all-shared with leftover bookIds",
      shelf: { selectionMode: "all-shared", bookIds: ["b2"] },
      expected: 0,
    },
    {
      name: "explicit with unusable bookIds",
      shelf: { selectionMode: "explicit", bookIds: null },
      expected: 0,
    },
  ])("is $expected for $name", ({ shelf, expected }) => {
    expect(hiddenPickCount(shelf, BOOKS)).toBe(expected);
  });
});

describe("isShelfExpired", () => {
  it.each([
    { expiresAt: null, expected: false },
    { expiresAt: 1001, expected: false },
    { expiresAt: 1000, expected: true },
    { expiresAt: 999, expected: true },
  ])("is $expected at 1000 for expiresAt $expiresAt", (testCase) => {
    expect(isShelfExpired(testCase, 1000)).toBe(testCase.expected);
  });
});

describe("newestFirst", () => {
  it("sorts a copy, latest first", () => {
    const shelves = [{ createdAt: 1 }, { createdAt: 3 }, { createdAt: 2 }];

    expect(newestFirst(shelves).map((s) => s.createdAt)).toEqual([3, 2, 1]);
    expect(shelves.map((s) => s.createdAt)).toEqual([1, 3, 2]);
  });
});

describe("picksToSave", () => {
  it.each([
    {
      name: "the selected books, in the order of the shelf",
      selected: ["b3", "b1"],
      previous: [],
      expected: ["b1", "b3"],
    },
    {
      name: "an earlier pick that is not shared now",
      selected: ["b3"],
      previous: ["b2"],
      expected: ["b2", "b3"],
    },
    {
      name: "not an earlier pick that is shared and was unchecked",
      selected: ["b3"],
      previous: ["b1"],
      expected: ["b3"],
    },
    {
      name: "not an unshared book that was never picked",
      selected: ["b1"],
      previous: [],
      expected: ["b1"],
    },
    {
      name: "no id that left the personal shelf",
      selected: ["b1", "gone-1"],
      previous: ["gone-2"],
      expected: ["b1"],
    },
  ])("keeps $name", ({ selected, previous, expected }) => {
    expect(picksToSave(new Set(selected), previous, BOOKS)).toEqual(expected);
  });

  it("sends an id once when the shelf holds it twice", () => {
    const twice = [book("b1"), book("b1")];

    expect(picksToSave(new Set(["b1"]), [], twice)).toEqual(["b1"]);
  });

  // The picker compares this length with the limit, so nothing may be cut off here.
  it.each([MAX_SHELF_BOOK_IDS, MAX_SHELF_BOOK_IDS + 1])(
    "returns all %i picks, unshared ones included",
    (count) => {
      const hidden = book("hidden", 0);
      const shared = Array.from({ length: count - 1 }, (_, i) => book(`k${i}`));

      const saved = picksToSave(
        new Set(ids(shared)),
        ["hidden"],
        [...shared, hidden],
      );

      expect(MAX_SHELF_BOOK_IDS).toBe(1000);
      expect(saved).toHaveLength(count);
      expect(saved.at(-1)).toBe("hidden");
    },
  );
});
