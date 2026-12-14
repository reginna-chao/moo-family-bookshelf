/** The borrow-request calls of `ApiClient`, split out of `client.ts` for its line ceiling; the client
 *  keeps its three method names and delegates here. Must not import `./client`: the client imports it. */

import { sanitizeRecord } from "moo-family-bookshelf-shared/api/safeText";
import { sanitizeBorrowRequestText } from "moo-family-bookshelf-shared/api/entityText";
import type {
  BorrowRequest,
  BorrowStatus,
  CreateBorrowPayload,
} from "moo-family-bookshelf-shared/borrow/types";
import { sanitizeBorrowRequests } from "moo-family-bookshelf-shared/borrow/validation";
import { unwrap } from "./envelopeHelpers";
import type { HttpVerbs } from "./httpVerbs";
import type { GetOptions } from "./transport";

export interface BorrowRequestApi {
  create(
    familyId: string,
    payload: CreateBorrowPayload,
  ): Promise<BorrowRequest>;
  /** `{ fresh: true }` never reuses a read of the list that was already under way. */
  list(familyId: string, opts?: GetOptions): Promise<BorrowRequest[]>;
  updateStatus(requestId: string, status: BorrowStatus): Promise<BorrowRequest>;
}

/** Bind the three borrow requests to an `ApiClient`'s HTTP verbs. */
export function borrowRequestApi(
  http: Pick<HttpVerbs, "get" | "post" | "patch">,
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
    async list(familyId, opts) {
      const res = await http.get<unknown>(
        `/api/family/${familyId}/borrow`,
        opts,
      );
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
