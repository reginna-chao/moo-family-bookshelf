/** The book record both apps share. Re-exported by `api/types.ts`. */

import type { BookSeries } from "./bookSeries";
import type { BoolFlag } from "./types";

/** One book as it travels in `user:{id}.books` and in the family bookshelf.
 *  The series fields are all present or all absent (`parseBookSeries`). */
export interface BookEntry extends Partial<BookSeries> {
  bookId: string;
  title: string;
  author: string;
  isbn: string;
  coverUrl: string;
  readmooUrl: string;
  category: string;
  isShared: BoolFlag;
  /** FALSE = active (default when absent), TRUE = archived. */
  isArchived?: BoolFlag;
}
