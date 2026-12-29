/** The borrow-request calls of `ApiClient`, split out of `client.ts` for its line ceiling; the client
 *  keeps its three method names and delegates here. Must not import `./client`: the client imports it. */

import { sanitizeRecord } from "moo-family-bookshelf-shared/api/safeText";
import { sanitizeBorrowRequestText } from "moo-family-bookshelf-shared/api/entityText";
import type { ApiResponse } from "moo-family-bookshelf-shared/api/types";
import type {
  BorrowRequest,
  BorrowStatus,
  CreateBorrowPayload,
} from "moo-family-bookshelf-shared/borrow/types";
import { sanitizeBorrowRequests } from "moo-family-bookshelf-shared/borrow/validation";

/** The HTTP verbs of the `ApiClient` these requests are sent through. */
export interface BorrowRequestVerbs {
  get<T>(path: string): Promise<ApiResponse<T>>;
  post<T>(path: string, body?: unknown): Promise<ApiResponse<T>>;
  patch<T>(path: string, body?: unknown): Promise<ApiResponse<T>>;
}

export interface BorrowRequestApi {
  create(
    familyId: string,
    payload: CreateBorrowPayload,
  ): Promise<BorrowRequest>;
  list(familyId: string): Promise<BorrowRequest[]>;
  updateStatus(requestId: string, status: BorrowStatus): Promise<BorrowRequest>;
}

/** Bind the three borrow requests to an `ApiClient`'s HTTP verbs and its own envelope `unwrap`. */
export function borrowRequestApi(
  http: BorrowRequestVerbs,
  unwrap: <T>(res: ApiResponse<T>) => T,
): BorrowRequestApi {
  return {
    async create(familyId, payload) {
      const res = await http.post<BorrowRequest>(
        `/api/family/${familyId}/borrow`,
        payload,
      );
      return sanitizeRecord(unwrap(res), sanitizeBorrowRequestText);
    },
    // Read as `unknown` until `sanitizeBorrowRequests` checks it; `unwrap` runs first, owning the
    // envelope contract (`ApiError` on `error`, `EMPTY_RESPONSE` on missing data).
    async list(familyId) {
      const res = await http.get<unknown>(`/api/family/${familyId}/borrow`);
      return sanitizeBorrowRequests(unwrap(res));
    },
    async updateStatus(requestId, status) {
      const res = await http.patch<BorrowRequest>(`/api/borrow/${requestId}`, {
        status,
      });
      return sanitizeRecord(unwrap(res), sanitizeBorrowRequestText);
    },
  };
}
