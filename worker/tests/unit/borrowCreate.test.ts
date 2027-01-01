import { describe, expect, it } from "vitest";
import {
  BoolFlag,
  BorrowStatus,
  BORROW_MAX_PENDING_PER_BORROWER,
  type BorrowRequest,
  type FamilyMember,
} from "../../src/kv/schema";
import {
  isMemberLendingEnabled,
  normalizeBookCoverUrl,
  parseBorrowItem,
  planBorrowBatch,
  type BorrowBatchPlanInput,
  type BorrowItem,
} from "../../src/services/borrowCreate";
import {
  BORROW_BOOK_AUTHOR_MAX_LENGTH,
  BORROW_BOOK_ID_MAX_LENGTH,
  BORROW_BOOK_TITLE_MAX_LENGTH,
  BORROW_COVER_URL_MAX_LENGTH,
} from "../../src/utils/validation";
import { NOBODY, USER1, USER2, USER3, USER4 } from "../helpers/ids";

/**
 * Pure borrow-create rules (`src/services/borrowCreate.ts`), shared by the
 * single-book route and its `/batch` twin. The routes themselves are covered by
 * tests/unit/borrow.test.ts and tests/integration/borrow-batch.test.ts.
 *
 * PRECEDENCE. The order of `parseBorrowItem`'s four checks, and of the five
 * per-item verdicts of `planBorrowBatch`, is API contract. Each precedence row
 * breaks TWO neighbouring rules at once, so swapping those two checks turns it
 * red; a row that breaks one rule only cannot see the order.
 *
 * COPY. The `parseBorrowItem` messages are written out as literals because the
 * single-book route returned the same ones before they moved here.
 *
 * THE PLAN FIXTURE. USER1 is the caller, USER2 and USER3 can lend, USER4 has
 * lending switched off. `plan` fills in everything a case does not name.
 */

const VALID_COVER_URL = "https://cdn.readmoo.com/cover/cover.jpg";
const FAMILY_ID = "abcd-1234";
const NOW = "2026-03-01T12:00:00.000Z";

const MISSING = {
  ok: false,
  code: "MISSING_FIELDS",
  message: "bookId, bookTitle, bookAuthor, and ownerId are required",
};
const INVALID = {
  ok: false,
  code: "INVALID_FIELDS",
  message: "All fields must be strings within length limits",
};
const BAD_OWNER_ID = {
  ok: false,
  code: "INVALID_USER_ID",
  message: "ownerId format is invalid",
};
const BAD_COVER = {
  ok: false,
  code: "INVALID_COVER_URL",
  message: "bookCoverUrl must be an https URL on a Readmoo host",
};

function item(overrides: Partial<BorrowItem> = {}): BorrowItem {
  return {
    bookId: "book-1",
    bookTitle: "Title",
    bookAuthor: "Author",
    bookCoverUrl: VALID_COVER_URL,
    ownerId: USER2,
    ...overrides,
  };
}

/** A whitelisted cover URL of exactly `length` characters. */
function coverOfLength(length: number): string {
  const prefix = "https://cdn.readmoo.com/";
  return prefix + "c".repeat(length - prefix.length);
}

describe("isMemberLendingEnabled", () => {
  it.each([
    { label: "TRUE", canLend: BoolFlag.TRUE, expected: true },
    { label: "absent (older record)", canLend: undefined, expected: true },
    { label: "FALSE", canLend: BoolFlag.FALSE, expected: false },
  ])("canLend $label ⇒ $expected", ({ canLend, expected }) => {
    const member = {
      userId: USER2,
      displayName: "Bob",
      canLend,
    } as FamilyMember;
    expect(isMemberLendingEnabled(member)).toBe(expected);
  });
});

describe("normalizeBookCoverUrl", () => {
  it.each([
    { label: "undefined", value: undefined, expected: "" },
    { label: "null", value: null, expected: "" },
    { label: "an empty string", value: "", expected: "" },
    { label: "a string", value: "anything", expected: "anything" },
    { label: "0", value: 0, expected: null },
    { label: "false", value: false, expected: null },
    { label: "an object", value: {}, expected: null },
  ])("$label ⇒ $expected", ({ value, expected }) => {
    expect(normalizeBookCoverUrl(value)).toBe(expected);
  });
});

