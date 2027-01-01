/** Family shelf multi-select: what each batch action would do to the ticked books. Pure. */

import {
  BOOK_AUTHOR_MAX_LENGTH,
  BOOK_TITLE_MAX_LENGTH,
  exceedsBookFieldCap,
} from "../api/bookFieldLimits";
import {
  BORROW_BATCH_MAX_ITEMS,
  BORROW_BOOK_ID_MAX_LENGTH,
  BORROW_MAX_PENDING_PER_BORROWER,
} from "../borrow/limits";
import { borrowTarget, copiesToToggle, type BookOwner } from "./mergeCopies";
import { FAMILY_PREF_BATCH_TOTAL_MAX } from "./prefLimits";

/** Why a ticked book is left out of a batch borrow. */
export type BatchSkipReason = "own" | "pending" | "unavailable";

/** The part of a merged book the batch actions read. */
export interface BatchBook {
  bookId: string;
  owners: BookOwner[];
}

export interface BatchBorrowPlan<T extends BatchBook> {
  /** Books to request, each with the owner to ask. */
  toSend: { book: T; owner: BookOwner }[];
  skipped: { book: T; reason: BatchSkipReason }[];
  /** How many more requests the viewer may have waiting. */
  remaining: number;
  /** `toSend` is more than one batch, or more than `remaining`, allows. */
  overLimit: boolean;
}

/** Whether one owner's copy is marked (hidden or favorited) by the viewer. */
type IsMarked = (ownerId: string, bookId: string) => boolean;

/** A value the server refuses the whole batch over: no title, or one stored before the caps existed. */
function isRefusedByServer(bookId: string, owner: BookOwner): boolean {
  return (
    owner.title === "" ||
    exceedsBookFieldCap(bookId, BORROW_BOOK_ID_MAX_LENGTH) ||
    exceedsBookFieldCap(owner.title, BOOK_TITLE_MAX_LENGTH) ||
    exceedsBookFieldCap(owner.author, BOOK_AUTHOR_MAX_LENGTH)
  );
}

/**
 * Split the ticked books into those a batch borrow would send and those it
 * skips, with the first reason that applies: the viewer owns every copy, a
 * request is already waiting, or it cannot be borrowed (nobody can lend it, or
 * the server would refuse the owner's copy).
 */
export function planBatchBorrow<T extends BatchBook>(args: {
  books: readonly T[];
  viewerId: string;
  viewerCanLend: boolean;
  memberCanLend: ReadonlyMap<string, boolean>;
  pendingBookIds: ReadonlySet<string>;
}): BatchBorrowPlan<T> {
  const { books, viewerId, viewerCanLend, memberCanLend, pendingBookIds } =
    args;
  const toSend: BatchBorrowPlan<T>["toSend"] = [];
  const skipped: BatchBorrowPlan<T>["skipped"] = [];
  for (const book of books) {
    const { bookId, owners } = book;
    if (owners.every(({ ownerId }) => ownerId === viewerId)) {
      skipped.push({ book, reason: "own" });
      continue;
    }
    if (pendingBookIds.has(bookId)) {
      skipped.push({ book, reason: "pending" });
      continue;
    }
    const owner = borrowTarget(owners, viewerId, viewerCanLend, memberCanLend);
    if (owner === undefined || isRefusedByServer(bookId, owner)) {
      skipped.push({ book, reason: "unavailable" });
      continue;
    }
    toSend.push({ book, owner });
  }
  const remaining = Math.max(
    0,
    BORROW_MAX_PENDING_PER_BORROWER - pendingBookIds.size,
  );
  const overLimit = toSend.length > Math.min(remaining, BORROW_BATCH_MAX_ITEMS);
  return { toSend, skipped, remaining, overLimit };
}

/** As the card shows it: hidden once every copy is hidden. */
function isBookHidden(book: BatchBook, isHidden: IsMarked): boolean {
  return book.owners.every(({ ownerId }) => isHidden(ownerId, book.bookId));
}

/** As the card shows it: a favorite once any copy is one. */
function isBookFavorite(book: BatchBook, isFavorite: IsMarked): boolean {
  return book.owners.some(({ ownerId }) => isFavorite(ownerId, book.bookId));
}

/** Which of the four hide / favorite actions would change at least one ticked book. */
export function batchMarkState(
  books: readonly BatchBook[],
  isHidden: IsMarked,
  isFavorite: IsMarked,
): {
  canHide: boolean;
  canUnhide: boolean;
  canFavorite: boolean;
  canUnfavorite: boolean;
} {
  const hiddenCount = books.filter((b) => isBookHidden(b, isHidden)).length;
  const favoriteCount = books.filter((b) =>
    isBookFavorite(b, isFavorite),
  ).length;
  return {
    canHide: hiddenCount < books.length,
    canUnhide: hiddenCount > 0,
    canFavorite: favoriteCount < books.length,
    canUnfavorite: favoriteCount > 0,
  };
}

/**
 * The copies to toggle so that every ticked book ends up in the state `marked`.
 * A book whose card already shows that state is left alone, copies included.
 */
export function batchPrefTargets(
  books: readonly BatchBook[],
  isMarked: IsMarked,
  kind: "hidden" | "favorites",
  marked: boolean,
): { ownerId: string; bookId: string }[] {
  const isCardMarked = kind === "hidden" ? isBookHidden : isBookFavorite;
  return books
    .filter((book) => isCardMarked(book, isMarked) !== marked)
    .flatMap(({ bookId, owners }) =>
      copiesToToggle(
        owners,
        (ownerId) => isMarked(ownerId, bookId),
        marked,
      ).map((ownerId) => ({ ownerId, bookId })),
    );
}

/** Whether `additions` more entries would make hidden + favorites too many for one save. */
export function exceedsPrefCap(
  hiddenSize: number,
  favoritesSize: number,
  additions: number,
): boolean {
  return hiddenSize + favoritesSize + additions > FAMILY_PREF_BATCH_TOTAL_MAX;
}
