import { useEffect, useRef } from "react";
import {
  hasAnySeries,
  seriesCoverUrls,
} from "moo-family-bookshelf-shared/familyShelf/series";
import type { MemberBooks } from "./FamilyDataContext";
import { SeriesCard } from "./SeriesCard";
import type { FamilyShelfBook } from "./useFamilyShelfBooks";
import type { FamilyShelfListing } from "./useFamilyShelfListing";

export interface FamilySeriesListProps {
  listing: FamilyShelfListing<FamilyShelfBook>;
  /** Every member's shared books, before any filter; picks the empty-list message. */
  members: MemberBooks[];
}

function emptyMessage(isFiltering: boolean, members: MemberBooks[]): string {
  if (isFiltering) return "找不到符合的系列";
  if (!hasAnySeries(members)) {
    return "還沒有系列資料。家人更新擴充功能並同步書單後，同系列的書就會出現在這裡。";
  }
  return "目前篩選條件下沒有系列書籍";
}

/** Series cards of the family shelf, or an empty message; takes focus back when a series closes. */
export function FamilySeriesList({ listing, members }: FamilySeriesListProps) {
  const { visibleSeries, seriesCount, returnSeriesId, clearReturnSeries } =
    listing;
  const listRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLButtonElement>(null);

  // Cleared at once, so a card that comes back during a later search never takes the focus.
  useEffect(() => {
    if (returnSeriesId === null) return;
    (cardRef.current ?? listRef.current)?.focus();
    clearReturnSeries();
  }, [returnSeriesId, clearReturnSeries]);

  return (
    <div ref={listRef} tabIndex={-1} className="moo-series-list">
      {seriesCount === 0 ? (
        <p className="moo-shelf-status__no-books">
          {emptyMessage(listing.isFiltering, members)}
        </p>
      ) : (
        <div className="moo-book-grid">
          {visibleSeries.map(({ seriesId, title, books }) => (
            <SeriesCard
              key={seriesId}
              title={title}
              count={books.length}
              coverUrls={seriesCoverUrls(books)}
              onOpen={() => listing.onOpenSeries(seriesId)}
              buttonRef={seriesId === returnSeriesId ? cardRef : undefined}
            />
          ))}
        </div>
      )}
      {listing.hasMoreSeries && (
        <button
          type="button"
          onClick={listing.loadMoreSeries}
          className="moo-button moo-button--outline moo-load-more"
        >
          載入更多（已顯示 {visibleSeries.length} / 共 {seriesCount} 個系列）
        </button>
      )}
    </div>
  );
}
