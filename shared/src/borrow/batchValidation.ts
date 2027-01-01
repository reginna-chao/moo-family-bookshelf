/** Structure layer for `POST /api/family/:id/borrow/batch`; the `[borrowBatchValidation]` prefix names
 *  the check in the logs. Why: docs/architecture.md → 伺服器回傳資料的檢查. */

import type { BorrowBatchRejection, BorrowBatchResult } from "./types";
import { sanitizeBorrowRequests } from "./validation";

/** Reject primitives, `null`, and arrays; only a plain object can be read by key. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Keep a string as-is; anything else becomes `""`. */
function toStringField(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** Rebuild one rejection from exactly its three fields, or `null` to drop it. */
function sanitizeRejection(element: unknown): BorrowBatchRejection | null {
  if (!isRecord(element)) return null;
  const { code } = element;
  if (typeof code !== "string" || code === "") return null;
  return {
    bookId: toStringField(element.bookId),
    ownerId: toStringField(element.ownerId),
    code,
  };
}

/** The usable rejections; warns at most once for the whole list. */
function sanitizeRejections(data: unknown): BorrowBatchRejection[] {
  if (!Array.isArray(data)) {
    console.warn(
      "[borrowBatchValidation] malformed rejected list: expected an array, treating as empty",
    );
    return [];
  }
  const elements: unknown[] = data;
  const rejected = elements
    .map(sanitizeRejection)
    .filter((rejection) => rejection !== null);
  const dropped = elements.length - rejected.length;
  if (dropped > 0) {
    console.warn(
      `[borrowBatchValidation] dropped ${dropped} malformed rejection(s)`,
    );
  }
  return rejected;
}

/**
 * Validate a batch-borrow reply at the API boundary. Never throws: a malformed
 * container is a reply with nothing created and nothing rejected, and an
 * unusable element is dropped. At most one warning here; `created` is checked
 * by `sanitizeBorrowRequests`, which reports under its own prefix.
 */
export function sanitizeBorrowBatchResult(data: unknown): BorrowBatchResult {
  if (!isRecord(data)) {
    console.warn(
      "[borrowBatchValidation] malformed batch payload: expected an object, treating as empty",
    );
    return { created: [], rejected: [] };
  }
  return {
    created: sanitizeBorrowRequests(data.created),
    rejected: sanitizeRejections(data.rejected),
  };
}
