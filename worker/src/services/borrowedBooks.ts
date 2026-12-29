/** The account's lasting list of borrowed books (`borrowedbooks:{userId}`), fed from borrow records before the 50-item
 *  history cap or a departure drops them. Failure cases: docs/architecture.md → 借閱請求的狀態與結算. */
import { isRealBookId } from "moo-family-bookshelf-shared/api/bookId";
import { putBorrowedBooks, readBorrowedBooks } from "../kv/borrowedBooks";
import { getMemberFamilyId } from "../kv/families";
import {
  BorrowStatus,
  MAX_BORROWED_BOOK_IDS,
  type BorrowRequest,
} from "../kv/schema";
import { summarizeErrorForLog } from "../utils/errorLog";

/** True when the book was really lent: LENT or RETURNED, never a pending, rejected or cancelled request. */
export function isLoan(record: BorrowRequest): boolean {
  return (
    record.status === BorrowStatus.LENT ||
    record.status === BorrowStatus.RETURNED
  );
}

/**
 * Merge newly borrowed ids into the stored list. PURE. Known ids keep their
 * place, new ones are appended in order without duplicates, and past
 * `MAX_BORROWED_BOOK_IDS` the front (first remembered) is dropped. `null` means
 * nothing new, so the caller writes nothing.
 */
export function mergeBorrowedBookIds(
  existing: string[],
  incoming: string[],
): string[] | null {
  const known = new Set(existing);
  if (incoming.every((id) => known.has(id))) return null;
  return [...new Set([...existing, ...incoming])].slice(-MAX_BORROWED_BOOK_IDS);
}

/** Loans with a real book id, per borrower, oldest first by `createdAt`. */
function groupLoansByBorrower(
  records: readonly BorrowRequest[],
  exclude: string | undefined,
): Map<string, string[]> {
  const loans = records
    .filter(
      (r) => isLoan(r) && isRealBookId(r.bookId) && r.borrowerId !== exclude,
    )
    .sort((a, b) => {
      if (a.createdAt === b.createdAt) return 0;
      return a.createdAt < b.createdAt ? -1 : 1;
    });

  const groups = new Map<string, string[]>();
  for (const { borrowerId, bookId } of loans) {
    const group = groups.get(borrowerId);
    if (group === undefined) {
      groups.set(borrowerId, [bookId]);
    } else {
      group.push(bookId);
    }
  }
  return groups;
}

/** One borrower's share of `rememberLoans`. The pointer read MUST stay the first KV operation: it is issued before the
 *  caller goes on to revoke a leaver's pointer. */
async function rememberForBorrower(
  kv: KVNamespace,
  familyId: string,
  borrowerId: string,
  bookIds: string[],
): Promise<void> {
  if ((await getMemberFamilyId(kv, borrowerId)) !== familyId) return;
  const merged = mergeBorrowedBookIds(
    await readBorrowedBooks(kv, borrowerId),
    bookIds,
  );
  if (merged !== null) await putBorrowedBooks(kv, borrowerId, merged);
}

/** Log a failed write: the event name and a safe summary only, never an id (#357). */
function logWriteFailure(err: unknown): void {
  console.error("BORROWED_BOOKS_WRITE_FAILED", {
    err: summarizeErrorForLog(err),
  });
}

/**
 * Add the loans among `records` to each borrower's `borrowedbooks:{userId}`.
 * Meant for `runInBackground`: it never rejects, and one borrower's failure is
 * logged without stopping the others.
 *
 * Only a borrower whose `member:{userId}` pointer names `familyId` is written:
 * `family:{id}` has no CAS and can re-list a deleted account, whose pointer is
 * gone. All pointer reads are issued synchronously by this call (parallel
 * groups, pointer first), so a caller that revokes a leaver's pointer later
 * still gets them remembered. A stale or missing pointer fails safe: nothing is
 * written.
 *
 * Side effects per borrower: at most 2 KV reads and 1 write; none at all when no
 * record qualifies. `options.exclude` skips one borrower (an account being
 * deleted).
 */
export async function rememberLoans(
  kv: KVNamespace,
  familyId: string,
  records: readonly BorrowRequest[],
  options: { exclude?: string } = {},
): Promise<void> {
  try {
    const groups = groupLoansByBorrower(records, options.exclude);
    await Promise.all(
      [...groups].map(([borrowerId, bookIds]) =>
        rememberForBorrower(kv, familyId, borrowerId, bookIds).catch(
          logWriteFailure,
        ),
      ),
    );
  } catch (err) {
    logWriteFailure(err);
  }
}
