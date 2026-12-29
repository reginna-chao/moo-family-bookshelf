/**
 * `src/services/borrowedBooks.ts` and its data access `src/kv/borrowedBooks.ts` —
 * the account's lasting list of borrowed books, `borrowedbooks:{userId}`.
 *
 * WHAT COUNTS. A LENT or RETURNED record whose `bookId` is a real Readmoo id
 * (`isRealBookId`). `loan` builds one: `bookIdAt(index)` is a 15-digit id and the
 * timestamps grow with `index`, so "oldest first" is readable at the call site.
 *
 * THE POINTER GATE. A borrower is written only while `member:{userId}` names the
 * family the records came from: `family:{id}` has no CAS and can re-list a deleted
 * account. That read must be each borrower's FIRST KV operation, issued before the
 * call returns, because member removal goes on to delete the pointer. "Issues every
 * borrower's pointer read before returning" looks at the reads before awaiting
 * anything, so another read in front, or a sequential loop, turns it red.
 *
 * FAILURES. `rememberLoans` runs in the background: it never rejects, one borrower's
 * failure does not stop another's, and the log is the event name plus
 * `summarizeErrorForLog`'s summary. The injected error DELIBERATELY names the key,
 * which carries the userId, and the value holding the book id; the exact-payload
 * assertion proves neither reaches the log (#357, #480).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { createMockKV, getPutTtl } from "../helpers/mockKv";
import { watchKvOps } from "../helpers/kvOps";
import { ALICE, BOB, CHARLIE } from "../helpers/ids";
import {
  BorrowStatus,
  kvKeys,
  MAX_BORROWED_BOOK_IDS,
  type BorrowRequest,
} from "../../src/kv/schema";
import {
  deleteBorrowedBooks,
  putBorrowedBooks,
  readBorrowedBooks,
} from "../../src/kv/borrowedBooks";
import {
  isLoan,
  mergeBorrowedBookIds,
  rememberLoans,
} from "../../src/services/borrowedBooks";

const FAMILY_ID = "abcd-1234";
const OTHER_FAMILY_ID = "wxyz-9876";
const BASE_MS = Date.parse("2026-03-01T12:00:00.000Z");

let kv: KVNamespace;
let consoleError: ReturnType<typeof vi.spyOn>;

/** A real-shaped 15-digit book id. */
function bookIdAt(index: number): string {
  return `2104394680${String(index).padStart(5, "0")}`;
}

function bookIds(count: number, from = 0): string[] {
  return Array.from({ length: count }, (_, i) => bookIdAt(from + i));
}

/** BOB's RETURNED loan of ALICE's book. See the header → "WHAT COUNTS". */
function loan(
  index: number,
  overrides: Partial<BorrowRequest> = {},
): BorrowRequest {
  const at = new Date(BASE_MS + index * 1000).toISOString();
  return {
    requestId: `aaaaaaaa-bbbb-4ccc-8ddd-${String(index).padStart(12, "0")}`,
    familyId: FAMILY_ID,
    borrowerId: BOB,
    borrowerName: "Bob",
    ownerId: ALICE,
    bookId: bookIdAt(index),
    bookTitle: `Book ${index}`,
    bookAuthor: "Author",
    bookCoverUrl: "",
    status: BorrowStatus.RETURNED,
    createdAt: at,
    updatedAt: at,
    ...overrides,
  };
}

function stored(userId: string): Promise<unknown> {
  return kv.get(kvKeys.borrowedBooks(userId), "json");
}

/** Reject `op` on `key` with an error naming the key and a book id. */
function failOn(op: "get" | "put", key: string): void {
  const real = (kv[op] as (...args: unknown[]) => unknown).bind(kv);
  vi.spyOn(kv, op).mockImplementation(((...args: unknown[]) =>
    args[0] === key
      ? Promise.reject(
          new Error(
            `KV ${op.toUpperCase()} failed: 503 Service Unavailable ${key} ${bookIdAt(0)}`,
          ),
        )
      : real(...args)) as never);
}

