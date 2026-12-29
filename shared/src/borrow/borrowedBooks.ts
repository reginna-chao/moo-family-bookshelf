/** The account's remembered borrows: the reply check and the one request both `ApiClient`s share.
 *  Why the check: docs/architecture.md → 伺服器回傳資料的檢查. */

import { isRealBookId } from "../api/bookId";
import { assertHexId } from "../api/hexId";
import type { ApiResponse } from "../api/types";

/** Reject primitives, `null`, and arrays; only a plain object can carry `bookIds`. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Validate a `GET /api/user/:id/borrowed-books` envelope at the API boundary.
 * An `error` is forwarded alone (any `data` beside it dropped). Otherwise
 * `data` is a fresh array of the distinct real book ids in `data.bookIds`;
 * a reply without a `bookIds` array reads as `[]`. Never throws, and logs at
 * most one aggregate warning.
 */
export function sanitizeBorrowedBooksResponse(
  res: ApiResponse<unknown>,
): ApiResponse<string[]> {
  // Truthiness, as in the other boundary checks: a BYO `error: null` must not skip validation.
  if (res.error) return { error: res.error };
  const raw = isRecord(res.data) ? res.data.bookIds : undefined;
  if (!Array.isArray(raw)) {
    console.warn(
      "[borrowedBooksValidation] malformed borrowed-books payload: expected a bookIds array, treating as empty",
    );
    return { data: [] };
  }

  // `Array.isArray` narrows `unknown` to `any[]`; re-type so element access stays checked.
  const elements: unknown[] = raw;
  const bookIds = new Set<string>();
  let dropped = 0;
  for (const element of elements) {
    if (typeof element === "string" && isRealBookId(element)) {
      bookIds.add(element);
    } else {
      dropped += 1;
    }
  }
  if (dropped > 0) {
    console.warn(
      `[borrowedBooksValidation] dropped ${dropped} malformed book id(s)`,
    );
  }
  return { data: [...bookIds] };
}

/** The HTTP verb of an `ApiClient` that `borrowedBooksApi` needs; it reads the body as `unknown`. */
export interface BorrowedBooksVerbs {
  get(path: string): Promise<ApiResponse<unknown>>;
}

/** The remembered-borrows request an `ApiClient` exposes as its `borrowedBooks` field. */
export interface BorrowedBooksApi {
  /** Ids of the books this account has borrowed, oldest first. */
  get(userId: string): Promise<ApiResponse<string[]>>;
}

/**
 * Bind the remembered-borrows request to an `ApiClient`'s HTTP verb, so the
 * Extension and the PWA send the same path and check the reply the same way
 * (`sanitizeBorrowedBooksResponse`). A malformed userId rejects the returned
 * promise (`assertHexId`) before anything is sent. A server that predates the
 * route answers 404, forwarded as an `error` envelope.
 */
export function borrowedBooksApi(verbs: BorrowedBooksVerbs): BorrowedBooksApi {
  return {
    async get(userId) {
      assertHexId(userId, "userId");
      const res = await verbs.get(`/api/user/${userId}/borrowed-books`);
      return sanitizeBorrowedBooksResponse(res);
    },
  };
}
