/** The public-shelf calls of `ApiClient` (owner side), split out of `client.ts` for its line ceiling; the
 *  client keeps its method names and delegates here. Must not import `./client`: the client imports it. */

import {
  checkPublicShelfList,
  checkPublicShelfResult,
} from "moo-family-bookshelf-shared/api/publicShelfValidation";
import {
  sanitizePublicShelfListText,
  sanitizePublicShelfResultText,
} from "moo-family-bookshelf-shared/api/entityText";
import type { GetOptions } from "moo-family-bookshelf-shared/api/inflightGets";
import type {
  ApiResponse,
  CreatePublicShelfBody,
  PublicShelf,
  PublicShelfList,
  UpdatePublicShelfBody,
} from "moo-family-bookshelf-shared/api/types";

/** The HTTP verbs of the `ApiClient` these requests are sent through. */
export interface PublicShelfVerbs {
  get<T>(path: string, opts?: GetOptions): Promise<ApiResponse<T>>;
  post<T>(path: string, body?: unknown): Promise<ApiResponse<T>>;
  put<T>(path: string, body?: unknown): Promise<ApiResponse<T>>;
  del<T>(path: string): Promise<ApiResponse<T>>;
}

/** The client's own envelope readers: `unwrap` marks client-synthesized errors. */
export interface PublicShelfEnvelope {
  unwrap: <T>(res: ApiResponse<T>) => T;
  unwrapVoid: (res: ApiResponse<unknown>) => void;
}

export interface PublicShelfApi {
  /** Never answers with a read that was already under way: that one may predate a write. */
  list(userId: string): Promise<PublicShelfList>;
  create(
    userId: string,
    body: CreatePublicShelfBody,
  ): Promise<{ shelf: PublicShelf }>;
  update(
    userId: string,
    shelfId: string,
    body: UpdatePublicShelfBody,
  ): Promise<{ shelf: PublicShelf }>;
  resetToken(userId: string, shelfId: string): Promise<{ shelf: PublicShelf }>;
  /** Revoke a public shelf; throws `ApiError` on refusal, and the caller MUST NOT then report the link
   *  closed (the snapshot stays readable until this succeeds). */
  remove(userId: string, shelfId: string): Promise<void>;
}

/** Bind the five public-shelf requests to an `ApiClient`'s HTTP verbs and envelope readers. */
export function publicShelfApi(
  http: PublicShelfVerbs,
  { unwrap, unwrapVoid }: PublicShelfEnvelope,
): PublicShelfApi {
  return {
    async list(userId) {
      const res = await http.get<unknown>(`/api/user/${userId}/public-shelf`, {
        fresh: true,
      });
      return sanitizePublicShelfListText(checkPublicShelfList(unwrap(res)));
    },
    async create(userId, body) {
      const res = await http.post<unknown>(
        `/api/user/${userId}/public-shelf`,
        body,
      );
      return sanitizePublicShelfResultText(checkPublicShelfResult(unwrap(res)));
    },
    async update(userId, shelfId, body) {
      const res = await http.put<unknown>(
        `/api/user/${userId}/public-shelf/${shelfId}`,
        body,
      );
      return sanitizePublicShelfResultText(checkPublicShelfResult(unwrap(res)));
    },
    async resetToken(userId, shelfId) {
      const res = await http.post<unknown>(
        `/api/user/${userId}/public-shelf/${shelfId}/reset-token`,
      );
      return sanitizePublicShelfResultText(checkPublicShelfResult(unwrap(res)));
    },
    async remove(userId, shelfId) {
      unwrapVoid(await http.del(`/api/user/${userId}/public-shelf/${shelfId}`));
    },
  };
}
