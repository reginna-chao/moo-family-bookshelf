import type { ReactNode } from "react";
import {
  FamilyBookList,
  type FamilyBookListProps,
} from "@/components/FamilyBookList";
import { FamilySeriesList } from "@/components/FamilySeriesList";
import { SeriesDetailHeader } from "@/components/SeriesDetailHeader";
import type { FamilyShelfViewMode } from "@/components/ViewModeToggle";
import type { MemberBooks } from "@/hooks/useFamilyData";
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
  const { openSeries } = listing;
  if (!openSeries && listing.grouping === "series") {
    return <FamilySeriesList listing={listing} members={members} />;
  }
  return (
    <FamilyBookList
      {...bookListProps}
      books={openSeries ? openSeries.books : listing.visibleBooks}
      viewMode={viewMode}
      isFiltering={!openSeries && listing.isFiltering}
      hasMore={!openSeries && listing.hasMoreBooks}
      totalFilteredCount={listing.bookCount}
      onLoadMore={listing.loadMoreBooks}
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
  const { listing, viewMode } = body;
  const { openSeries } = listing;
  const found =
    listing.grouping === "series"
      ? `${listing.seriesCount} 個系列`
      : `${listing.visibleBooks.length} 本`;
  return (
    <>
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
      {!openSeries && listing.isFiltering && (
        <p className="text-gray-400 text-xs mb-2">找到 {found}</p>
      )}
      <ShelfBody {...body} />
    </>
  );
}
