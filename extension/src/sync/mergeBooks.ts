import { parseBookSeries } from "moo-family-bookshelf-shared/api/bookSeries";
import { BookEntry, BoolFlag } from "../api/client";
import { ScrapedBook } from "../content/scraper";
import { dropResolvedLegacyBooks } from "./legacyBooks";

/**
 * Merge scraped books with saved book entries.
 * - Books in both: use scraped metadata, keep saved isShared setting; the
 *   series is the scraped one, else the saved one, never a mix of the two
 * - Scraped-only: default isShared = 0
 * - Saved-only: keep as-is (user may be on a different page), EXCEPT
 *   legacy entries resolved to a real one, which are dropped by
 *   `dropResolvedLegacyBooks` (#234); ids in `keepFlagsFor` (the user's
 *   unsaved toggles) are never promoted by that step, and a title in
 *   `ambiguousTitles` (books the field-cap fit left out, #326) never resolves
 *
 * Pruning books removed from Readmoo is `pruneRemovedBooks` in
 * `pruneBooks.ts`, run by `resolveForUpload` — never here.
 */
export function mergeBooks(
  scraped: ScrapedBook[],
  saved: BookEntry[],
  keepFlagsFor?: ReadonlySet<string>,
  ambiguousTitles?: ReadonlySet<string>,
): BookEntry[] {
  const savedMap = new Map(saved.map((b) => [b.bookId, b]));
  const merged = new Map<string, BookEntry>();

  for (const book of scraped) {
    const existing = savedMap.get(book.bookId);
    merged.set(book.bookId, {
      bookId: book.bookId,
      title: book.title,
      author: book.author || existing?.author || "",
      isbn: existing?.isbn || "",
      coverUrl: book.coverUrl || existing?.coverUrl || "",
      readmooUrl: book.readmooUrl,
      category: book.category || existing?.category || "",
      isShared: existing?.isShared ?? BoolFlag.FALSE,
      isArchived: book.isArchived ?? existing?.isArchived ?? BoolFlag.FALSE,
      ...(parseBookSeries(book) ?? parseBookSeries(existing) ?? {}),
    });
  }

  for (const book of saved) {
    if (!merged.has(book.bookId)) {
      merged.set(book.bookId, book);
    }
  }

  return dropResolvedLegacyBooks(
    Array.from(merged.values()),
    keepFlagsFor,
    ambiguousTitles,
  );
}
