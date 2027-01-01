import type { ReactNode } from "react";
import { BatchBorrowDialog } from "@/components/BatchBorrowDialog";
import { BatchNotice } from "@/components/BatchNotice";
import {
  FamilyBookList,
  type FamilyBookListProps,
} from "@/components/FamilyBookList";
import { FamilySeriesList } from "@/components/FamilySeriesList";
import { SeriesDetailHeader } from "@/components/SeriesDetailHeader";
import { ShelfActionBar } from "@/components/ShelfActionBar";
import { ShelfSelectAllRow } from "@/components/ShelfSelectAllRow";
import type { FamilyShelfViewMode } from "@/components/ViewModeToggle";
import { ShelfSelectContext } from "@/hooks/ShelfSelectContext";
import type { MemberBooks } from "@/hooks/useFamilyData";
import { useFamilyShelfBatch } from "@/hooks/useFamilyShelfBatch";
import type { BookWithMember } from "@/hooks/useFamilyShelfBooks";
import type { FamilyShelfListing } from "@/hooks/useFamilyShelfListing";

export interface FamilyShelfContentProps {
  listing: FamilyShelfListing<BookWithMember>;
  members: MemberBooks[];
  viewMode: FamilyShelfViewMode;
  onViewModeChange: (mode: FamilyShelfViewMode) => void;
  /** Filter controls; replaced by the series header while a series is open. */
  toolbar: ReactNode;
  /** Failure banners, shown in every view. */
  notices: ReactNode;
  bookListProps: Omit<
    FamilyBookListProps,
    | "books"
    | "isFiltering"
    | "viewMode"
    | "hasMore"
    | "totalFilteredCount"
    | "onLoadMore"
    | "selection"
  >;
}

type ShelfBodyProps = Pick<
  FamilyShelfContentProps,
  "listing" | "members" | "viewMode" | "bookListProps"
> &
  Pick<FamilyBookListProps, "selection">;

const NO_BOOKS: BookWithMember[] = [];

/** The books that can be ticked; none among the series cards. */
function booksOnScreen({
  openSeries,
  grouping,
  visibleBooks,
}: FamilyShelfListing<BookWithMember>): BookWithMember[] {
  if (openSeries) return openSeries.books;
  return grouping === "series" ? NO_BOOKS : visibleBooks;
}

/** The list under the header: an open series' volumes, the series cards, or the books. */
function ShelfBody({
  listing,
  members,
  viewMode,
  bookListProps,
  selection,
}: ShelfBodyProps) {
  const { openSeries } = listing;
  if (!openSeries && listing.grouping === "series") {
    return <FamilySeriesList listing={listing} members={members} />;
  }
  return (
    <FamilyBookList
      {...bookListProps}
      books={booksOnScreen(listing)}
      viewMode={viewMode}
      isFiltering={!openSeries && listing.isFiltering}
      hasMore={!openSeries && listing.hasMoreBooks}
      totalFilteredCount={listing.bookCount}
      onLoadMore={listing.loadMoreBooks}
      selection={selection}
    />
  );
}

/** The family shelf below its data loading: header, failure banners and the current view's list. */
export function FamilyShelfContent({
  toolbar,
  notices,
  onViewModeChange,
  ...body
}: FamilyShelfContentProps) {
  const { listing, viewMode, bookListProps } = body;
  const { openSeries } = listing;
  const batch = useFamilyShelfBatch({
    ...bookListProps,
    books: booksOnScreen(listing),
    canSelect: openSeries !== null || listing.grouping === "books",
    viewerCanLend: bookListProps.viewerCanLend && bookListProps.canBorrow,
  });
  const { selection, dialog } = batch;
  const { selecting } = batch.select;
  const found =
    listing.grouping === "series"
      ? `${listing.seriesCount} 個系列`
      : `${listing.visibleBooks.length} 本`;
  return (
    <ShelfSelectContext.Provider value={batch.select}>
      {openSeries ? (
        <SeriesDetailHeader
          title={openSeries.title}
          count={openSeries.books.length}
          onBack={listing.onCloseSeries}
          viewMode={viewMode}
          onViewModeChange={onViewModeChange}
        />
      ) : (
        toolbar
      )}
      {/* One position in every view: a remounted alert would be read out again. */}
      {notices}
      <BatchNotice notice={batch.notice} />
      {!openSeries && listing.isFiltering && (
        <p className="text-gray-400 text-xs mb-2">找到 {found}</p>
      )}
      {selecting && (
        <ShelfSelectAllRow
          allSelected={selection.allSelected}
          someSelected={selection.someSelected}
          onToggleAll={selection.toggleAll}
        />
      )}
      <ShelfBody
        {...body}
        selection={
          selecting
            ? { isSelected: selection.isSelected, onToggle: selection.toggle }
            : undefined
        }
      />
      {selecting && (
        <>
          {/* Room to scroll the last books out from under the fixed bar, and the notice above it. */}
          <div
            aria-hidden="true"
            className={
              batch.notice === null
                ? "h-[calc(var(--floating-bar-height)_+_8px)]"
                : "h-[calc(var(--floating-bar-height)_+_64px)]"
            }
          />
          <ShelfActionBar
            selectedCount={selection.selectedBooks.length}
            plan={batch.plan}
            marks={batch.marks}
            onBorrow={batch.openDialog}
            onFavorite={batch.onFavorite}
            onUnfavorite={batch.onUnfavorite}
            onHide={batch.onHide}
            onUnhide={batch.onUnhide}
          />
        </>
      )}
      {dialog !== null && (
        <BatchBorrowDialog
          toSend={dialog.toSend}
          skipped={dialog.skipped}
          sending={batch.sending}
          error={batch.dialogError}
          onConfirm={() => void batch.confirmBorrow()}
          onClose={batch.closeDialog}
        />
      )}
    </ShelfSelectContext.Provider>
  );
}
