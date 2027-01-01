import { describe, expect, it } from "vitest";
import { BorrowStatus, type BorrowRequest } from "../../src/kv/schema";
import { planBorrowSettlement } from "../../src/services/borrowSettlement";
import { USER1, USER2, USER3, USER4 } from "../helpers/ids";

/**
 * The rules for the borrow records of a user who is no longer in the family
 * (`src/services/borrowSettlement.ts`), as a pure function.
 *
 * - A PENDING request with a gone user on either side is CANCELLED.
 * - A finished record whose BORROWER is gone leaves the index, one just
 *   cancelled included.
 * - A LENT record stays as it is, because the book may still be out.
 * - A record whose owner is gone stays with its remaining borrower.
 *
 * The index write around it is covered in tests/unit/borrowIndex.test.ts, the
 * routes in tests/integration/borrowUnlistedMembers.test.ts.
 */

const NOW = "2026-04-01T00:00:00.000Z";
const BEFORE = "2026-03-01T00:00:00.000Z";
const { PENDING, LENT, RETURNED, REJECTED, CANCELLED } = BorrowStatus;

const HERE = USER1;
const ALSO_HERE = USER2;
const GONE = USER3;
const ALSO_GONE = USER4;
const isGone = (userId: string) => [GONE, ALSO_GONE].includes(userId);

function record(
  id: number,
  borrowerId: string,
  ownerId: string,
  status: BorrowStatus,
): BorrowRequest {
  return Object.freeze({
    requestId: `request-${id}`,
    familyId: "abcd-1234",
    borrowerId,
    borrowerName: "Borrower",
    ownerId,
    bookId: String(210439468000100 + id),
    bookTitle: "Book",
    bookAuthor: "Author",
    bookCoverUrl: "",
    status,
    createdAt: BEFORE,
    updatedAt: BEFORE,
  });
}

const STATUS_NAMES = { PENDING, LENT, RETURNED, REJECTED, CANCELLED };
type StatusName = keyof typeof STATUS_NAMES;

const SIDES = {
  neither: [HERE, ALSO_HERE],
  borrower: [GONE, HERE],
  owner: [HERE, GONE],
  both: [GONE, ALSO_GONE],
} as const;

/** `same` = the input object itself; `cancelled` = a stamped CANCELLED copy. */
type Outcome = `${"kept" | "evicted"} ${"same" | "cancelled"}`;

const FINISHED: Record<keyof typeof SIDES, Outcome> = {
  neither: "kept same",
  borrower: "evicted same",
  owner: "kept same",
  both: "evicted same",
};
const RULES: Record<StatusName, Record<keyof typeof SIDES, Outcome>> = {
  PENDING: {
    neither: "kept same",
    borrower: "evicted cancelled",
    owner: "kept cancelled",
    both: "evicted cancelled",
  },
  LENT: {
    neither: "kept same",
    borrower: "kept same",
    owner: "kept same",
    both: "kept same",
  },
  RETURNED: FINISHED,
  REJECTED: FINISHED,
  CANCELLED: FINISHED,
};

const CASES = Object.entries(RULES).flatMap(([status, bySide]) =>
  Object.entries(bySide).map(([gone, outcome]) => ({
    status: status as StatusName,
    gone: gone as keyof typeof SIDES,
    outcome,
  })),
);

describe("planBorrowSettlement", () => {
  it.each(CASES)("$status, gone: $gone → $outcome", (c) => {
    const [borrowerId, ownerId] = SIDES[c.gone];
    const input = record(1, borrowerId, ownerId, STATUS_NAMES[c.status]);

    const plan = planBorrowSettlement([input], isGone, NOW);

    const [list, change] = c.outcome.split(" ") as [
      "kept" | "evicted",
      "same" | "cancelled",
    ];
    const other = list === "kept" ? "evicted" : "kept";
    expect(plan[other]).toEqual([]);
    expect(plan[list]).toHaveLength(1);
    if (change === "same") {
      expect(plan[list][0]).toBe(input);
    } else {
      // A copy: the frozen input would have thrown on a write.
      expect(plan[list][0]).toEqual({
        ...input,
        status: CANCELLED,
        updatedAt: NOW,
      });
    }
    expect(plan.cancelled).toBe(change === "cancelled" ? 1 : 0);
  });

  it("covers every borrow status", () => {
    const all = Object.values(BorrowStatus).filter(
      (value) => typeof value === "number",
    );
    expect(Object.values(STATUS_NAMES).sort()).toEqual(all.sort());
  });

  it("keeps the input's order in both lists and counts every cancellation", () => {
    const input = [
      record(1, GONE, HERE, RETURNED),
      record(2, HERE, GONE, PENDING),
      record(3, GONE, HERE, PENDING),
      record(4, GONE, HERE, LENT),
      record(5, HERE, ALSO_HERE, PENDING),
      record(6, ALSO_GONE, HERE, PENDING),
      record(7, HERE, GONE, REJECTED),
    ];

    const plan = planBorrowSettlement(input, isGone, NOW);

    const idsOf = (records: BorrowRequest[]) =>
      records.map((r) => r.requestId.replace("request-", ""));
    expect(idsOf(plan.kept)).toEqual(["2", "4", "5", "7"]);
    expect(idsOf(plan.evicted)).toEqual(["1", "3", "6"]);
    expect(plan.cancelled).toBe(3);
  });

  it("passes every record through as is when nobody is gone", () => {
    const input = Object.values(STATUS_NAMES).map((status, i) =>
      record(i, HERE, ALSO_HERE, status),
    );

    const plan = planBorrowSettlement(input, () => false, NOW);

    expect(plan.kept).toHaveLength(input.length);
    plan.kept.forEach((kept, i) => expect(kept).toBe(input[i]));
    expect(plan.evicted).toEqual([]);
    expect(plan.cancelled).toBe(0);
  });

  it("returns empty lists for an empty index", () => {
    expect(planBorrowSettlement([], () => true, NOW)).toEqual({
      kept: [],
      evicted: [],
      cancelled: 0,
    });
  });
});
