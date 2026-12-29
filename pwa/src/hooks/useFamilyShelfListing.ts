import { useCallback, useEffect, useMemo, useState } from "react";
import type { BookSeries } from "moo-family-bookshelf-shared/api/bookSeries";
import {
  groupBooksBySeries,
  type BookSeriesGroup,
  type ShelfGrouping,
} from "moo-family-bookshelf-shared/familyShelf/series";
import {
  sortBooks,
  type BookSortMode,
} from "moo-family-bookshelf-shared/familyShelf/sortBooks";
import { useLoadMore } from "@/hooks/useLoadMore";
import { useSearch } from "@/hooks/useSearch";
// Twin: extension/src/dialog/useFamilyShelfListing.ts — keep identical; parity-tested (.claude/rules/frontend.md → Extension ↔ PWA twins).

interface ListedBook extends Partial<BookSeries> {
  bookId: string;
  title: string;
  author: string;
  searchAlias?: string;
}

export interface UseFamilyShelfListingParams<T> {
  /** The books left by the member and category filters. */
  books: T[];
  /** Whether a category filter is active. */
  narrowed: boolean;
  sort: BookSortMode;
  pageSize?: number;
}

export interface FamilyShelfListing<T> {
  grouping: ShelfGrouping;
  setGrouping: (next: ShelfGrouping) => void;
  searchTerm: string;
  setSearchTerm: (term: string) => void;
  isFiltering: boolean;
  visibleBooks: T[];
  /** Books matching the search, loaded or not. */
  bookCount: number;
  hasMoreBooks: boolean;
  loadMoreBooks: () => void;
  visibleSeries: BookSeriesGroup<T>[];
  /** Series matching the search, loaded or not. */
  seriesCount: number;
  /** Series before the search. */
  totalSeriesCount: number;
  hasMoreSeries: boolean;
  loadMoreSeries: () => void;
  /** The series whose volumes are on screen; null = none. */
  openSeries: BookSeriesGroup<T> | null;
  onOpenSeries: (seriesId: string) => void;
  onCloseSeries: () => void;
  /** The series just closed: its card takes focus, then calls `clearReturnSeries`. */
  returnSeriesId: string | null;
  clearReturnSeries: () => void;
  /** Clear the search, both page positions and the open series; `grouping` stays. */
  reset: () => void;
}

/**
 * Search, sort, paging and series grouping of the family shelf, for both the
 * book list and the series list. A series that no longer matches (its last
 * volume was hidden or unshared) closes itself and never re-opens on its own.
 */
export function useFamilyShelfListing<T extends ListedBook>({
  books,
  narrowed,
  sort,
  pageSize,
}: UseFamilyShelfListingParams<T>): FamilyShelfListing<T> {
  const [grouping, setGroupingState] = useState<ShelfGrouping>("books");
  const [openSeriesId, setOpenSeriesId] = useState<string | null>(null);
  const [returnSeriesId, setReturnSeriesId] = useState<string | null>(null);
  const { searchTerm, setSearchTerm, resetSearch, filteredItems, isFiltering } =
    useSearch(books);
  const narrowingActive = searchTerm !== "" || narrowed;

  const sortedBooks = useMemo(
    () => sortBooks(filteredItems, sort),
    [filteredItems, sort],
  );
  const { reset: resetBooks, ...bookPage } = useLoadMore({
    items: sortedBooks,
    narrowingActive,
    pageSize,
  });

  const matchingSeries = useMemo(
    () => groupBooksBySeries(filteredItems),
    [filteredItems],
  );
  const sortedSeries = useMemo(
    () => sortBooks(matchingSeries, sort),
    [matchingSeries, sort],
  );
  const { reset: resetSeries, ...seriesPage } = useLoadMore({
    items: sortedSeries,
    narrowingActive,
    pageSize,
  });
  const totalSeriesCount = useMemo(
    () => groupBooksBySeries(books).length,
    [books],
  );
  const openSeries = useMemo(
    () => sortedSeries.find((s) => s.seriesId === openSeriesId) ?? null,
    [sortedSeries, openSeriesId],
  );

  useEffect(() => {
    if (openSeriesId === null || openSeries !== null) return;
    setReturnSeriesId(openSeriesId);
    setOpenSeriesId(null);
  }, [openSeriesId, openSeries]);

  const setGrouping = useCallback((next: ShelfGrouping) => {
    setGroupingState(next);
    setOpenSeriesId(null);
    setReturnSeriesId(null);
  }, []);
  const onOpenSeries = useCallback((seriesId: string) => {
    setOpenSeriesId(seriesId);
    setReturnSeriesId(null);
  }, []);
  const onCloseSeries = useCallback(() => {
    setReturnSeriesId(openSeriesId);
    setOpenSeriesId(null);
  }, [openSeriesId]);
  const clearReturnSeries = useCallback(() => setReturnSeriesId(null), []);
  const reset = useCallback(() => {
    resetSearch();
    resetBooks();
    resetSeries();
    setOpenSeriesId(null);
    setReturnSeriesId(null);
  }, [resetSearch, resetBooks, resetSeries]);

  return {
    grouping,
    setGrouping,
    searchTerm,
    setSearchTerm,
    isFiltering,
    visibleBooks: bookPage.visibleItems,
    bookCount: filteredItems.length,
    hasMoreBooks: bookPage.hasMore,
    loadMoreBooks: bookPage.loadMore,
    visibleSeries: seriesPage.visibleItems,
    seriesCount: sortedSeries.length,
    totalSeriesCount,
    hasMoreSeries: seriesPage.hasMore,
    loadMoreSeries: seriesPage.loadMore,
    openSeries,
    onOpenSeries,
    onCloseSeries,
    returnSeriesId,
    clearReturnSeries,
    reset,
  };
}
