/** Rules for a list of public shelves, shared by the Worker's two book filters and both clients.
 *  Import-free on purpose: the Worker pulls it in next to its own `BoolFlag`. */

/** Most book ids one `explicit` shelf may hold. */
export const MAX_SHELF_BOOK_IDS = 1000;

/** `BoolFlag.TRUE`, spelled out because this module imports nothing (see the header). */
const SHARED = 1;

/** Sanity bound on the server's `maxShelves`; anything above it is not a believable limit. */
const MAX_SHELVES_UPPER_BOUND = 100;

/** The two shelf fields that pick books, `unknown` because a stored or received record is unvalidated. */
export interface ShelfSelectionFields {
  selectionMode?: unknown;
  bookIds?: unknown;
}

/** The two book fields the rules read. */
export interface ShelfBook {
  bookId: string;
  isShared: number;
}

/** The server's shelf limit, or `null` when it sent none (a server that predates multiple shelves). */
export function readMaxShelves(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isInteger(value)) return null;
  return value >= 1 && value <= MAX_SHELVES_UPPER_BOUND ? value : null;
}

/** The picked ids of an `explicit` shelf; `null` for any other mode or an unusable list. */
function explicitPicks(shelf: ShelfSelectionFields): Set<unknown> | null {
  if (shelf.selectionMode !== "explicit") return null;
  return Array.isArray(shelf.bookIds) ? new Set<unknown>(shelf.bookIds) : null;
}

/**
 * The books a shelf's public page shows, in the order of `books`: shared ones
 * only, narrowed to the picks of an `explicit` shelf. An unknown mode or an
 * unusable `bookIds` shows nothing — never "everything shared".
 */
export function visibleShelfBooks<T extends ShelfBook>(
  shelf: ShelfSelectionFields,
  books: T[],
): T[] {
  const shared = books.filter((b) => b.isShared === SHARED);
  const mode = shelf.selectionMode;
  if (mode === undefined || mode === "all-shared") return shared;
  const picks = explicitPicks(shelf);
  if (picks === null) return [];
  return shared.filter((b) => picks.has(b.bookId));
}

/** How many picks of an `explicit` shelf are still in `books` but not shared now; 0 for other modes. */
export function hiddenPickCount(
  shelf: ShelfSelectionFields,
  books: readonly ShelfBook[],
): number {
  const picks = explicitPicks(shelf);
  if (picks === null) return 0;
  return books.filter((b) => b.isShared !== SHARED && picks.has(b.bookId))
    .length;
}

export function isShelfExpired(
  shelf: { expiresAt: number | null },
  now: number,
): boolean {
  return shelf.expiresAt !== null && shelf.expiresAt <= now;
}

/** A new array, latest `createdAt` first. */
export function newestFirst<T extends { createdAt: number }>(
  shelves: readonly T[],
): T[] {
  return [...shelves].sort((a, b) => b.createdAt - a.createdAt);
}

/**
 * The `bookIds` to send for an edited `explicit` shelf, in the order of
 * `books`: what is selected, plus earlier picks that are not shared now (the
 * picker cannot show them, so leaving them out would drop them unasked). Ids
 * no longer in `books` are left out.
 */
export function picksToSave(
  selected: ReadonlySet<string>,
  previous: readonly string[],
  books: readonly ShelfBook[],
): string[] {
  const earlier = new Set(previous);
  const kept = books.filter(
    (b) =>
      selected.has(b.bookId) ||
      (b.isShared !== SHARED && earlier.has(b.bookId)),
  );
  return [...new Set(kept.map((b) => b.bookId))];
}
