import type { BookSeries } from "moo-family-bookshelf-shared/api/bookSeries";
import type { BookEntry } from "../api/client";

/**
 * Give every book listed in `series` that series, as a unit; every other book
 * is returned as it is. This is how a saved book this sync did not scrape (an
 * archived one while 同步封存書籍 is off) gets its series and current order.
 * The book set, the order and every other field stay unchanged. Pure.
 */
export function applyBookSeries(
  books: BookEntry[],
  series: ReadonlyMap<string, BookSeries> | undefined,
): BookEntry[] {
  if (series === undefined) return books;
  return books.map((book) => {
    const found = series.get(book.bookId);
    return found ? { ...book, ...found } : book;
  });
}
