import { describe, it, expect } from "vitest";
import { renderHook } from "@testing-library/react";
import type { BorrowMark } from "moo-family-bookshelf-shared/borrow/marks";
import { familyPrefRef } from "moo-family-bookshelf-shared/familyShelf/prefRefs";
import { useFamilyShelfBooks } from "@/dialog/useFamilyShelfBooks";
import {
  BORROWED_FILTER_VALUE,
  FAVORITE_FILTER_VALUE,
  HIDDEN_FILTER_VALUE,
  type MemberFilterValue,
} from "@/dialog/MemberDropdown";
import type { MemberBooks } from "@/dialog/familyDataTypes";
import { BoolFlag, type BookEntry } from "@/api/client";

/**
 * useFamilyShelfBooks: which members' copies each view merges into a book, the count beside it, borrow
 * marks, and the series name as `searchAlias`. The view filter runs on single copies and the merge comes
 * after, so a partly hidden book lists only the owners that belong in the view; favorites work per book.
 * The merge rules themselves are in extension/tests/unit/mergeCopies.test.ts, and the user's actions in
 * the family-shelf `hide` / `favorite` / `duplicates` component suites. Same cases in both apps:
 * extension/tests/unit/dialog/useFamilyShelfBooks.test.ts and
 * pwa/tests/unit/hooks/useFamilyShelfBooks.test.ts.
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
  members?: MemberBooks[];
  marks?: ReadonlyMap<string, BorrowMark>;
  hidden?: string[];
  favorites?: string[];
}

function shelf(filterMember: MemberFilterValue, options: Options = {}) {
  const hiddenRefs = new Set(options.hidden ?? []);
  const favoriteRefs = new Set(options.favorites ?? []);
  const { result } = renderHook(() =>
    useFamilyShelfBooks({
      members: options.members ?? MEMBERS,
      filterMember,
      userId: VIEWER,
      updatedBookIds: new Set(),
      hiddenRefs,
      isHidden: (ownerId, bookId) =>
        hiddenRefs.has(familyPrefRef(ownerId, bookId)),
      favoriteRefs,
      isFavorite: (ownerId, bookId) =>
        favoriteRefs.has(familyPrefRef(ownerId, bookId)),
      borrowMarks: options.marks ?? MARKS,
    }),
  );
  return {
    ...result.current,
    /** Each book as [id, its owners, its mark]. */
    books: result.current.memberFilteredBooks.map((b) => [
      b.bookId,
      b.owners.map((o) => o.ownerId),
      b.borrowMark,
    ]),
  };
}

/** The borrowed view: the viewer's own copies carry no mark, so the viewer is on neither card. */
const MARKED_BOOKS = [
  [LENT, [ALICE, BOB], "borrowing"],
  [READ_BEFORE, [BOB], "borrowed"],
];

describe("useFamilyShelfBooks borrow marks", () => {
  it("marks a book another member shares, also where the viewer owns a copy", () => {
    expect(shelf("all").books).toEqual([
      [LENT, [VIEWER, ALICE, BOB], "borrowing"],
      [READ_BEFORE, [VIEWER, BOB], "borrowed"],
      [NEVER, [ALICE], undefined],
    ]);
  });

  it("marks nothing in the viewer's own books", () => {
    expect(shelf(VIEWER).books).toEqual([
      [LENT, [VIEWER], undefined],
      [READ_BEFORE, [VIEWER], undefined],
    ]);
  });

  it("lists only the marked books, across all members, in the borrowed view", () => {
    const { books, borrowedCount } = shelf(BORROWED_FILTER_VALUE);
    expect(books).toEqual(MARKED_BOOKS);
    expect(borrowedCount).toBe(MARKED_BOOKS.length);
  });

  it.each<{ filterMember: MemberFilterValue }>([
    { filterMember: "all" },
    { filterMember: "all-except-self" },
    { filterMember: VIEWER },
    { filterMember: ALICE },
    { filterMember: HIDDEN_FILTER_VALUE },
  ])("reports the same borrowed count under $filterMember", (row) => {
    expect(shelf(row.filterMember).borrowedCount).toBe(MARKED_BOOKS.length);
  });

  it("keeps a hidden copy in the borrowed view and its count", () => {
    const hidden = [familyPrefRef(BOB, READ_BEFORE)];

    // Positive companion: the copy really is hidden from the normal view.
    expect(shelf("all", { hidden }).books).toContainEqual([
      READ_BEFORE,
      [VIEWER],
      undefined,
    ]);

    const { books, borrowedCount } = shelf(BORROWED_FILTER_VALUE, { hidden });
    expect(books).toEqual(MARKED_BOOKS);
    expect(borrowedCount).toBe(MARKED_BOOKS.length);
  });

  it("is an empty view with a 0 count when nothing is marked", () => {
    expect(shelf(BORROWED_FILTER_VALUE, { marks: new Map() })).toMatchObject({
      books: [],
      borrowedCount: 0,
    });
  });
});

