/** Library-page book scraping on `next.readmoo.com` and `read.readmoo.com` (moved selectors go through
 *  `queryWithLegacyFallback`); a card needs a hover to reveal `.openbook-overlay` (legacy: `.openbook`). */

import type { BookSeries } from "moo-family-bookshelf-shared/api/bookSeries";
import { READMOO_SELECTORS } from "moo-family-bookshelf-shared/config/readmoo";
import { READMOO_STORE_BOOK_URL_BASE } from "moo-family-bookshelf-shared/config/readmooStore";
import { BoolFlag } from "../api/client";
import { requestFiberData, requestLibraryFiberData } from "./fiber-data";
import { readBookSeries } from "./fiber-series";
import { queryWithLegacyFallback } from "./readmoo-dom";
import {
  paginateLibrary,
  type ScrapeBooksOptions,
  type ScrapeProgressCallback,
} from "./scraper-pagination";
import {
  bookIdFromFiber,
  bookIdFromHref,
  bookIdFromPrivacy,
} from "./scraper-ids";
import { isLibraryScrapeComplete, type ScrapeResult } from "./scrapeResult";

export interface ScrapedBook extends Partial<BookSeries> {
  bookId: string;
  title: string;
  author: string;
  coverUrl: string;
  readmooUrl: string;
  category: string;
  isArchived?: BoolFlag;
}

const HOVER_SETTLE_MS = 120;
const ATTR_COVER = "data-moo-cover-url";
const ATTR_AUTHOR = "data-moo-author";
const ATTR_CATEGORY = "data-moo-category";

// Re-export Wave G pagination types so callers can keep `../content/scraper` as the single entry point.
export type { ScrapeProgressCallback, ScrapeBooksOptions, ScrapeResult };
export { formatScrapeProgress } from "./scraper-pagination";

/** One card's outcome: a scraped book, `"borrowed"` (a 借入 card, not the user's own — ignored), or
 *  `null` (an own book that could not be read, which makes the scrape incomplete). */
type ItemOutcome = ScrapedBook | "borrowed" | null;

/** Dispatch synthetic hover events so Readmoo renders the `.openbook-overlay` layer. */
function triggerHover(element: HTMLElement): void {
  const options: MouseEventInit = { bubbles: true, cancelable: true };
  element.dispatchEvent(new MouseEvent("mouseenter", options));
  element.dispatchEvent(new MouseEvent("mouseover", options));
}

/** Wait for `ms` milliseconds. */
function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Extract title from `.info .title[title]`. */
function extractTitle(item: Element): string | null {
  const titleEl = item.querySelector<HTMLElement>(READMOO_SELECTORS.title);
  return titleEl?.getAttribute("title")?.trim() || null;
}

const PLACEHOLDER_COVER = "openbook.png";

function extractCoverUrl(item: Element): string {
  const img = item.querySelector<HTMLImageElement>(READMOO_SELECTORS.coverImg);
  const src = img?.src ?? "";
  // Return empty string for placeholder so mergeBooks preserves real cover URL.
  return src.endsWith(PLACEHOLDER_COVER) ? "" : src;
}

/** Check if the book is borrowed (借入) — not part of the user's own bookshelf. */
function isBorrowed(item: Element): boolean {
  return item.querySelector(READMOO_SELECTORS.borrowedBadge) !== null;
}

/** Fiber bridge first; when it holds none, hover and fall back to the reader-link href, then `.privacy`.
 *  A source holding a non-real id ends the search with null (skip the book) — see `BookIdLookup`. */
async function resolveBookId(item: Element): Promise<string | null> {
  const fiberId = bookIdFromFiber(item);
  if (fiberId !== undefined) return fiberId;

  if (item instanceof HTMLElement) triggerHover(item);
  await wait(HOVER_SETTLE_MS);

  const readerLink = queryWithLegacyFallback<HTMLAnchorElement>(
    item,
    READMOO_SELECTORS.readerLink,
    READMOO_SELECTORS.readerLinkLegacy,
    "scraper:reader-link",
  );
  const hrefId = readerLink ? bookIdFromHref(readerLink.href) : undefined;
  if (hrefId !== undefined) return hrefId;
  return bookIdFromPrivacy(item);
}

async function scrapeItem(item: Element): Promise<ItemOutcome> {
  if (isBorrowed(item)) return "borrowed";

  const title = extractTitle(item);
  if (!title) return null;

  // Fiber bridge data attributes first; DOM cover read before any hover.
  let coverUrl = item.getAttribute(ATTR_COVER) || extractCoverUrl(item);
  const author = item.getAttribute(ATTR_AUTHOR) ?? "";
  const category = item.getAttribute(ATTR_CATEGORY) ?? "";

  const bookId = await resolveBookId(item);
  if (!bookId) return null;

  if (!coverUrl) coverUrl = extractCoverUrl(item);

  return {
    bookId,
    title,
    author,
    coverUrl,
    readmooUrl: `${READMOO_STORE_BOOK_URL_BASE}${bookId}`,
    category,
    isArchived: BoolFlag.FALSE,
  };
}

export { scrapeUserEmail, scrapeDisplayName } from "./scraper-profile";

/**
 * Scrape all books from the current Readmoo library page, reporting whether
 * the scrape is complete (see `isLibraryScrapeComplete`).
 *
 * Fiber data is requested twice: before pagination for the first screen, and
 * again after it so cards rendered by later scrolls are stamped too (the
 * bridge skips cards already stamped). The list total comes from that second
 * request, read together with the card count it is compared against, as are
 * the account's library ids (`ScrapeResult.libraryIds`) and the books' series
 * (`ScrapeResult.series`, absent when none could be read).
 */
export async function scrapeLibrary(
  opts?: ScrapeBooksOptions,
): Promise<ScrapeResult> {
  const originalScrollY = window.scrollY;
  try {
    await requestFiberData();
    const belowPageCap = await paginateLibrary(opts?.onProgress);
    const { listTotal, libraryIds } = await requestLibraryFiberData();
    const series = readBookSeries();
    const items = document.querySelectorAll(READMOO_SELECTORS.libraryItem);
    const books: ScrapedBook[] = [];
    let skippedCount = 0;
    for (const item of items) {
      const outcome = await scrapeItem(item);
      if (outcome === null) skippedCount++;
      else if (outcome !== "borrowed") {
        books.push({ ...outcome, ...series.get(outcome.bookId) });
      }
    }
    const complete = isLibraryScrapeComplete({
      skippedCount,
      belowPageCap,
      listTotal,
      itemCount: items.length,
    });
    return {
      books,
      complete,
      libraryIds,
      ...(series.size > 0 && { series }),
    };
  } finally {
    window.scrollTo(0, originalScrollY);
  }
}

/** Scrape all books from the current Readmoo library page (books only). */
export async function scrapeBooks(
  opts?: ScrapeBooksOptions,
): Promise<ScrapedBook[]> {
  return (await scrapeLibrary(opts)).books;
}

// Re-export archive scraping so existing imports continue to work
export { scrapeArchivedBooks } from "./scraper-archive";
