import { BOOKS_PUT_MAX_BYTES } from "moo-family-bookshelf-shared/api/bookFieldLimits";
import type { BookSeries } from "moo-family-bookshelf-shared/api/bookSeries";

/** UTF-8 size of the JSON body a value is sent as. */
export function jsonBytes(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).length;
}

/** The three series keys, for `not.toHaveProperty` checks. */
export const SERIES_KEYS = ["seriesId", "seriesTitle", "seriesOrder"] as const;

/** A series value near its caps, about 700 bytes of JSON (a 200-character Chinese title). */
export function bulkySeries(order: number): BookSeries {
  return {
    seriesId: "s".repeat(64),
    seriesTitle: "系".repeat(200),
    seriesOrder: order,
  };
}

/**
 * Pads the first `coverUrl` so the list alone sits 10 KB under the server's PUT cap: any one
 * list-wide addition (such as `bulkySeries` on 40 books, about 28 KB) then goes over it, while the
 * record's own fields still fit. `coverUrl` has no length cap in the sync's field fit.
 */
export function padToJustUnderPutCap<T extends { coverUrl: string }>(
  books: readonly T[],
): T[] {
  const room = BOOKS_PUT_MAX_BYTES - 10_000 - jsonBytes(books);
  if (room <= 0) throw new Error("fixture is already near the cap");
  return books.map((book, index) =>
    index === 0
      ? { ...book, coverUrl: book.coverUrl + "x".repeat(room) }
      : book,
  );
}
