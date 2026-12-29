import type { ReactNode } from "react";
import type { MemberBooks } from "./FamilyDataContext";
import { FamilySeriesList } from "./FamilySeriesList";
import {
  FamilyShelfBookList,
  type FamilyShelfBookListProps,
} from "./FamilyShelfBookList";
import { SeriesDetailHeader } from "./SeriesDetailHeader";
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
    "books" | "isFiltering" | "viewMode"
  >;
}

type ShelfBodyProps = Pick<
  FamilyShelfContentProps,
  "listing" | "members" | "viewMode" | "bookListProps"
>;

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
  ...body
}: FamilyShelfContentProps) {
  const { openSeries, onCloseSeries } = body.listing;
  return (
    <>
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
      <ShelfBody {...body} />
    </>
  );
}
