/** Series hand-off between the main-world fiber bridge (`publishBookSeries`) and the content script
 *  (`readBookSeries`). Bundled into both, so it must never import `webextension-polyfill`. */

import { isRealBookId } from "moo-family-bookshelf-shared/api/bookId";
import {
  parseBookSeries,
  type BookSeries,
} from "moo-family-bookshelf-shared/api/bookSeries";

/** On `<html>`: `""` = the content script asks for the series; then the bridge's JSON answer. */
export const ATTR_BOOK_SERIES = "data-moo-book-series";

/** One series in the attribute: `[seriesId, seriesTitle, [[bookId, order], …]]`. */
type SeriesRow = [string, string, [string, number][]];

/** One item of Readmoo's `installmentStack`; a book outside any series has neither key. */
interface InstallmentStackItem {
  installmentId?: unknown;
  installment?: {
    attributes?: { title?: unknown };
    relationships?: { books?: { data?: unknown } };
  };
}

function idText(value: unknown): string | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  return String(value);
}

/** The owned books of one series; `data` runs newest first, so a book's order is `length - index`. */
function ownedBooksOf(
  data: readonly unknown[],
  owned: ReadonlySet<string>,
): [string, number][] {
  const books: [string, number][] = [];
  data.forEach((entry, index) => {
    const id = idText((entry as { id?: unknown } | null | undefined)?.id);
    if (id !== null && owned.has(id)) books.push([id, data.length - index]);
  });
  return books;
}

/** Null for an item that is not a series, or whose id, title or book list cannot be read. */
function seriesRowOf(
  item: InstallmentStackItem | null | undefined,
  owned: ReadonlySet<string>,
): SeriesRow | null {
  const seriesId = idText(item?.installmentId);
  const title = item?.installment?.attributes?.title;
  const data = item?.installment?.relationships?.books?.data;
  if (seriesId === null || typeof title !== "string") return null;
  if (!Array.isArray(data)) return null;
  return [seriesId, title, ownedBooksOf(data as unknown[], owned)];
}

/** The first row of each series id; a series without any owned book is left out. */
function seriesRowsOf(
  stack: readonly unknown[],
  owned: ReadonlySet<string>,
): SeriesRow[] {
  const rows = new Map<string, SeriesRow>();
  for (const item of stack) {
    const row = seriesRowOf(item as InstallmentStackItem | null, owned);
    if (row && !rows.has(row[0])) rows.set(row[0], row);
  }
  return [...rows.values()].filter(([, , books]) => books.length > 0);
}

/**
 * Bridge side: answer the content script's request with the series of the
 * books in the account's library (`ownedIds`). Does nothing unless `ATTR_BOOK_SERIES` is on `<html>`
 * (the lending search asks the bridge every 200 ms and needs no series). The
 * attribute is removed when `host` or `ownedIds` is null, when the host holds
 * no `installmentStack` array, or when reading it throws. Never throws.
 */
export function publishBookSeries(
  host: Record<string, unknown> | null,
  ownedIds: readonly string[] | null,
): void {
  const root = document.documentElement;
  if (!root.hasAttribute(ATTR_BOOK_SERIES)) return;
  try {
    const stack = host?.installmentStack;
    if (ownedIds === null || !Array.isArray(stack)) {
      root.removeAttribute(ATTR_BOOK_SERIES);
      return;
    }
    const rows = seriesRowsOf(stack as unknown[], new Set(ownedIds));
    root.setAttribute(ATTR_BOOK_SERIES, JSON.stringify(rows));
  } catch {
    root.removeAttribute(ATTR_BOOK_SERIES);
  }
}

function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/** Add one row's books to `found`; a book already there keeps its first series. */
function collectRow(row: unknown, found: Map<string, BookSeries>): void {
  if (!Array.isArray(row)) return;
  const [seriesId, seriesTitle, books] = row as unknown[];
  if (!Array.isArray(books)) return;
  for (const entry of books as unknown[]) {
    if (!Array.isArray(entry)) continue;
    const [bookId, seriesOrder] = entry as unknown[];
    if (typeof bookId !== "string" || !isRealBookId(bookId)) continue;
    const series = parseBookSeries({ seriesId, seriesTitle, seriesOrder });
    if (series && !found.has(bookId)) found.set(bookId, series);
  }
}

/**
 * Content-script side: bookId → series, as published by the bridge. Removes
 * the attribute, so a value is read once and never goes stale. Empty when the
 * attribute is absent, empty or not the expected JSON; an entry with an
 * invalid book id or series is skipped.
 */
export function readBookSeries(): ReadonlyMap<string, BookSeries> {
  const root = document.documentElement;
  const raw = root.getAttribute(ATTR_BOOK_SERIES);
  root.removeAttribute(ATTR_BOOK_SERIES);
  const found = new Map<string, BookSeries>();
  if (!raw) return found;
  const rows = parseJson(raw);
  if (!Array.isArray(rows)) return found;
  for (const row of rows as unknown[]) collectRow(row, found);
  return found;
}