beforeEach(async () => {
  kv = createMockKV();
  consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
  for (const userId of [ALICE, BOB, CHARLIE]) {
    await kv.put(kvKeys.member(userId), FAMILY_ID);
  }
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("isLoan", () => {
  it.each([
    { label: "PENDING", status: BorrowStatus.PENDING, expected: false },
    { label: "LENT", status: BorrowStatus.LENT, expected: true },
    { label: "RETURNED", status: BorrowStatus.RETURNED, expected: true },
    { label: "REJECTED", status: BorrowStatus.REJECTED, expected: false },
    { label: "CANCELLED", status: BorrowStatus.CANCELLED, expected: false },
  ])("answers $expected for $label", ({ status, expected }) => {
    expect(isLoan(loan(0, { status }))).toBe(expected);
  });
});

describe("mergeBorrowedBookIds", () => {
  const cap = MAX_BORROWED_BOOK_IDS;

  it.each<{
    label: string;
    existing: string[];
    incoming: string[];
    expected: string[] | null;
  }>([
    {
      label: "null when nothing comes in",
      existing: ["a"],
      incoming: [],
      expected: null,
    },
    {
      label: "null when every id is already known",
      existing: ["a", "b"],
      incoming: ["b", "a", "b"],
      expected: null,
    },
    {
      label: "the incoming ids for an empty list",
      existing: [],
      incoming: ["b", "a"],
      expected: ["b", "a"],
    },
    {
      label: "known ids in place and only the new one appended",
      existing: ["a", "b"],
      incoming: ["b", "c", "a"],
      expected: ["a", "b", "c"],
    },
    {
      label: "an id repeated in the input once",
      existing: ["a"],
      incoming: ["b", "b"],
      expected: ["a", "b"],
    },
    {
      label: "everything at exactly the cap",
      existing: bookIds(cap - 1),
      incoming: [bookIdAt(cap - 1)],
      expected: bookIds(cap),
    },
    {
      label: "the newest ids past the cap, first remembered dropped",
      existing: bookIds(cap),
      incoming: bookIds(2, cap),
      expected: bookIds(cap, 2),
    },
    {
      label: "the newest of an input longer than the cap",
      existing: [],
      incoming: bookIds(cap + 3),
      expected: bookIds(cap, 3),
    },
  ])("returns $label", ({ existing, incoming, expected }) => {
    expect(mergeBorrowedBookIds(existing, incoming)).toEqual(expected);
  });

  it("holds at most 2000 ids", () => {
    // The number the API description and docs state; every other case follows the constant.
    expect(MAX_BORROWED_BOOK_IDS).toBe(2000);
  });

  it("leaves its inputs untouched", () => {
    const existing = ["a"];
    const incoming = ["b"];

    mergeBorrowedBookIds(existing, incoming);

    expect({ existing, incoming }).toEqual({
      existing: ["a"],
      incoming: ["b"],
    });
  });
});

describe("readBorrowedBooks / putBorrowedBooks / deleteBorrowedBooks", () => {
  it("round-trips the list under borrowedbooks:{userId} with no TTL", async () => {
    await putBorrowedBooks(kv, BOB, bookIds(2));

    expect(await stored(BOB)).toEqual({ bookIds: bookIds(2) });
    expect(getPutTtl(kv, kvKeys.borrowedBooks(BOB))).toBeUndefined();
    expect(await readBorrowedBooks(kv, BOB)).toEqual(bookIds(2));

    await deleteBorrowedBooks(kv, BOB);

    expect(await kv.get(kvKeys.borrowedBooks(BOB))).toBeNull();
  });

  it.each([
    { label: "no record", raw: null },
    { label: "unreadable JSON", raw: '{"bookIds":["2104' },
    { label: "JSON null", raw: "null" },
    { label: "a primitive", raw: "42" },
    { label: "a bare array", raw: JSON.stringify(bookIds(1)) },
    { label: "no bookIds field", raw: "{}" },
    { label: "a bookIds that is not an array", raw: '{"bookIds":"x"}' },
  ])("reads $label as an empty list", async ({ raw }) => {
    if (raw !== null) await kv.put(kvKeys.borrowedBooks(BOB), raw);

    expect(await readBorrowedBooks(kv, BOB)).toEqual([]);
  });

  it("skips malformed elements and keeps the real ids in order", async () => {
    await kv.put(
      kvKeys.borrowedBooks(BOB),
      JSON.stringify({
        bookIds: [bookIdAt(1), 7, null, "book-1", "18548672", {}, bookIdAt(0)],
      }),
    );

    expect(await readBorrowedBooks(kv, BOB)).toEqual([
      bookIdAt(1),
      bookIdAt(0),
    ]);
  });
});

describe("rememberLoans", () => {
  it("adds each borrower's loans to their own list, oldest first", async () => {
    await putBorrowedBooks(kv, BOB, [bookIdAt(9)]);

    await rememberLoans(kv, FAMILY_ID, [
      loan(3, { status: BorrowStatus.LENT }),
      loan(2, { borrowerId: CHARLIE }),
      loan(1),
    ]);

    expect(await stored(BOB)).toEqual({
      bookIds: [bookIdAt(9), bookIdAt(1), bookIdAt(3)],
    });
    expect(await stored(CHARLIE)).toEqual({ bookIds: [bookIdAt(2)] });
    // The lender borrowed nothing.
    expect(await stored(ALICE)).toBeNull();
  });

  it("ignores PENDING, REJECTED and CANCELLED records", async () => {
    await rememberLoans(kv, FAMILY_ID, [
      loan(0, { status: BorrowStatus.PENDING }),
      loan(1, { status: BorrowStatus.REJECTED }),
      loan(2, { status: BorrowStatus.CANCELLED }),
      loan(3),
    ]);

    expect(await stored(BOB)).toEqual({ bookIds: [bookIdAt(3)] });
  });

  it.each([
    { label: "no record", records: [] },
    {
      label: "ids that are not real book ids",
      records: [loan(0, { bookId: "book-1" }), loan(1, { bookId: "18548672" })],
    },
    {
      label: "no loan",
      records: [loan(0, { status: BorrowStatus.PENDING })],
    },
  ])("touches no KV key for $label", async ({ records }) => {
    const ops = watchKvOps(kv);

    await rememberLoans(kv, FAMILY_ID, records);

    expect(ops.getKeys()).toEqual([]);
    expect(ops.writeTrail()).toEqual([]);
  });

  it("skips the excluded borrower without a read, and still writes the others", async () => {
    const ops = watchKvOps(kv);

    await rememberLoans(
      kv,
      FAMILY_ID,
      [loan(0), loan(1, { borrowerId: CHARLIE })],
      { exclude: BOB },
    );

    expect(ops.getKeys()).toEqual([
      kvKeys.member(CHARLIE),
      kvKeys.borrowedBooks(CHARLIE),
    ]);
    expect(ops.writeTrail()).toEqual([`put ${kvKeys.borrowedBooks(CHARLIE)}`]);
  });

  it.each([
    { label: "names another family", pointer: OTHER_FAMILY_ID },
    { label: "is missing", pointer: null },
  ])(
    "writes nothing for a borrower whose member pointer $label",
    async ({ pointer }) => {
      if (pointer === null) await kv.delete(kvKeys.member(BOB));
      else await kv.put(kvKeys.member(BOB), pointer);
      const ops = watchKvOps(kv);

      await rememberLoans(kv, FAMILY_ID, [loan(0)]);

      expect(ops.getKeys()).toEqual([kvKeys.member(BOB)]);
      expect(ops.writeTrail()).toEqual([]);
      expect(consoleError).not.toHaveBeenCalled();
    },
  );

  it("reads but does not put when every id is already on the list", async () => {
    await putBorrowedBooks(kv, BOB, bookIds(2));
    const ops = watchKvOps(kv);

    await rememberLoans(kv, FAMILY_ID, [loan(0), loan(1)]);

    expect(ops.getKeys()).toEqual([
      kvKeys.member(BOB),
      kvKeys.borrowedBooks(BOB),
    ]);
    expect(ops.writeTrail()).toEqual([]);
  });

  it("issues every borrower's pointer read before returning, ahead of any other read", async () => {
    const ops = watchKvOps(kv);

    const task = rememberLoans(kv, FAMILY_ID, [
      loan(0),
      loan(1, { borrowerId: CHARLIE }),
    ]);

    // Nothing awaited yet. See the header → "THE POINTER GATE".
    expect(ops.getKeys()).toEqual([kvKeys.member(BOB), kvKeys.member(CHARLIE)]);
    await task;
    expect(await stored(BOB)).not.toBeNull();
  });

  it.each([
    {
      label: "pointer read",
      op: "get" as const,
      key: kvKeys.member(BOB),
      kvOp: "GET",
    },
    {
      label: "list read",
      op: "get" as const,
      key: kvKeys.borrowedBooks(BOB),
      kvOp: "GET",
    },
    {
      label: "list put",
      op: "put" as const,
      key: kvKeys.borrowedBooks(BOB),
      kvOp: "PUT",
    },
  ])(
    "resolves when one borrower's $label fails, writes the others, and logs no id",
    async ({ op, key, kvOp }) => {
      failOn(op, key);

      await expect(
        rememberLoans(kv, FAMILY_ID, [
          loan(0),
          loan(1, { borrowerId: CHARLIE }),
        ]),
      ).resolves.toBeUndefined();

      expect(await stored(CHARLIE)).toEqual({ bookIds: [bookIdAt(1)] });
      // The whole call, exactly: no userId, bookId or key anywhere in it.
      expect(consoleError.mock.calls).toEqual([
        [
          "BORROWED_BOOKS_WRITE_FAILED",
          { err: { name: "Error", kvOp, kvStatus: 503 } },
        ],
      ]);
    },
  );

  it("waits for every borrower when one fails early, and logs each failure", async () => {
    // BOB fails on his first operation, CHARLIE on his last: both must be settled on return.
    failOn("get", kvKeys.member(BOB));
    failOn("put", kvKeys.borrowedBooks(CHARLIE));

    await rememberLoans(kv, FAMILY_ID, [
      loan(0),
      loan(1, { borrowerId: CHARLIE }),
    ]);

    expect(consoleError.mock.calls).toEqual(
      ["GET", "PUT"].map((kvOp) => [
        "BORROWED_BOOKS_WRITE_FAILED",
        { err: { name: "Error", kvOp, kvStatus: 503 } },
      ]),
    );
  });

  it("resolves and logs when the records themselves are corrupt", async () => {
    const corrupt = [null] as unknown as BorrowRequest[];

    await expect(
      rememberLoans(kv, FAMILY_ID, corrupt),
    ).resolves.toBeUndefined();

    expect(consoleError.mock.calls).toEqual([
      ["BORROWED_BOOKS_WRITE_FAILED", { err: { name: "TypeError" } }],
    ]);
  });
});
