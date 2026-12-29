/** Text sanitizer for one book, shared by every book list the clients read. Re-exported by `entityText.ts`. */

import { withValidSeries } from "./bookSeries";
import { safeText } from "./safeText";

export interface BookTextFields {
  bookId: string;
  title: string;
  author: string;
  isbn: string;
  readmooUrl: string;
  category: string;
}

/** `coverUrl` is excluded on purpose — see docs/architecture.md → 伺服器回傳資料的檢查.
 *  Series fields that are not a complete valid set are removed together. */
export function sanitizeBookText<T extends BookTextFields>(book: T): T {
  return {
    ...withValidSeries(book),
    bookId: safeText(book.bookId),
    title: safeText(book.title),
    author: safeText(book.author),
    isbn: safeText(book.isbn),
    readmooUrl: safeText(book.readmooUrl),
    category: safeText(book.category),
  };
}
