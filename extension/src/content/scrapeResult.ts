/** Completeness of a library scrape (pure, no DOM): COMPLETE only when POSITIVELY known to have seen
 *  every owned book. See docs/architecture.md → Content Script 的擷取與注入. */

import type { BookSeries } from "moo-family-bookshelf-shared/api/bookSeries";
import type { ScrapedBook } from "./scraper";

export interface ScrapeResult {
  books: ScrapedBook[];
  complete: boolean;
  /** Every id Readmoo holds for the account (fiber bridge); null when unreadable. A KEEP-set only,
   *  never used to ADD books — see docs/architecture.md → Content Script 的擷取與注入. */
  libraryIds: ReadonlySet<string> | null;
  /** bookId → series for the books in the account's library, scraped here or not; absent when none was read. */
  series?: ReadonlyMap<string, BookSeries>;
}

export interface LibraryScrapeStats {
  /** Own (non-borrowed) cards dropped for a missing title or a missing / rejected id. */
  skippedCount: number;
  /** False when pagination stopped at its hard cap. True does NOT confirm the list's end. */
  belowPageCap: boolean;
  /** Items Readmoo holds for the current view (borrowed-in cards included), as published by the fiber
   *  bridge; null when it could not be read. */
  listTotal: number | null;
  /** `.library-item` cards in the DOM when the cards were read. */
  itemCount: number;
}

export function isLibraryScrapeComplete(stats: LibraryScrapeStats): boolean {
  return (
    stats.listTotal !== null &&
    stats.itemCount === stats.listTotal &&
    stats.skippedCount === 0 &&
    stats.belowPageCap
  );
}

/** A failed or unconfirmable scrape — never treated as "zero books found". */
export function failedScrape(): ScrapeResult {
  return { books: [], complete: false, libraryIds: null };
}

/**
 * Join the library scrape with the archive scrape (`null` = archived books are
 * not synced, so the archive cannot make the result incomplete).
 */
export function combineScrapeResults(
  library: ScrapeResult,
  archive: ScrapeResult | null,
): ScrapeResult {
  if (archive === null) return library;
  return {
    books: [...library.books, ...archive.books],
    complete: library.complete && archive.complete,
    // The main-view pass reads the whole account; the archive pass's values are ignored.
    libraryIds: library.libraryIds,
    ...(library.series && { series: library.series }),
  };
}