describe("parseBorrowItem", () => {
  it("returns the five fields and drops anything else in the body", () => {
    expect(parseBorrowItem({ ...item(), status: 1, familyId: "x" })).toEqual({
      ok: true,
      item: item(),
    });
  });

  it("accepts an empty bookAuthor and keeps it as is", () => {
    expect(parseBorrowItem(item({ bookAuthor: "" }))).toEqual({
      ok: true,
      item: item({ bookAuthor: "" }),
    });
  });

  it.each([
    { label: "absent", cover: undefined },
    { label: "null", cover: null },
    { label: "empty", cover: "" },
  ])('stores a cover that is $label as ""', ({ cover }) => {
    expect(parseBorrowItem({ ...item(), bookCoverUrl: cover })).toEqual({
      ok: true,
      item: item({ bookCoverUrl: "" }),
    });
  });

  it("accepts every field at exactly its length cap", () => {
    const longest = item({
      bookId: "i".repeat(BORROW_BOOK_ID_MAX_LENGTH),
      bookTitle: "t".repeat(BORROW_BOOK_TITLE_MAX_LENGTH),
      bookAuthor: "a".repeat(BORROW_BOOK_AUTHOR_MAX_LENGTH),
      bookCoverUrl: coverOfLength(BORROW_COVER_URL_MAX_LENGTH),
    });
    expect(parseBorrowItem(longest)).toEqual({ ok: true, item: longest });
  });

  it.each([
    { label: "null", raw: null },
    { label: "undefined", raw: undefined },
    { label: "a string", raw: "book-1" },
    { label: "a number", raw: 7 },
    { label: "an array", raw: [item()] },
    { label: "an empty object", raw: {} },
    { label: "no bookId", raw: { ...item(), bookId: undefined } },
    { label: "an empty bookId", raw: item({ bookId: "" }) },
    { label: "no bookTitle", raw: { ...item(), bookTitle: undefined } },
    { label: "no bookAuthor", raw: { ...item(), bookAuthor: undefined } },
    { label: "a null bookAuthor", raw: { ...item(), bookAuthor: null } },
    { label: "no ownerId", raw: { ...item(), ownerId: undefined } },
  ])("answers MISSING_FIELDS for $label", ({ raw }) => {
    expect(parseBorrowItem(raw)).toEqual(MISSING);
  });

  it.each([
    { label: "a numeric bookId", patch: { bookId: 1 } },
    { label: "an object bookTitle", patch: { bookTitle: {} } },
    { label: "a bookAuthor of 0", patch: { bookAuthor: 0 } },
    { label: "a bookAuthor of false", patch: { bookAuthor: false } },
    { label: "an array ownerId", patch: { ownerId: [USER2] } },
    { label: "a cover of 0", patch: { bookCoverUrl: 0 } },
    {
      label: "a bookId over the cap",
      patch: { bookId: "i".repeat(BORROW_BOOK_ID_MAX_LENGTH + 1) },
    },
    {
      label: "a bookTitle over the cap",
      patch: { bookTitle: "t".repeat(BORROW_BOOK_TITLE_MAX_LENGTH + 1) },
    },
    {
      label: "a bookAuthor over the cap",
      patch: { bookAuthor: "a".repeat(BORROW_BOOK_AUTHOR_MAX_LENGTH + 1) },
    },
    {
      label: "a whitelisted cover over the cap",
      patch: { bookCoverUrl: coverOfLength(BORROW_COVER_URL_MAX_LENGTH + 1) },
    },
  ])("answers INVALID_FIELDS for $label", ({ patch }) => {
    expect(parseBorrowItem({ ...item(), ...patch })).toEqual(INVALID);
  });

  it.each([
    { label: "not hex", ownerId: "bob" },
    { label: "uppercase", ownerId: "A".repeat(64) },
    { label: "one character short", ownerId: "a".repeat(63) },
  ])("answers INVALID_USER_ID for an ownerId that is $label", ({ ownerId }) => {
    expect(parseBorrowItem(item({ ownerId }))).toEqual(BAD_OWNER_ID);
  });

  it.each([
    { label: "another host", bookCoverUrl: "https://evil.example/c.jpg" },
    { label: "http", bookCoverUrl: "http://cdn.readmoo.com/c.jpg" },
    { label: "a look-alike", bookCoverUrl: "https://readmoo.com.evil.example" },
  ])("answers INVALID_COVER_URL for $label", ({ bookCoverUrl }) => {
    expect(parseBorrowItem(item({ bookCoverUrl }))).toEqual(BAD_COVER);
  });

  // See the header → "PRECEDENCE".
  it.each([
    {
      label: "MISSING_FIELDS before INVALID_FIELDS",
      raw: { ...item(), bookId: undefined, bookTitle: 1 },
      expected: MISSING,
    },
    {
      label: "INVALID_FIELDS before INVALID_USER_ID",
      raw: { ...item(), bookTitle: 1, ownerId: "bob" },
      expected: INVALID,
    },
    {
      label: "a wrong-typed cover (INVALID_FIELDS) before INVALID_USER_ID",
      raw: { ...item(), bookCoverUrl: 0, ownerId: "bob" },
      expected: INVALID,
    },
    {
      label: "INVALID_USER_ID before INVALID_COVER_URL",
      raw: item({ ownerId: "bob", bookCoverUrl: "https://evil.example/c.jpg" }),
      expected: BAD_OWNER_ID,
    },
  ])("checks $label", ({ raw, expected }) => {
    expect(parseBorrowItem(raw)).toEqual(expected);
  });
});

