import { describe, it, expect } from "vitest";
import { renderHook } from "@testing-library/react";
import type { BorrowMark } from "moo-family-bookshelf-shared/borrow/marks";
import { familyPrefRef } from "moo-family-bookshelf-shared/familyShelf/prefRefs";
import { useFamilyShelfBooks } from "@/dialog/useFamilyShelfBooks";
import {
  BORROWED_FILTER_VALUE,
  HIDDEN_FILTER_VALUE,
  type MemberFilterValue,
} from "@/dialog/MemberDropdown";
import type { MemberBooks } from "@/dialog/familyDataTypes";
import { BoolFlag, type BookEntry } from "@/api/client";

/**
 * useFamilyShelfBooks, borrow marks and the search alias only: which copies carry `borrowMark`, the
 * borrowed view and its count, and the series name as `searchAlias`. Hidden and favorite behaviour is covered through the family-shelf `hide` / `favorite`
 * component suites. Same cases in both apps: extension/tests/unit/dialog/useFamilyShelfBooks.test.ts
 * and pwa/tests/unit/hooks/useFamilyShelfBooks.test.ts.
 */

const VIEWER = "viewer";
const ALICE = "alice";
const BOB = "bob";

const LENT = "210000000000001";
const READ_BEFORE = "210000000000002";
const NEVER = "210000000000003";

function book(bookId: string): BookEntry {
  return {
    bookId,
    title: `Book ${bookId}`,
    author: "",
    isbn: "",
    coverUrl: "",
    readmooUrl: "",
    category: "",
    isShared: BoolFlag.TRUE,
  };
}

// The viewer owns copies of both marked books; Alice and Bob each share the one on loan.
const MEMBERS: MemberBooks[] = [
  {
    userId: VIEWER,
    displayName: "我",
    books: [book(LENT), book(READ_BEFORE)],
  },
  { userId: ALICE, displayName: "Alice", books: [book(LENT), book(NEVER)] },
  { userId: BOB, displayName: "Bob", books: [book(LENT), book(READ_BEFORE)] },
];

const MARKS = new Map<string, BorrowMark>([
  [LENT, "borrowing"],
  [READ_BEFORE, "borrowed"],
]);

interface Options {
  marks?: ReadonlyMap<string, BorrowMark>;
  hidden?: string[];
}

function shelf(filterMember: MemberFilterValue, options: Options = {}) {
  const hiddenRefs = new Set(options.hidden ?? []);
  const { result } = renderHook(() =>
    useFamilyShelfBooks({
      members: MEMBERS,
      filterMember,
      userId: VIEWER,
      updatedBookIds: new Set(),
      hiddenRefs,
      isHidden: (ownerId, bookId) =>
        hiddenRefs.has(familyPrefRef(ownerId, bookId)),
      favoriteRefs: new Set(),
      isFavorite: () => false,
      borrowMarks: options.marks ?? MARKS,
    }),
  );
  return {
    borrowedCount: result.current.borrowedCount,
    copies: result.current.memberFilteredBooks.map((b) => [
      b.ownerId,
      b.bookId,
      b.borrowMark,
    ]),
  };
}

const MARKED_COPIES = [
  [ALICE, LENT, "borrowing"],
  [BOB, LENT, "borrowing"],
  [BOB, READ_BEFORE, "borrowed"],
];

describe("useFamilyShelfBooks borrow marks", () => {
  it("marks every other member's copy and never the viewer's own", () => {
    expect(shelf("all").copies).toEqual([
      [VIEWER, LENT, undefined],
      [VIEWER, READ_BEFORE, undefined],
      [ALICE, LENT, "borrowing"],
      [ALICE, NEVER, undefined],
      [BOB, LENT, "borrowing"],
      [BOB, READ_BEFORE, "borrowed"],
    ]);
  });

  it("lists only the marked copies, across all members, in the borrowed view", () => {
    const { copies, borrowedCount } = shelf(BORROWED_FILTER_VALUE);
    expect(copies).toEqual(MARKED_COPIES);
    expect(borrowedCount).toBe(MARKED_COPIES.length);
  });

  it.each<{ filterMember: MemberFilterValue }>([
    { filterMember: "all" },
    { filterMember: "all-except-self" },
    { filterMember: VIEWER },
    { filterMember: ALICE },
    { filterMember: HIDDEN_FILTER_VALUE },
  ])("reports the same borrowed count under $filterMember", (row) => {
    expect(shelf(row.filterMember).borrowedCount).toBe(MARKED_COPIES.length);
  });

  it("keeps a hidden copy in the borrowed view and its count", () => {
    const hidden = [familyPrefRef(BOB, READ_BEFORE)];

    // Positive companion: the copy really is hidden from the normal view.
    expect(shelf("all", { hidden }).copies).not.toContainEqual([
      BOB,
      READ_BEFORE,
      "borrowed",
    ]);

    const { copies, borrowedCount } = shelf(BORROWED_FILTER_VALUE, { hidden });
    expect(copies).toEqual(MARKED_COPIES);
    expect(borrowedCount).toBe(MARKED_COPIES.length);
  });

  it("is an empty view with a 0 count when nothing is marked", () => {
    expect(shelf(BORROWED_FILTER_VALUE, { marks: new Map() })).toEqual({
      copies: [],
      borrowedCount: 0,
    });
  });
});

describe("useFamilyShelfBooks search alias", () => {
  it("is the series name, and no key at all for a book without a series", () => {
    const members: MemberBooks[] = [
      {
        userId: ALICE,
        displayName: "Alice",
        books: [
          {
            ...book(LENT),
            seriesId: "s1",
            seriesTitle: "系列一",
            seriesOrder: 1,
          },
          book(NEVER),
        ],
      },
    ];
    const { result } = renderHook(() =>
      useFamilyShelfBooks({
        members,
        filterMember: "all",
        userId: VIEWER,
        updatedBookIds: new Set(),
        hiddenRefs: new Set(),
        isHidden: () => false,
        favoriteRefs: new Set(),
        isFavorite: () => false,
        borrowMarks: new Map(),
      }),
    );
    const [inSeries, single] = result.current.memberFilteredBooks;
    expect(inSeries.searchAlias).toBe("系列一");
    expect(single).not.toHaveProperty("searchAlias");
  });
});
