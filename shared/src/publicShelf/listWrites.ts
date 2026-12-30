/** The four writes of the public-shelf dialog's list hook, declared once for both twins: which request each
 *  one sends, and what its confirmed reply does to the list. */

import {
  ApiError,
  BoolFlag,
  type CreatePublicShelfBody,
  type PublicShelf,
  type UpdatePublicShelfBody,
} from "../api/types";
import { WRITE_SERVER_CHANGED_CODE } from "./pendingEdits";

type ShelfReply = Promise<{ shelf: PublicShelf }>;

/** The four requests and the server they go to, as each app's `ApiClient` offers them. */
export interface PublicShelfWriteClient {
  getEndpoint(): string;
  createPublicShelf(userId: string, body: CreatePublicShelfBody): ShelfReply;
  updatePublicShelf(
    userId: string,
    shelfId: string,
    body: UpdatePublicShelfBody,
  ): ShelfReply;
  resetPublicShelfToken(userId: string, shelfId: string): ShelfReply;
  deletePublicShelf(userId: string, shelfId: string): Promise<void>;
}

/** Sends one write in its turn and applies its reply to the list; `shelfId` is `null` for a creation. */
export type WriteShelf = <T>(
  shelfId: string | null,
  send: () => Promise<T>,
  apply: (shelves: PublicShelf[], result: T) => PublicShelf[],
) => Promise<T>;

export interface PublicShelfWrites {
  create: (body: CreatePublicShelfBody) => Promise<PublicShelf>;
  /** `null` = the shelf was deleted before this write's turn, so nothing was sent. */
  update: (
    shelfId: string,
    body: UpdatePublicShelfBody,
  ) => Promise<PublicShelf | null>;
  resetToken: (shelfId: string) => Promise<PublicShelf>;
  remove: (shelfId: string) => Promise<void>;
}

function replaceShelf(
  shelves: PublicShelf[],
  updated: PublicShelf | null,
): PublicShelf[] {
  if (updated === null) return shelves;
  return shelves.map((s) => (s.shelfId === updated.shelfId ? updated : s));
}

/** `ApiError.code` of a creation that asked for an access code and got a shelf without one. Client-side
 *  only, and deliberately not a refusal: the shelf exists, so the outcome counts as unknown. */
const ACCESS_CODE_NOT_SET_CODE = "ACCESS_CODE_NOT_SET";

/** Send a creation. A server rolled back to a version without access codes ignores the flag; reporting
 *  success would leave the owner believing the link is protected. */
async function createShelf(
  client: PublicShelfWriteClient,
  userId: string,
  body: CreatePublicShelfBody,
): Promise<PublicShelf> {
  const { shelf } = await client.createPublicShelf(userId, body);
  if (body.accessCodeEnabled === BoolFlag.TRUE && !shelf.accessCode) {
    throw new ApiError(ACCESS_CODE_NOT_SET_CODE, "created without a code");
  }
  return shelf;
}

/**
 * Bind the four writes to an account and to the server `client` is on now. A
 * write whose turn comes once the client is on another server is not sent and
 * rejects with `WRITE_SERVER_CHANGED_CODE`. A confirmed deletion adds its id to
 * `removedIds`.
 */
export function publicShelfWrites(
  client: PublicShelfWriteClient,
  userId: string,
  writeInTurn: WriteShelf,
  removedIds: Set<string>,
): PublicShelfWrites {
  const endpoint = client.getEndpoint();
  const write: WriteShelf = (shelfId, send, apply) =>
    writeInTurn(
      shelfId,
      async () => {
        // The client reads its endpoint as it sends, so nothing may be awaited between this and `send`.
        if (client.getEndpoint() !== endpoint) {
          throw new ApiError(WRITE_SERVER_CHANGED_CODE, "not sent");
        }
        return send();
      },
      apply,
    );

  return {
    create: (body) =>
      write(
        null,
        () => createShelf(client, userId, body),
        (shelves, created) => [created, ...shelves],
      ),
    update: (shelfId, body) =>
      write<PublicShelf | null>(
        shelfId,
        async () => {
          // Checked when its turn comes: the shelf may have been deleted while this waited.
          if (removedIds.has(shelfId)) return null;
          return (await client.updatePublicShelf(userId, shelfId, body)).shelf;
        },
        replaceShelf,
      ),
    resetToken: (shelfId) =>
      write(
        shelfId,
        async () => (await client.resetPublicShelfToken(userId, shelfId)).shelf,
        replaceShelf,
      ),
    remove: (shelfId) =>
      write(
        shelfId,
        async () => {
          await client.deletePublicShelf(userId, shelfId);
          // Recorded inside the queued write, so the next one in line already sees it.
          removedIds.add(shelfId);
        },
        (shelves) => shelves.filter((s) => s.shelfId !== shelfId),
      ),
  };
}
