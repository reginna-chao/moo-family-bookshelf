import type { BookEntry } from "../api/bookEntry";
import { BOOKS_PUT_MAX_BYTES } from "../api/bookFieldLimits";
import { withoutSeries } from "../api/bookSeries";

/**
 * Keep the optional series fields from failing a save that would otherwise fit:
 * when the JSON of a full `PUT /api/user/:id/books` record is over
 * `BOOKS_PUT_MAX_BYTES`, return a copy whose books carry no series field (every
 * book, so the family shelf never shows half a series). Otherwise return
 * `record` itself. A record still over the cap afterwards is sent as it is and
 * answered 413. Call it last, on the exact record sent, for every attempt.
 */
export function dropSeriesIfTooLarge<T extends { books: BookEntry[] }>(
  record: T,
): T {
  const bytes = new TextEncoder().encode(JSON.stringify(record)).length;
  if (bytes <= BOOKS_PUT_MAX_BYTES) return record;
  console.warn("[moo] book list over the upload cap; series fields left out", {
    bytes,
    max: BOOKS_PUT_MAX_BYTES,
  });
  return {
    ...record,
    books: record.books.map((book) => withoutSeries(book)),
  };
}
