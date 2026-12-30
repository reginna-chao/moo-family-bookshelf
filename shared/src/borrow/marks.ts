/** Which family-shelf books carry a borrow mark for the viewer, and the copy of that mark. */

import type { FamilyShelfMemberBooks } from "../familyShelf/prefRefs";
import { BorrowStatus, type BorrowRequest } from "./types";

/** `borrowing`: lent to the viewer right now. `borrowed`: the viewer has borrowed it before. */
export type BorrowMark = "borrowing" | "borrowed";

export const BORROW_MARK_LABEL: Record<BorrowMark, string> = {
  borrowing: "借閱中",
  borrowed: "借閱過",
};

/** Label of the member-menu option that lists every marked book, `borrowing` ones included. */
export const BORROWED_FILTER_LABEL = "借閱過";

/**
 * Add the book ids of the viewer's own LENT / RETURNED requests to `seen`. Ids
 * are never removed, other statuses and other borrowers add nothing, and the
 * SAME `seen` comes back when there is nothing new, so a caller holding it in
 * React state can tell that no update is needed.
 */
export function collectSeenLoanIds(
  seen: ReadonlySet<string>,
  requests: readonly BorrowRequest[],
  userId: string,
): ReadonlySet<string> {
  const newIds = requests
    .filter(
      (request) =>
        request.borrowerId === userId &&
        (request.status === BorrowStatus.LENT ||
          request.status === BorrowStatus.RETURNED) &&
        !seen.has(request.bookId),
    )
    .map((request) => request.bookId);
  return newIds.length === 0 ? seen : new Set([...seen, ...newIds]);
}

/**
 * Build the viewer's borrow marks, keyed by `bookId` — whoever lent the book,
 * so every family copy of it is marked. The viewer's own LENT requests are
 * `borrowing` and win over `borrowed`, which covers their RETURNED requests and
 * `rememberedIds`: the ids the server remembers plus any the caller has seen
 * (`collectSeenLoanIds`). Other statuses and other borrowers mark nothing.
 */
export function buildBorrowMarks(
  requests: readonly BorrowRequest[],
  rememberedIds: readonly string[],
  userId: string,
): ReadonlyMap<string, BorrowMark> {
  const marks = new Map<string, BorrowMark>();
  for (const bookId of rememberedIds) marks.set(bookId, "borrowed");
  for (const request of requests) {
    if (request.borrowerId !== userId) continue;
    if (request.status === BorrowStatus.LENT) {
      marks.set(request.bookId, "borrowing");
    } else if (
      request.status === BorrowStatus.RETURNED &&
      !marks.has(request.bookId)
    ) {
      marks.set(request.bookId, "borrowed");
    }
  }
  return marks;
}

/** The mark of one family-shelf copy; the viewer's own copy never has one. */
export function markForBook(
  marks: ReadonlyMap<string, BorrowMark>,
  ownerId: string,
  bookId: string,
  userId: string,
): BorrowMark | undefined {
  return ownerId === userId ? undefined : marks.get(bookId);
}

/** Count the CURRENT shared books that carry a mark, each once however many members share it; the
 *  viewer's own copies are excluded. */
export function countBorrowMarked(
  members: readonly FamilyShelfMemberBooks[],
  marks: ReadonlyMap<string, BorrowMark>,
  userId: string,
): number {
  const bookIds = new Set<string>();
  for (const member of members) {
    for (const book of member.books) {
      if (markForBook(marks, member.userId, book.bookId, userId)) {
        bookIds.add(book.bookId);
      }
    }
  }
  return bookIds.size;
}