// ===== planBorrowBatch =====

const MEMBERS: FamilyMember[] = [
  { userId: USER1, displayName: "Alice", canLend: BoolFlag.TRUE },
  { userId: USER2, displayName: "Bob", canLend: BoolFlag.TRUE },
  { userId: USER3, displayName: "Carol", canLend: BoolFlag.TRUE },
  { userId: USER4, displayName: "Dave", canLend: BoolFlag.FALSE },
];

function record(overrides: Partial<BorrowRequest> = {}): BorrowRequest {
  return {
    ...item(),
    requestId: "existing",
    familyId: FAMILY_ID,
    borrowerId: USER1,
    borrowerName: "Alice",
    status: BorrowStatus.PENDING,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

/** `count` PENDING records of `borrowerId`, on books `held-0`, `held-1`, … */
function pendingRecords(count: number, borrowerId = USER1): BorrowRequest[] {
  return Array.from({ length: count }, (_, i) =>
    record({ requestId: `held-${i}`, bookId: `held-${i}`, borrowerId }),
  );
}

/** Run the plan with the default fixture. See the header → "THE PLAN FIXTURE". */
function plan(items: BorrowItem[], over: Partial<BorrowBatchPlanInput> = {}) {
  let minted = 0;
  const result = planBorrowBatch({
    items,
    familyId: FAMILY_ID,
    callerId: USER1,
    callerName: "Alice",
    activeOwnerIds: new Set(MEMBERS.map((m) => m.userId)),
    members: MEMBERS,
    requests: [],
    now: NOW,
    newId: () => `new-${++minted}`,
    ...over,
  });
  return { ...result, minted };
}

const acceptedIds = (result: { accepted: BorrowRequest[] }) =>
  result.accepted.map((r) => r.bookId);

describe("planBorrowBatch — accepted items", () => {
  it("builds one PENDING record per item, in order, with its own id and the shared time", () => {
    const items = [
      item({ bookId: "a" }),
      item({ bookId: "b", ownerId: USER3, bookCoverUrl: "", bookAuthor: "" }),
    ];

    const { accepted, rejected, minted } = plan(items);

    const common = {
      familyId: FAMILY_ID,
      borrowerId: USER1,
      borrowerName: "Alice",
      status: BorrowStatus.PENDING,
      createdAt: NOW,
      updatedAt: NOW,
    };
    expect(accepted).toEqual([
      { ...items[0], ...common, requestId: "new-1" },
      { ...items[1], ...common, requestId: "new-2" },
    ]);
    expect(rejected).toEqual([]);
    expect(minted).toBe(2);
  });

  it.each([
    {
      label: "the caller's own finished or lent record of the book",
      requests: [
        BorrowStatus.LENT,
        BorrowStatus.RETURNED,
        BorrowStatus.REJECTED,
        BorrowStatus.CANCELLED,
      ].map((status) => record({ bookId: "a", status })),
    },
    {
      label: "another member's PENDING request for the book",
      requests: [record({ bookId: "a", borrowerId: USER3 })],
    },
    {
      label: "another member's full set of PENDING requests",
      requests: pendingRecords(BORROW_MAX_PENDING_PER_BORROWER, USER3),
    },
  ])("is not blocked by $label", ({ requests }) => {
    const result = plan([item({ bookId: "a" })], { requests });
    expect(acceptedIds(result)).toEqual(["a"]);
    expect(result.rejected).toEqual([]);
  });
});

describe("planBorrowBatch — rejection reasons", () => {
  const listedOnly = new Set([USER1, USER3]);
  const full = pendingRecords(BORROW_MAX_PENDING_PER_BORROWER);

  it.each<{
    label: string;
    code: string;
    entry: BorrowItem;
    over?: Partial<BorrowBatchPlanInput>;
  }>([
    {
      label: "the caller's own book",
      code: "INVALID_OWNER_SELF",
      entry: item({ ownerId: USER1 }),
    },
    {
      label: "an owner who is not in the family",
      code: "INVALID_OWNER",
      entry: item({ ownerId: NOBODY }),
    },
    {
      label: "an owner who is listed but not active",
      code: "INVALID_OWNER",
      entry: item({ ownerId: USER2 }),
      over: { activeOwnerIds: listedOnly },
    },
    {
      label: "an owner with lending switched off",
      code: "LENDING_DISABLED",
      entry: item({ ownerId: USER4 }),
    },
    {
      label: "a book the caller already has a PENDING request for",
      code: "DUPLICATE_REQUEST",
      entry: item({ bookId: "a" }),
      over: { requests: [record({ bookId: "a" })] },
    },
    {
      label: "a caller who already has the maximum PENDING requests",
      code: "TOO_MANY_PENDING_REQUESTS",
      entry: item({ bookId: "a" }),
      over: { requests: full },
    },
    // Precedence rows: two reasons apply. See the header → "PRECEDENCE".
    {
      label: "their own book while no owner is active",
      code: "INVALID_OWNER_SELF",
      entry: item({ ownerId: USER1 }),
      over: { activeOwnerIds: new Set() },
    },
    {
      label: "an inactive owner who also has lending switched off",
      code: "INVALID_OWNER",
      entry: item({ ownerId: USER4 }),
      over: { activeOwnerIds: listedOnly },
    },
    {
      label: "a switched-off owner's book that is already requested",
      code: "LENDING_DISABLED",
      entry: item({ bookId: "a", ownerId: USER4 }),
      over: { requests: [record({ bookId: "a" })] },
    },
    {
      label: "an already requested book while the caller is at the maximum",
      code: "DUPLICATE_REQUEST",
      entry: item({ bookId: "held-0" }),
      over: { requests: full },
    },
  ])("answers $code for $label", ({ code, entry, over }) => {
    const result = plan([entry], over);

    expect(result.accepted).toEqual([]);
    expect(result.rejected).toEqual([
      { bookId: entry.bookId, ownerId: entry.ownerId, code },
    ]);
    expect(result.minted).toBe(0);
  });
});

describe("planBorrowBatch — items affect the ones after them", () => {
  it("rejects a book repeated in the batch, whoever the second owner is", () => {
    const result = plan([
      item({ bookId: "a", ownerId: USER2 }),
      item({ bookId: "a", ownerId: USER3 }),
      item({ bookId: "b" }),
    ]);

    expect(acceptedIds(result)).toEqual(["a", "b"]);
    expect(result.rejected).toEqual([
      { bookId: "a", ownerId: USER3, code: "DUPLICATE_REQUEST" },
    ]);
  });

  it("does not let a rejected item block the same book from another owner", () => {
    const result = plan([
      item({ bookId: "a", ownerId: USER4 }),
      item({ bookId: "a", ownerId: USER2 }),
    ]);

    expect(acceptedIds(result)).toEqual(["a"]);
    expect(result.rejected.map((r) => r.code)).toEqual(["LENDING_DISABLED"]);
  });

  it("accepts a batch that fills the PENDING places exactly", () => {
    const result = plan([item({ bookId: "a" }), item({ bookId: "b" })], {
      requests: pendingRecords(BORROW_MAX_PENDING_PER_BORROWER - 2),
    });

    expect(acceptedIds(result)).toEqual(["a", "b"]);
    expect(result.rejected).toEqual([]);
  });

  it("rejects only the items past the last PENDING place, and a rejected item uses none", () => {
    const result = plan(
      [
        item({ bookId: "a" }),
        item({ bookId: "off", ownerId: USER4 }),
        item({ bookId: "b" }),
        item({ bookId: "c" }),
        item({ bookId: "a" }),
        item({ bookId: "d" }),
      ],
      { requests: pendingRecords(BORROW_MAX_PENDING_PER_BORROWER - 2) },
    );

    expect(acceptedIds(result)).toEqual(["a", "b"]);
    expect(result.rejected.map(({ bookId, code }) => [bookId, code])).toEqual([
      ["off", "LENDING_DISABLED"],
      ["c", "TOO_MANY_PENDING_REQUESTS"],
      ["a", "DUPLICATE_REQUEST"],
      ["d", "TOO_MANY_PENDING_REQUESTS"],
    ]);
  });
});
