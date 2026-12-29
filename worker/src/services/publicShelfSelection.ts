/** Which books a public shelf shows, as sent by POST / PUT public-shelf. Pure: no KV, no HTTP. */
import { MAX_BOOK_ID_LENGTH } from "moo-family-bookshelf-shared/api/bookId";
import { MAX_SHELF_BOOK_IDS } from "moo-family-bookshelf-shared/publicShelf/shelfList";
import type { PublicShelf, PublicShelfSelection } from "../kv/schema";

/** `selection: null` = the body named neither field. */
export type ShelfSelectionResult =
  { ok: true; selection: PublicShelfSelection | null } | { ok: false };

function isShelfBookId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length >= 1 &&
    value.length <= MAX_BOOK_ID_LENGTH
  );
}

/** A usable `bookIds` list, deduplicated; `null` when invalid. The count is checked before the dedupe. */
function parseBookIds(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  if (value.length < 1 || value.length > MAX_SHELF_BOOK_IDS) return null;
  if (!value.every(isShelfBookId)) return null;
  return [...new Set(value)];
}

/**
 * Read `selectionMode` + `bookIds` from a request body. Only `undefined` counts
 * as "not sent" — `null` is an invalid value. The contract table is in
 * docs/architecture.md → 個人公開書櫃 API.
 */
export function parseShelfSelection(
  body: Record<string, unknown>,
): ShelfSelectionResult {
  const { selectionMode, bookIds } = body;
  if (selectionMode === "explicit") {
    const picks = parseBookIds(bookIds);
    if (picks === null) return { ok: false };
    return { ok: true, selection: { selectionMode, bookIds: picks } };
  }
  // Every other mode takes no list, so a stray `bookIds` is a mistake, never silently dropped.
  if (bookIds !== undefined) return { ok: false };
  if (selectionMode === undefined) return { ok: true, selection: null };
  if (selectionMode === "all-shared") {
    return { ok: true, selection: { selectionMode } };
  }
  return { ok: false };
}

/** The shelf with `selection` in place; an `all-shared` shelf carries no `bookIds` field at all. */
export function applyShelfSelection(
  shelf: PublicShelf,
  selection: PublicShelfSelection,
): PublicShelf {
  const next: PublicShelf = { ...shelf, ...selection };
  if (selection.selectionMode === "all-shared") delete next.bookIds;
  return next;
}