describe("useFamilyShelfBooks merged copies", () => {
  /** The viewer and Alice both share LENT; Alice's copy has another title. */
  const PAIR: MemberBooks[] = [
    { userId: VIEWER, displayName: "我", books: [book(LENT)] },
    {
      userId: ALICE,
      displayName: "Alice",
      books: [{ ...book(LENT), title: "Alice 的版本" }, book(NEVER)],
    },
  ];
  const MINE = familyPrefRef(VIEWER, LENT);
  const HERS = familyPrefRef(ALICE, LENT);

  /** Each book as [id, its owners], for the pair family with no borrow marks. */
  function pairShelf(filterMember: MemberFilterValue, options: Options = {}) {
    const view = shelf(filterMember, {
      members: PAIR,
      marks: new Map(),
      ...options,
    });
    return { ...view, books: view.books.map(([id, owners]) => [id, owners]) };
  }

  it("gives a book two members share one entry, each owner with their own title", () => {
    const [shared, ...rest] = pairShelf("all").memberFilteredBooks;
    expect(shared.title).toBe(`Book ${LENT}`);
    expect(shared.owners).toMatchObject([
      { memberName: "我", title: `Book ${LENT}` },
      { memberName: "Alice", title: "Alice 的版本" },
    ]);
    expect(rest.map((b) => b.bookId)).toEqual([NEVER]);
  });

  it.each<{
    name: string;
    filterMember: MemberFilterValue;
    options?: Options;
    expected: Array<[string, string[]]>;
  }>([
    {
      name: "one member's books",
      filterMember: ALICE,
      expected: [
        [LENT, [ALICE]],
        [NEVER, [ALICE]],
      ],
    },
    {
      name: "the other members' books, without the viewer's copy",
      filterMember: "all-except-self",
      expected: [
        [LENT, [ALICE]],
        [NEVER, [ALICE]],
      ],
    },
    {
      name: "everyone's books, a partly hidden one under the owner left",
      filterMember: "all",
      options: { hidden: [HERS] },
      expected: [
        [LENT, [VIEWER]],
        [NEVER, [ALICE]],
      ],
    },
    {
      name: "hidden books, a partly hidden one under its hidden owner",
      filterMember: HIDDEN_FILTER_VALUE,
      options: { hidden: [HERS] },
      expected: [[LENT, [ALICE]]],
    },
    {
      name: "hidden books, one hidden for both owners once",
      filterMember: HIDDEN_FILTER_VALUE,
      options: { hidden: [MINE, HERS] },
      expected: [[LENT, [VIEWER, ALICE]]],
    },
    {
      name: "favorites, a partly favorited one under every owner",
      filterMember: FAVORITE_FILTER_VALUE,
      options: { favorites: [HERS] },
      expected: [[LENT, [VIEWER, ALICE]]],
    },
    {
      name: "favorites, whatever is hidden",
      filterMember: FAVORITE_FILTER_VALUE,
      options: { favorites: [MINE], hidden: [MINE, HERS] },
      expected: [[LENT, [VIEWER, ALICE]]],
    },
  ])("lists $name", ({ filterMember, options, expected }) => {
    expect(pairShelf(filterMember, options).books).toEqual(expected);
  });

  it("counts a book marked on both copies once", () => {
    const refs = [MINE, HERS];
    expect(pairShelf("all", { hidden: refs, favorites: refs })).toMatchObject({
      hiddenCount: 1,
      favoriteCount: 1,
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
    const { memberFilteredBooks } = shelf("all", { members });
    const [inSeries, single] = memberFilteredBooks;
    expect(inSeries.searchAlias).toBe("系列一");
    expect(single).not.toHaveProperty("searchAlias");
  });

  describe("when the server's book carries its own searchAlias", () => {
    /** `book` plus an alias that throws when anything turns it into text. */
    function shelfWithServerAlias(extra: Partial<BookEntry>) {
      const fromServer = {
        ...book(LENT),
        ...extra,
        searchAlias: { toString: 1, valueOf: 1 },
      };
      const members: MemberBooks[] = [
        { userId: ALICE, displayName: "Alice", books: [fromServer] },
      ];
      return shelf("all", { members }).memberFilteredBooks;
    }

    it("drops it from a book without a series", () => {
      const books = shelfWithServerAlias({});
      expect(books.map((b) => b.bookId)).toEqual([LENT]);
      expect(books[0]).not.toHaveProperty("searchAlias");
    });

    it("replaces it with the series name", () => {
      const books = shelfWithServerAlias({
        seriesId: "s1",
        seriesTitle: "系列一",
        seriesOrder: 1,
      });
      expect(books.map((b) => b.searchAlias)).toEqual(["系列一"]);
    });
  });
});
