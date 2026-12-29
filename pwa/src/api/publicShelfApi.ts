/** The public-shelf calls of `ApiClient` (owner side), split out of `client.ts` for its line ceiling; the
 *  client keeps its method names and delegates here. Must not import `./client`: the client imports it. */

import { assertHexId } from "moo-family-bookshelf-shared/api/hexId";
import {
  checkPublicShelfList,
  checkPublicShelfResult,
} from "moo-family-bookshelf-shared/api/publicShelfValidation";
import {
  sanitizePublicShelfListText,
  sanitizePublicShelfResultText,
} from "moo-family-bookshelf-shared/api/entityText";
import type {
  CreatePublicShelfBody,
  PublicShelf,
  PublicShelfList,
  UpdatePublicShelfBody,
} from "moo-family-bookshelf-shared/api/types";
import { unwrap, unwrapVoid } from "./envelopeHelpers";
import type { HttpVerbs } from "./httpVerbs";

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

/** Bind the five public-shelf requests to an `ApiClient`'s HTTP verbs. */
export function publicShelfApi(
  http: Pick<HttpVerbs, "get" | "post" | "put" | "del">,
): PublicShelfApi {
  return {
    async list(userId) {
      assertHexId(userId, "userId");
      const res = await http.get<unknown>(`/api/user/${userId}/public-shelf`, {
        fresh: true,
      });
      return sanitizePublicShelfListText(checkPublicShelfList(unwrap(res)));
    },
    async create(userId, body) {
      assertHexId(userId, "userId");
      const res = await http.post<unknown>(
        `/api/user/${userId}/public-shelf`,
        body,
      );
      return sanitizePublicShelfResultText(checkPublicShelfResult(unwrap(res)));
    },
    async update(userId, shelfId, body) {
      assertHexId(userId, "userId");
      const res = await http.put<unknown>(
        `/api/user/${userId}/public-shelf/${shelfId}`,
        body,
      );
      return sanitizePublicShelfResultText(checkPublicShelfResult(unwrap(res)));
    },
    async resetToken(userId, shelfId) {
      assertHexId(userId, "userId");
      const res = await http.post<unknown>(
        `/api/user/${userId}/public-shelf/${shelfId}/reset-token`,
      );
      return sanitizePublicShelfResultText(checkPublicShelfResult(unwrap(res)));
    },
    async remove(userId, shelfId) {
      assertHexId(userId, "userId");
      unwrapVoid(await http.del(`/api/user/${userId}/public-shelf/${shelfId}`));
    },
  };
}
