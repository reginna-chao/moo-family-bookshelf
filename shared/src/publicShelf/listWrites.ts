/** The four writes of the public-shelf dialog's list hook, declared once for both twins: which request each
 *  one sends, and what its confirmed reply does to the list. */

import type {
  CreatePublicShelfBody,
  PublicShelf,
  UpdatePublicShelfBody,
} from "../api/types";

type ShelfReply = Promise<{ shelf: PublicShelf }>;

/** The four requests, as each app's `ApiClient` offers them. */
export interface PublicShelfWriteClient {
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

/** Bind the four writes to an account. A confirmed deletion adds its id to `removedIds`. */
export function publicShelfWrites(
  client: PublicShelfWriteClient,
  userId: string,
  write: WriteShelf,
  removedIds: Set<string>,
): PublicShelfWrites {
  return {
    create: (body) =>
      write(
        null,
        async () => (await client.createPublicShelf(userId, body)).shelf,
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
