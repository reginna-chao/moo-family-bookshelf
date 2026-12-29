/** Family-shelf series view: grouping by Readmoo series and the covers a series card shows. */

import { parseBookSeries, type BookSeries } from "../api/bookSeries";
import { safeCoverUrl } from "../safeUrl/safeCoverUrl";

export type ShelfGrouping = "books" | "series";

/** Covers stacked on one series card, at most. */
export const SERIES_CARD_COVERS = 3;

export interface BookSeriesGroup<T> {
  seriesId: string;
  /** The series name, from the first of its books in the list. */
  title: string;
  /** The first volume's author, for the sort menu. */
  author: string;
  /** Volumes in series order; copies of one book sit next to each other. */
  books: T[];
}

type SeriesBook = Partial<BookSeries> & { bookId: string; author: string };

interface SeriesDraft<T> {
  title: string;
  entries: { book: T; seriesOrder: number }[];
}

/** Members who synced at different times may store different orders for one book: the highest counts,
 *  and books sharing an order follow the input, so all copies of a book stay together. */
function inSeriesOrder<T extends SeriesBook>(
  entries: SeriesDraft<T>["entries"],
): T[] {
  const ranks = new Map<string, { order: number; firstIndex: number }>();
  const ranked = entries.map(({ book, seriesOrder }, index) => {
    const rank = ranks.get(book.bookId) ?? { order: 0, firstIndex: index };
    rank.order = Math.max(rank.order, seriesOrder);
    ranks.set(book.bookId, rank);
    return { book, rank };
  });
  ranked.sort(
    (a, b) =>
      a.rank.order - b.rank.order || a.rank.firstIndex - b.rank.firstIndex,
  );
  return ranked.map(({ book }) => book);
}

/**
 * Group books by series id, in the order each series first appears. A book
 * without a complete, valid series is left out. Two members' copies of one
 * volume are both kept (different owners to borrow from). Pure.
 */
export function groupBooksBySeries<T extends SeriesBook>(
  books: readonly T[],
): BookSeriesGroup<T>[] {
  const drafts = new Map<string, SeriesDraft<T>>();
  for (const book of books) {
    const series = parseBookSeries(book);
    if (!series) continue;
    const { seriesId, seriesTitle, seriesOrder } = series;
    const draft = drafts.get(seriesId) ?? { title: seriesTitle, entries: [] };
    draft.entries.push({ book, seriesOrder });
    drafts.set(seriesId, draft);
  }
  return [...drafts].map(([seriesId, { title, entries }]) => {
    const ordered = inSeriesOrder(entries);
    return { seriesId, title, author: ordered[0].author, books: ordered };
  });
}

/** Whether any shared book of the family carries a series (independent of every filter). */
export function hasAnySeries(
  members: readonly { books: readonly Partial<BookSeries>[] }[],
): boolean {
  return members.some((member) =>
    member.books.some((book) => parseBookSeries(book) !== null),
  );
}

/** The first `SERIES_CARD_COVERS` different covers in volume order that pass the Readmoo whitelist. */
export function seriesCoverUrls(
  books: readonly { coverUrl: string }[],
): string[] {
  const covers = new Set<string>();
  for (const book of books) {
    const url = safeCoverUrl(book.coverUrl);
    if (url !== "") covers.add(url);
    if (covers.size === SERIES_CARD_COVERS) break;
  }
  return [...covers];
}
