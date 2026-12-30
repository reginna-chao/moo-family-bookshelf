import { useMemo } from "react";
import { BoolFlag } from "@/api/client";
import type { BookEntry } from "@/api/client";
import { MemberBooks } from "@/hooks/useFamilyData";
import {
  mergeBookCopies,
  type MergedBook,
} from "moo-family-bookshelf-shared/familyShelf/mergeCopies";
import {
  countHidden,
  countFavorites,
} from "moo-family-bookshelf-shared/familyShelf/prefRefs";
import {
  countBorrowMarked,
  markForBook,
  type BorrowMark,
} from "moo-family-bookshelf-shared/borrow/marks";

/** One member's copy of a shared book, before the copies are merged. */
interface FamilyBookCopy extends BookEntry {
  memberName: string;
  ownerId: string;
  isUpdated: BoolFlag;
  /** The viewer's borrow mark on this copy; absent = never borrowed. */
  borrowMark?: BorrowMark;
  /** The series name, so a search finds volumes whose title lacks it. */
  searchAlias?: string;
}

/** One card of the family shelf: a book and every listed member who shares it. */
export type BookWithMember = MergedBook<FamilyBookCopy>;

/** Sentinel filter value for the cross-everyone hidden-books view. */
export const HIDDEN_FILTER_VALUE = "__hidden__";

/** Sentinel filter value for the cross-everyone favorites view. */
export const FAVORITE_FILTER_VALUE = "__favorite__";

/** Sentinel filter value for the cross-everyone view of books the viewer borrowed. */
export const BORROWED_FILTER_VALUE = "__borrowed__";

export type MemberFilterValue = "all" | "all-except-self" | string;

function toBookCopies(
  member: MemberBooks,
  updatedBookIds: Set<string>,
  borrowMarks: ReadonlyMap<string, BorrowMark>,
  userId: string,
): FamilyBookCopy[] {
  const name = member.displayName || member.userId.slice(0, 8);
  return member.books.map((b) => ({
    ...b,
    memberName: name,
    ownerId: member.userId,
    isUpdated: updatedBookIds.has(b.bookId) ? BoolFlag.TRUE : BoolFlag.FALSE,
    borrowMark: markForBook(borrowMarks, member.userId, b.bookId, userId),
    // Always set, so a `searchAlias` the server sent never survives the spread.
    searchAlias: b.seriesTitle,
  }));
}

function selectMembers(
  members: MemberBooks[],
  filterMember: MemberFilterValue,
  userId: string,
): MemberBooks[] {
  // Hidden / favorite / borrowed views span all members, ignoring member scoping.
  if (
    filterMember === "all" ||
    filterMember === HIDDEN_FILTER_VALUE ||
    filterMember === FAVORITE_FILTER_VALUE ||
    filterMember === BORROWED_FILTER_VALUE
  ) {
    return members;
  }
  if (filterMember === "all-except-self") {
    return members.filter((m) => m.userId !== userId);
  }
  return members.filter((m) => m.userId === filterMember);
}

export interface UseFamilyShelfBooksParams {
  members: MemberBooks[];
  filterMember: MemberFilterValue;
  userId: string;
  updatedBookIds: Set<string>;
  hiddenRefs: Set<string>;
  isHidden: (ownerId: string, bookId: string) => boolean;
  favoriteRefs: Set<string>;
  isFavorite: (ownerId: string, bookId: string) => boolean;
  /** The viewer's borrow marks by bookId (from the family data context). */
  borrowMarks: ReadonlyMap<string, BorrowMark>;
}

export interface UseFamilyShelfBooksResult {
  /** Books after member-filter and hidden/favorite/borrowed-view filter (pre category/search),
   *  the copies of one book merged into one entry. */
  memberFilteredBooks: BookWithMember[];
  /** Shared copies across all members, NOT merged (filter-independent): only for "is there any". */
  totalBooks: number;
  /** Count of shared books with a hidden copy (orphan refs excluded). */
  hiddenCount: number;
  /** Count of shared books with a favorited copy (orphan refs excluded). */
  favoriteCount: number;
  /** Count of shared books carrying a borrow mark (hidden ones included). */
  borrowedCount: number;
}

/** Apply the active view's pre-category/search filter to the members' copies, before merging. */
function applyViewFilter(
  books: FamilyBookCopy[],
  filterMember: MemberFilterValue,
  isHidden: (ownerId: string, bookId: string) => boolean,
  isFavorite: (ownerId: string, bookId: string) => boolean,
): FamilyBookCopy[] {
  // Favorite / borrowed views span all members and are INDEPENDENT of hidden status.
  if (filterMember === FAVORITE_FILTER_VALUE) {
    // One favorited copy brings in every copy: the card lists all its owners.
    const favoriteIds = new Set(
      books.filter((b) => isFavorite(b.ownerId, b.bookId)).map((b) => b.bookId),
    );
    return books.filter((b) => favoriteIds.has(b.bookId));
  }
  if (filterMember === BORROWED_FILTER_VALUE) {
    return books.filter((b) => b.borrowMark !== undefined);
  }
  const showHidden = filterMember === HIDDEN_FILTER_VALUE;
  return books.filter((b) => {
    const hidden = isHidden(b.ownerId, b.bookId);
    return showHidden ? hidden : !hidden;
  });
}

/**
 * Family-shelf hidden / favorite / borrowed counts + the
 * member/hidden/favorite/borrowed filter pipeline stage.
 *
 * The view filter is applied FIRST, then the copies left are merged into one
 * book per `bookId`, before category/search/sort/load-more downstream. Counts
 * are member/search-filter-independent.
 */
export function useFamilyShelfBooks({
  members,
  filterMember,
  userId,
  updatedBookIds,
  hiddenRefs,
  isHidden,
  favoriteRefs,
  isFavorite,
  borrowMarks,
}: UseFamilyShelfBooksParams): UseFamilyShelfBooksResult {
  const totalBooks = useMemo(
    () => members.reduce((sum, m) => sum + m.books.length, 0),
    [members],
  );

  const hiddenCount = useMemo(
    () => countHidden(members, hiddenRefs),
    [members, hiddenRefs],
  );
  const favoriteCount = useMemo(
    () => countFavorites(members, favoriteRefs),
    [members, favoriteRefs],
  );
  const borrowedCount = useMemo(
    () => countBorrowMarked(members, borrowMarks, userId),
    [members, borrowMarks, userId],
  );

  const memberFilteredBooks = useMemo(() => {
    const selected = selectMembers(members, filterMember, userId);
    const all = selected.flatMap((m) =>
      toBookCopies(m, updatedBookIds, borrowMarks, userId),
    );
    // View filter is applied FIRST, before merging and category/search/sort/load-more.
    return mergeBookCopies(
      applyViewFilter(all, filterMember, isHidden, isFavorite),
    );
  }, [
    members,
    filterMember,
    userId,
    updatedBookIds,
    borrowMarks,
    isHidden,
    isFavorite,
  ]);

  return {
    memberFilteredBooks,
    totalBooks,
    hiddenCount,
    favoriteCount,
    borrowedCount,
  };
}
