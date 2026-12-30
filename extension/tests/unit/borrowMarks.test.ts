import { describe, it, expect } from "vitest";
import {
  BORROWED_FILTER_LABEL,
  BORROW_MARK_LABEL,
  buildBorrowMarks,
  collectSeenLoanIds,
  countBorrowMarked,
  markForBook,
  type BorrowMark,
} from "moo-family-bookshelf-shared/borrow/marks";
import {
  BorrowStatus,
  type BorrowRequest,
} from "moo-family-bookshelf-shared/borrow/types";

/**
 * The borrow-mark rules (`shared/src/borrow/marks.ts`), one module both apps import, so this table
 * lives once, here; each app's own suites (`useBorrowMarks`, `useFamilyShelfBooks`, the card / row /
 * shelf component tests) prove the wiring. The 繁中 labels are pinned against their literals below;
 * every other suite takes them from the shared constants.
 */

const VIEWER = "viewer";
const LENDER = "lender";
const BOOK = "210000000000001";
const OTHER_BOOK = "210000000000002";

function request(overrides: Partial<BorrowRequest> = {}): BorrowRequest {
  return {
    requestId: "req-1",
    familyId: "fam-1",
    borrowerId: VIEWER,
    borrowerName: "我",
    ownerId: LENDER,
    bookId: BOOK,
    bookTitle: "書一",
    bookAuthor: "",
    bookCoverUrl: "",
    status: BorrowStatus.LENT,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

/** A member record as `countBorrowMarked` reads it. */
function member(userId: string, bookIds: string[]) {
  return { userId, books: bookIds.map((bookId) => ({ bookId })) };
}

describe("borrow mark copy", () => {
  it("pins the production literals", () => {
    expect(BORROW_MARK_LABEL).toEqual({
      borrowing: "借閱中",
      borrowed: "借閱過",
    });
    expect(BORROWED_FILTER_LABEL).toBe("借閱過");
  });
});

describe("buildBorrowMarks", () => {
  const byStatus: Array<{ status: BorrowStatus; mark: BorrowMark | null }> = [
    { status: BorrowStatus.PENDING, mark: null },
    { status: BorrowStatus.LENT, mark: "borrowing" },
    { status: BorrowStatus.RETURNED, mark: "borrowed" },
    { status: BorrowStatus.REJECTED, mark: null },
    { status: BorrowStatus.CANCELLED, mark: null },
  ];

  it("covers every borrow status in the table", () => {
    const all = Object.values(BorrowStatus).filter(
      (v): v is BorrowStatus => typeof v === "number",
    );
    expect(byStatus.map((row) => row.status).sort()).toEqual(all.sort());
  });

  it.each(byStatus)(
    "marks the viewer's own request of status $status as $mark",
    ({ status, mark }) => {
      const marks = buildBorrowMarks([request({ status })], [], VIEWER);
      expect([...marks]).toEqual(mark === null ? [] : [[BOOK, mark]]);
    },
  );

  // Another member's loan of the viewer's own book reaches the viewer's list too.
  it.each([
    { status: BorrowStatus.LENT, name: "lent" },
    { status: BorrowStatus.RETURNED, name: "returned" },
  ])("never marks another borrower's $name request", ({ status }) => {
    const marks = buildBorrowMarks(
      [request({ status, borrowerId: "sibling", ownerId: VIEWER })],
      [],
      VIEWER,
    );
    expect([...marks]).toEqual([]);
  });

  it("marks an id only the server remembers as borrowed", () => {
    expect([...buildBorrowMarks([], [BOOK], VIEWER)]).toEqual([
      [BOOK, "borrowed"],
    ]);
  });

  it.each([
    {
      name: "a remembered id",
      requests: [request({ status: BorrowStatus.LENT })],
      remembered: [BOOK],
    },
    {
      name: "an earlier returned request",
      requests: [
        request({ requestId: "old", status: BorrowStatus.RETURNED }),
        request({ requestId: "new", status: BorrowStatus.LENT }),
      ],
      remembered: [],
    },
    {
      name: "a returned request listed after it",
      requests: [
        request({ requestId: "new", status: BorrowStatus.LENT }),
        request({ requestId: "old", status: BorrowStatus.RETURNED }),
      ],
      remembered: [],
    },
  ])("lets an active loan win over $name", ({ requests, remembered }) => {
    expect([...buildBorrowMarks(requests, remembered, VIEWER)]).toEqual([
      [BOOK, "borrowing"],
    ]);
  });

  it.each([
    { status: BorrowStatus.PENDING, name: "pending" },
    { status: BorrowStatus.REJECTED, name: "rejected" },
    { status: BorrowStatus.CANCELLED, name: "cancelled" },
  ])(
    "keeps a remembered book borrowed while a new request for it is $name",
    ({ status }) => {
      expect([
        ...buildBorrowMarks([request({ status })], [BOOK], VIEWER),
      ]).toEqual([[BOOK, "borrowed"]]);
    },
  );

  it("marks each book on its own", () => {
    const marks = buildBorrowMarks([request()], [OTHER_BOOK], VIEWER);
    expect(marks.get(BOOK)).toBe("borrowing");
    expect(marks.get(OTHER_BOOK)).toBe("borrowed");
    expect(marks.size).toBe(2);
  });

  it("marks nothing for empty inputs", () => {
    expect(buildBorrowMarks([], [], VIEWER).size).toBe(0);
  });
});

describe("collectSeenLoanIds", () => {
  const byStatus: Array<{ status: BorrowStatus; name: string; adds: boolean }> =
    [
      { status: BorrowStatus.PENDING, name: "pending", adds: false },
      { status: BorrowStatus.LENT, name: "lent", adds: true },
      { status: BorrowStatus.RETURNED, name: "returned", adds: true },
      { status: BorrowStatus.REJECTED, name: "rejected", adds: false },
      { status: BorrowStatus.CANCELLED, name: "cancelled", adds: false },
    ];

  it("covers every borrow status in the table", () => {
    const all = Object.values(BorrowStatus).filter(
      (v): v is BorrowStatus => typeof v === "number",
    );
    expect(byStatus.map((row) => row.status).sort()).toEqual(all.sort());
  });

  it.each(byStatus)(
    "adds the viewer's own request only when it is a loan ($name: $adds)",
    ({ status, adds }) => {
      const seen = collectSeenLoanIds(new Set(), [request({ status })], VIEWER);
      expect([...seen]).toEqual(adds ? [BOOK] : []);
    },
  );

  it.each(byStatus)("never adds another borrower's $name request", (row) => {
    const requests = [
      request({ status: row.status, borrowerId: "sibling", ownerId: VIEWER }),
    ];
    expect([...collectSeenLoanIds(new Set(), requests, VIEWER)]).toEqual([]);
  });

  it("adds new ids to the ones already seen, each once, without touching its input", () => {
    const seen: ReadonlySet<string> = new Set([BOOK]);
    const next = collectSeenLoanIds(
      seen,
      [
        request({ requestId: "again" }),
        request({ requestId: "new-1", bookId: OTHER_BOOK }),
        request({
          requestId: "new-2",
          bookId: OTHER_BOOK,
          status: BorrowStatus.RETURNED,
        }),
      ],
      VIEWER,
    );

    expect([...next]).toEqual([BOOK, OTHER_BOOK]);
    expect(next).not.toBe(seen);
    expect([...seen]).toEqual([BOOK]);
  });

  it.each([
    { name: "no requests at all", requests: [] },
    {
      name: "only loans already seen",
      requests: [request(), request({ status: BorrowStatus.RETURNED })],
    },
    {
      name: "only a request that is not a loan",
      requests: [request({ bookId: OTHER_BOOK, status: BorrowStatus.PENDING })],
    },
    {
      name: "only another borrower's loan",
      requests: [request({ bookId: OTHER_BOOK, borrowerId: "sibling" })],
    },
  ])("returns the very same set for $name", ({ requests }) => {
    const seen: ReadonlySet<string> = new Set([BOOK]);
    expect(collectSeenLoanIds(seen, requests, VIEWER)).toBe(seen);
    expect([...seen]).toEqual([BOOK]);
  });
});

describe("markForBook", () => {
  const marks = new Map<string, BorrowMark>([
    [BOOK, "borrowing"],
    [OTHER_BOOK, "borrowed"],
  ]);

  it.each([
    {
      name: "the lender's copy of a book on loan",
      ownerId: LENDER,
      bookId: BOOK,
      expected: "borrowing",
    },
    {
      name: "another member's copy of the same book",
      ownerId: "sibling",
      bookId: BOOK,
      expected: "borrowing",
    },
    {
      name: "a book borrowed before",
      ownerId: LENDER,
      bookId: OTHER_BOOK,
      expected: "borrowed",
    },
    {
      name: "the viewer's own copy",
      ownerId: VIEWER,
      bookId: BOOK,
      expected: undefined,
    },
    {
      name: "a book never borrowed",
      ownerId: LENDER,
      bookId: "210000000000009",
      expected: undefined,
    },
  ])("returns $expected for $name", ({ ownerId, bookId, expected }) => {
    expect(markForBook(marks, ownerId, bookId, VIEWER)).toBe(expected);
  });
});

describe("countBorrowMarked", () => {
  const marks = new Map<string, BorrowMark>([
    [BOOK, "borrowing"],
    [OTHER_BOOK, "borrowed"],
  ]);

  it.each([
    { name: "no members", members: [], expected: 0 },
    {
      name: "both kinds of mark on one shelf",
      members: [member(LENDER, [BOOK, OTHER_BOOK, "210000000000009"])],
      expected: 2,
    },
    {
      name: "one book two members share",
      members: [member(LENDER, [BOOK]), member("sibling", [BOOK])],
      expected: 1,
    },
    {
      name: "a book two members share next to one only the first has",
      members: [member(LENDER, [BOOK, OTHER_BOOK]), member("sibling", [BOOK])],
      expected: 2,
    },
    {
      name: "the viewer's own copies left out",
      members: [member(VIEWER, [BOOK, OTHER_BOOK]), member(LENDER, [BOOK])],
      expected: 1,
    },
    {
      name: "marked books nobody shares any more",
      members: [member(LENDER, ["210000000000009"])],
      expected: 0,
    },
  ])("counts $expected for $name", ({ members, expected }) => {
    expect(countBorrowMarked(members, marks, VIEWER)).toBe(expected);
  });

  it("counts nothing when there are no marks", () => {
    expect(countBorrowMarked([member(LENDER, [BOOK])], new Map(), VIEWER)).toBe(
      0,
    );
  });
});
