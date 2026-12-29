import { useCallback, useEffect, useRef, useState } from "react";
import type {
  CreatePublicShelfBody,
  UpdatePublicShelfBody,
} from "moo-family-bookshelf-shared/api/types";
import {
  newestFirst,
  readMaxShelves,
} from "moo-family-bookshelf-shared/publicShelf/shelfList";
import { publicShelfWriteQueue } from "moo-family-bookshelf-shared/publicShelf/writeQueue";
import {
  ApiError,
  type ApiClient,
  type BookEntry,
  type PublicShelf,
} from "@/api/client";
import { publicShelfErrorMessage } from "@/utils/publicShareMessages";
// Twin: extension/src/dialog/usePublicShelfList.ts — keep identical; parity-tested (.claude/rules/frontend.md → Extension ↔ PWA twins).

/** Longest wait, before the first read, for writes a closed window left queued. */
const EARLIER_WRITES_WAIT_MS = 5000;

export interface UsePublicShelfListParams {
  userId: string;
  apiClient: ApiClient;
}

interface ShelfListState {
  status: "loading" | "ready" | "error";
  /** Newest first. */
  shelves: PublicShelf[];
  books: BookEntry[];
  maxShelves: number;
  /** False on a server that predates book selection, which must never be sent a selection. */
  canPick: boolean;
  /** Load failures only; a failed write rejects to its caller. */
  errorMsg: string;
}

export interface PublicShelfListControls extends ShelfListState {
  reload: () => void;
  create: (body: CreatePublicShelfBody) => Promise<PublicShelf>;
  /** `null` = the shelf was deleted before this write's turn, so nothing was sent. */
  update: (
    shelfId: string,
    body: UpdatePublicShelfBody,
  ) => Promise<PublicShelf | null>;
  resetToken: (shelfId: string) => Promise<PublicShelf>;
  remove: (shelfId: string) => Promise<void>;
}

const LOADING: ShelfListState = {
  status: "loading",
  shelves: [],
  books: [],
  maxShelves: 1,
  canPick: false,
  errorMsg: "",
};

/** Both reads, or a throw: `getPersonalBooks` reports a failure as `{ error }`, never as no books. */
async function readShelfList(
  apiClient: ApiClient,
  userId: string,
): Promise<ShelfListState> {
  const [list, booksReply] = await Promise.all([
    apiClient.listPublicShelves(userId),
    apiClient.getPersonalBooks(userId),
  ]);
  const { data, error } = booksReply;
  if (error) throw new ApiError(error.code, error.message, error.retryAfter);
  if (data === undefined) throw new ApiError("EMPTY_RESPONSE", "no books data");

  const maxShelves = readMaxShelves(list.maxShelves);
  return {
    status: "ready",
    shelves: newestFirst(list.shelves),
    // `null` is an account that has not saved a book list yet.
    books: (data as typeof data | null)?.books ?? [],
    maxShelves: maxShelves ?? 1,
    canPick: maxShelves !== null,
    errorMsg: "",
  };
}

/**
 * The account's public shelves and the books they can show, plus every write.
 *
 * All four writes go through the page's one `publicShelfWriteQueue` and reject
 * to the caller on failure; the list only changes on a confirmed reply. A write
 * already queued is still sent after the window closes, and then sets no state
 * (docs/architecture.md → 公開書櫃設定的寫入).
 */
export function usePublicShelfList({
  userId,
  apiClient,
}: UsePublicShelfListParams): PublicShelfListControls {
  const [state, setState] = useState<ShelfListState>(LOADING);
  /** The load whose replies may set state; `null` once unmounted or the account changed. */
  const sessionRef = useRef<symbol | null>(null);
  /** Shelves whose deletion the server confirmed; shelf ids are unique across accounts. */
  const removedIdsRef = useRef(new Set<string>());

  const load = useCallback(async () => {
    const session = Symbol("public-shelf-list");
    sessionRef.current = session;
    setState(LOADING);
    await publicShelfWriteQueue.idle(EARLIER_WRITES_WAIT_MS);
    if (sessionRef.current !== session) return;
    try {
      const loaded = await readShelfList(apiClient, userId);
      if (sessionRef.current === session) setState(loaded);
    } catch (e) {
      if (sessionRef.current !== session) return;
      const errorMsg = publicShelfErrorMessage(e, "載入失敗");
      setState({ ...LOADING, status: "error", errorMsg });
    }
  }, [userId, apiClient]);

  useEffect(() => {
    void load();
    return () => {
      sessionRef.current = null;
    };
  }, [load]);

  /** Queue one write, then show its confirmed result unless this window is gone by then. */
  const write = useCallback(
    async <T>(
      send: () => Promise<T>,
      apply: (shelves: PublicShelf[], result: T) => PublicShelf[],
    ): Promise<T> => {
      const session = sessionRef.current;
      const result = await publicShelfWriteQueue.enqueue(async () => ({
        value: await send(),
      }));
      if (result === null) throw new Error("the write queue is closed");
      if (session !== null && sessionRef.current === session) {
        setState((prev) => ({
          ...prev,
          shelves: newestFirst(apply(prev.shelves, result.value)),
        }));
      }
      return result.value;
    },
    [],
  );

  const create = useCallback(
    (body: CreatePublicShelfBody) =>
      write(
        async () => (await apiClient.createPublicShelf(userId, body)).shelf,
        (shelves, created) => [created, ...shelves],
      ),
    [userId, apiClient, write],
  );

  const update = useCallback(
    (shelfId: string, body: UpdatePublicShelfBody) =>
      write<PublicShelf | null>(async () => {
        // Checked when its turn comes: the shelf may have been deleted while this waited.
        if (removedIdsRef.current.has(shelfId)) return null;
        return (await apiClient.updatePublicShelf(userId, shelfId, body)).shelf;
      }, replaceShelf),
    [userId, apiClient, write],
  );

  const resetToken = useCallback(
    (shelfId: string) =>
      write(
        async () =>
          (await apiClient.resetPublicShelfToken(userId, shelfId)).shelf,
        replaceShelf,
      ),
    [userId, apiClient, write],
  );

  const remove = useCallback(
    (shelfId: string) =>
      write(
        async () => {
          await apiClient.deletePublicShelf(userId, shelfId);
          // Recorded inside the queued write, so the next one in line already sees it.
          removedIdsRef.current.add(shelfId);
        },
        (shelves) => shelves.filter((s) => s.shelfId !== shelfId),
      ),
    [userId, apiClient, write],
  );

  return { ...state, reload: load, create, update, resetToken, remove };
}

function replaceShelf(
  shelves: PublicShelf[],
  updated: PublicShelf | null,
): PublicShelf[] {
  if (updated === null) return shelves;
  return shelves.map((s) => (s.shelfId === updated.shelfId ? updated : s));
}
