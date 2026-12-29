import { useMemo } from "react";
import { BoolFlag } from "@/api/client";
import type { BookEntry } from "@/api/client";
import { MemberBooks } from "@/hooks/useFamilyData";
import {
  countHidden,
  countFavorites,
} from "moo-family-bookshelf-shared/familyShelf/prefRefs";
import {
  countBorrowMarked,
  markForBook,
  type BorrowMark,
} from "moo-family-bookshelf-shared/borrow/marks";

export interface BookWithMember extends BookEntry {
  memberName: string;
  ownerId: string;
  isUpdated: BoolFlag;
  /** The viewer's borrow mark on this copy; absent = never borrowed. */
  borrowMark?: BorrowMark;
  /** The series name, so a search finds volumes whose title lacks it. */
  searchAlias?: string;
}

/** Sentinel filter value for the cross-everyone hidden-books view. */
export const HIDDEN_FILTER_VALUE = "__hidden__";

/** Sentinel filter value for the cross-everyone favorites view. */
export const FAVORITE_FILTER_VALUE = "__favorite__";

/** Sentinel filter value for the cross-everyone view of books the viewer borrowed. */
export const BORROWED_FILTER_VALUE = "__borrowed__";

export type MemberFilterValue = "all" | "all-except-self" | string;

function toBookWithMember(
  member: MemberBooks,
  updatedBookIds: Set<string>,
  borrowMarks: ReadonlyMap<string, BorrowMark>,
  userId: string,
): BookWithMember[] {
  const name = member.displayName || member.userId.slice(0, 8);
  return member.books.map((b) => ({
    ...b,
    memberName: name,
    ownerId: member.userId,
    isUpdated: updatedBookIds.has(b.bookId) ? BoolFlag.TRUE : BoolFlag.FALSE,
    borrowMark: markForBook(borrowMarks, member.userId, b.bookId, userId),
    ...(b.seriesTitle !== undefined && { searchAlias: b.seriesTitle }),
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
  /** Books after member-filter and hidden/favorite/borrowed-view filter (pre category/search). */
  memberFilteredBooks: BookWithMember[];
  /** Total shared cards across all members (filter-independent). */
  totalBooks: number;
  /** Count of currently-hidden shared cards (orphan refs excluded). */
  hiddenCount: number;
  /** Count of currently-favorited shared cards (orphan refs excluded). */
  favoriteCount: number;
  /** Count of shared cards carrying a borrow mark (hidden ones included). */
  borrowedCount: number;
}

/** Apply the active view's pre-category/search filter to the flattened books. */
function applyViewFilter(
  books: BookWithMember[],
  filterMember: MemberFilterValue,
  isHidden: (ownerId: string, bookId: string) => boolean,
  isFavorite: (ownerId: string, bookId: string) => boolean,
): BookWithMember[] {
  // Favorite / borrowed views span all members and are INDEPENDENT of hidden status.
  if (filterMember === FAVORITE_FILTER_VALUE) {
    return books.filter((b) => isFavorite(b.ownerId, b.bookId));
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
 * The view filter is applied FIRST, before category/search/sort/load-more
 * downstream. Counts are member/search-filter-independent.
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
      toBookWithMember(m, updatedBookIds, borrowMarks, userId),
    );
    // View filter is applied FIRST, before category/search/sort/load-more.
    return applyViewFilter(all, filterMember, isHidden, isFavorite);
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
