// Caps on a book's series fields (`.length`, UTF-16 units). A value over a cap is dropped, never truncated.
export const SERIES_ID_MAX_LENGTH = 64;
export const SERIES_TITLE_MAX_LENGTH = 200;
export const SERIES_ORDER_MAX = 100_000;

/** Which Readmoo series a book belongs to. One unit: a book carries all three fields or none of them. */
export interface BookSeries {
  seriesId: string;
  seriesTitle: string;
  /** Position within the series, counted from 1. */
  seriesOrder: number;
}

/** The trimmed string when it is 1 to `max` characters long, otherwise null. */
function boundedText(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  return text.length > 0 && text.length <= max ? text : null;
}

function isSeriesOrder(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= SERIES_ORDER_MAX
  );
}

/**
 * The series fields of an untrusted book-like value, strings trimmed, or null
 * unless all three are valid. Optional data: a caller drops the series and
 * keeps the book, never rejects it. Pure; a value of any type is accepted.
 */
export function parseBookSeries(value: unknown): BookSeries | null {
  if (typeof value !== "object" || value === null) return null;
  const raw = value as Record<string, unknown>;
  const seriesId = boundedText(raw.seriesId, SERIES_ID_MAX_LENGTH);
  const seriesTitle = boundedText(raw.seriesTitle, SERIES_TITLE_MAX_LENGTH);
  const seriesOrder = raw.seriesOrder;
  if (seriesId === null || seriesTitle === null) return null;
  if (!isSeriesOrder(seriesOrder)) return null;
  return { seriesId, seriesTitle, seriesOrder };
}

/** A copy of `book` without the three series keys; the input is not modified. */
export function withoutSeries<T extends object>(book: T): T {
  const copy: T & Partial<BookSeries> = { ...book };
  delete copy.seriesId;
  delete copy.seriesTitle;
  delete copy.seriesOrder;
  return copy;
}

/** A copy of `book` whose series keys are the valid, trimmed set or absent; the input is not modified. */
export function withValidSeries<T extends object>(book: T): T {
  return { ...withoutSeries(book), ...(parseBookSeries(book) ?? {}) };
}
