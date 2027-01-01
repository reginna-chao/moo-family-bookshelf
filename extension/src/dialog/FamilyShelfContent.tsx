import type { ReactNode } from "react";
import { BatchBorrowDialog } from "./BatchBorrowDialog";
import { BatchNotice } from "./BatchNotice";
import type { MemberBooks } from "./FamilyDataContext";
import { FamilySeriesList } from "./FamilySeriesList";
import {
  FamilyShelfBookList,
  type FamilyShelfBookListProps,
} from "./FamilyShelfBookList";
import { SeriesDetailHeader } from "./SeriesDetailHeader";
import { ShelfActionBar } from "./ShelfActionBar";
import { ShelfSelectAllRow } from "./ShelfSelectAllRow";
import { ShelfSelectContext } from "./ShelfSelectContext";
import { useFamilyShelfBatch } from "./useFamilyShelfBatch";
import type { FamilyShelfBook } from "./useFamilyShelfBooks";
import type { FamilyShelfListing } from "./useFamilyShelfListing";
import type { FamilyShelfViewMode } from "./useFamilyShelfViewMode";

export interface FamilyShelfContentProps {
  listing: FamilyShelfListing<FamilyShelfBook>;
  members: MemberBooks[];
  viewMode: FamilyShelfViewMode;
  onViewModeChange: (mode: FamilyShelfViewMode) => void;
  /** Filter controls; replaced by the series header while a series is open. */
  toolbar: ReactNode;
  /** Failure banners, shown in every view. */
  notices: ReactNode;
  bookListProps: Omit<
    FamilyShelfBookListProps,
    "books" | "isFiltering" | "viewMode" | "selection"
  >;
}

/** Series cards cannot be ticked. */
const NO_BOOKS: FamilyShelfBook[] = [];

/** The books on screen, i.e. the ones 「全選」 covers. */
function booksOnScreen(
  listing: FamilyShelfListing<FamilyShelfBook>,
): FamilyShelfBook[] {
  if (listing.openSeries) return listing.openSeries.books;
  return listing.grouping === "series" ? NO_BOOKS : listing.visibleBooks;
}

type ShelfBodyProps = Pick<
  FamilyShelfContentProps,
  "listing" | "members" | "viewMode"
> & {
  bookListProps: Omit<
    FamilyShelfBookListProps,
    "books" | "isFiltering" | "viewMode"
  >;
};

/** The list under the header: an open series' volumes, the series cards, or the books. */
function ShelfBody({
  listing,
  members,
  viewMode,
  bookListProps,
}: ShelfBodyProps) {
  if (listing.openSeries) {
    return (
      <FamilyShelfBookList
        {...bookListProps}
        books={listing.openSeries.books}
        isFiltering={false}
        viewMode={viewMode}
      />
    );
  }
  if (listing.grouping === "series") {
    return <FamilySeriesList listing={listing} members={members} />;
  }
  return (
    <>
      <FamilyShelfBookList
        {...bookListProps}
        books={listing.visibleBooks}
        isFiltering={listing.isFiltering}
        viewMode={viewMode}
      />
      {listing.hasMoreBooks && (
        <button
          onClick={listing.loadMoreBooks}
          className="moo-button moo-button--outline moo-load-more"
        >
          載入更多（已顯示 {listing.visibleBooks.length} / 共{" "}
          {listing.bookCount} 本）
        </button>
      )}
    </>
  );
}

/** The family shelf below its data loading: header, failure banners and the current view's list. */
export function FamilyShelfContent({
  toolbar,
  notices,
  onViewModeChange,
  bookListProps,
  ...body
}: FamilyShelfContentProps) {
  const { openSeries, onCloseSeries, grouping } = body.listing;
  const batch = useFamilyShelfBatch({
    ...bookListProps,
    books: booksOnScreen(body.listing),
    canSelect: openSeries !== null || grouping === "books",
  });
  const { selection, notice, dialog } = batch;
  const { selecting } = batch.select;
  const listSelection = selecting
    ? { isSelected: selection.isSelected, onToggle: selection.toggle }
    : undefined;

  return (
    <ShelfSelectContext.Provider value={batch.select}>
      {openSeries ? (
        <SeriesDetailHeader
          title={openSeries.title}
          count={openSeries.books.length}
          onBack={onCloseSeries}
          viewMode={body.viewMode}
          onViewModeChange={onViewModeChange}
        />
      ) : (
        toolbar
      )}
      {/* One position in every view: a remounted alert would be read out again. */}
      {notices}
      {notice && (
        <BatchNotice key={notice.key} tone={notice.tone} text={notice.text} />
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
        bookListProps={{ ...bookListProps, selection: listSelection }}
      />
      {selecting && <ShelfActionBar batch={batch} />}
      {dialog && (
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
