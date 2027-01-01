/** Borrow limits the clients and the Worker both apply. Import-free on purpose. */

/** Most requests one borrower may have waiting for an answer in a family. */
export const BORROW_MAX_PENDING_PER_BORROWER = 20;

/** Most books in one `POST /api/family/:id/borrow/batch`. */
export const BORROW_BATCH_MAX_ITEMS = 20;

/** Longest `bookId` (`.length`, UTF-16 units) a borrow request may carry. */
export const BORROW_BOOK_ID_MAX_LENGTH = 200;
