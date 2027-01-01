/** What happens to the borrow records of a user who is no longer in the family: pure, no I/O. The index write and the
 *  pointer deletes are in services/borrowIndex.ts. */
import {
  BorrowStatus,
  TERMINAL_BORROW_STATUSES,
  type BorrowRequest,
} from "../kv/schema";

/** What settling the gone users' records decided. */
export interface BorrowSettlementPlan {
  /** Records that stay in the index, in the input's relative order. */
  kept: BorrowRequest[];
  /** Terminal records to remove, because their borrower is gone. */
  evicted: BorrowRequest[];
  /** How many PENDING requests became CANCELLED, evicted ones included. */
  cancelled: number;
}

/**
 * Apply the departure rules to a whole index, for every user `isGone` names:
 *
 * 1. A PENDING request with a gone user on EITHER side becomes CANCELLED, stamped `now`.
 * 2. A TERMINAL record (one just cancelled included) whose BORROWER is gone is evicted.
 *
 * LENT is never touched, because the book may still be out. A record whose owner is gone
 * stays: it is the remaining borrower's history. PURE: a cancelled record is a copy and
 * every other record is passed through as is. Nobody gone ⇒ `kept` equals the input.
 */
export function planBorrowSettlement(
  requests: readonly BorrowRequest[],
  isGone: (userId: string) => boolean,
  now: string,
): BorrowSettlementPlan {
  const kept: BorrowRequest[] = [];
  const evicted: BorrowRequest[] = [];
  let cancelled = 0;

  for (const request of requests) {
    const borrowerGone = isGone(request.borrowerId);
    const cancels =
      request.status === BorrowStatus.PENDING &&
      (borrowerGone || isGone(request.ownerId));
    const settled = cancels
      ? { ...request, status: BorrowStatus.CANCELLED, updatedAt: now }
      : request;

    if (cancels) cancelled += 1;
    if (borrowerGone && TERMINAL_BORROW_STATUSES.has(settled.status)) {
      evicted.push(settled);
    } else {
      kept.push(settled);
    }
  }

  return { kept, evicted, cancelled };
}
