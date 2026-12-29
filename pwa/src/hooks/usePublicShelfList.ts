import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  LOADING_LIST,
  NO_ISSUES,
  readPublicShelfList,
  withDoubt,
  withoutRefusal,
  type PublicShelfIssues,
  type PublicShelfListState,
} from "moo-family-bookshelf-shared/publicShelf/listState";
import {
  publicShelfWrites,
  type PublicShelfWrites,
} from "moo-family-bookshelf-shared/publicShelf/listWrites";
import {
  isDefiniteRefusal,
  isShelfMissing,
} from "moo-family-bookshelf-shared/publicShelf/pendingEdits";
import { newestFirst } from "moo-family-bookshelf-shared/publicShelf/shelfList";
import {
  publicShelfWriteQueue,
  sendInTurn,
} from "moo-family-bookshelf-shared/publicShelf/writeQueue";
import type { ApiClient, PublicShelf } from "@/api/client";
import {
  publicShelfErrorMessage,
  publicShelfRefusalMessage,
} from "@/utils/publicShareMessages";
// Twin: extension/src/dialog/usePublicShelfList.ts — keep identical; parity-tested (.claude/rules/frontend.md → Extension ↔ PWA twins).

/** Longest wait, before a read, for writes still queued, such as those a closed window left. */
const EARLIER_WRITES_WAIT_MS = 5000;

export interface UsePublicShelfListParams {
  userId: string;
  apiClient: ApiClient;
}

export interface PublicShelfListControls
  extends PublicShelfListState, PublicShelfIssues, PublicShelfWrites {
  reload: () => void;
  /** Only for a list that was read again since: what is dismissed is no longer in doubt. */
  dismissIssues: () => void;
  /** The edit screen was left with an edit lost, as this shelf turned out to be missing. Ignored while
   *  the shelf is in doubt: the server may hold that edit, and `inDoubt` has its own notice. */
  noteLostEdit: (shelf: PublicShelf) => void;
  /** From a card. Never rejects: the outcome is in the list, `inDoubt` or `refusedReopens`. */
  reopen: (shelf: PublicShelf) => Promise<void>;
}

/**
 * The account's public shelves and the books they can show, plus every write.
 *
 * All four writes go through the page's one `publicShelfWriteQueue` and reject
 * to the caller on failure; the list only changes on a confirmed reply, and is
 * `outdated` once a write may have changed the server without one. A write
 * already queued is still sent after the window closes, and then sets no state
 * (docs/architecture.md → 公開書櫃設定的寫入).
 */
export function usePublicShelfList({
  userId,
  apiClient,
}: UsePublicShelfListParams): PublicShelfListControls {
  const [state, setState] = useState(LOADING_LIST);
  const [issues, setIssues] = useState(NO_ISSUES);
  /** The account whose replies may set state; `null` once unmounted, another symbol once it changed. */
  const sessionRef = useRef<symbol | null>(null);
  /** Counts what made the list outdated, so a read can tell that it began too early. */
  const outdatedCountRef = useRef(0);
  /** Shelves whose deletion the server confirmed; shelf ids are unique across accounts. */
  const removedIdsRef = useRef(new Set<string>());

  const markOutdated = useCallback(() => {
    outdatedCountRef.current += 1;
    setState((prev) => ({ ...prev, outdated: true }));
  }, []);

  const load = useCallback(async () => {
    const session = sessionRef.current;
    setState(LOADING_LIST);
    const settled = await publicShelfWriteQueue.idle(EARLIER_WRITES_WAIT_MS);
    if (session === null || sessionRef.current !== session) return;
    if (!settled) {
      void publicShelfWriteQueue.idle().then(() => {
        if (sessionRef.current === session) markOutdated();
      });
    }
    const countAtStart = outdatedCountRef.current;
    try {
      const data = await readPublicShelfList(apiClient, userId);
      if (sessionRef.current !== session) return;
      setState({
        ...LOADING_LIST,
        ...data,
        status: "ready",
        // A read that lagged behind must not bring a deleted shelf back.
        shelves: data.shelves.filter(
          (s) => !removedIdsRef.current.has(s.shelfId),
        ),
        outdated: outdatedCountRef.current !== countAtStart,
        savingEarlier: !settled,
      });
    } catch (e) {
      if (sessionRef.current !== session) return;
      const errorMsg = publicShelfErrorMessage(e, "載入失敗");
      setState({ ...LOADING_LIST, status: "error", errorMsg });
    }
  }, [userId, apiClient, markOutdated]);

  useEffect(() => {
    sessionRef.current = Symbol("public-shelf-list");
    void load();
    return () => {
      sessionRef.current = null;
      setIssues(NO_ISSUES);
    };
  }, [load]);

  /** Queue one write, then show its confirmed result or note what its failure means for the list, unless
   *  this window is gone by then. `shelfId` is `null` for a creation. */
  const write = useCallback(
    async <T>(
      shelfId: string | null,
      send: () => Promise<T>,
      apply: (shelves: PublicShelf[], result: T) => PublicShelf[],
    ): Promise<T> => {
      const session = sessionRef.current;
      const isCurrent = () =>
        session !== null && sessionRef.current === session;
      try {
        const result = await sendInTurn(send);
        if (isCurrent()) {
          setState((prev) => ({
            ...prev,
            shelves: newestFirst(apply(prev.shelves, result)),
          }));
          // A second creation says nothing about whether the first one worked.
          if (shelfId !== null) setIssues((p) => withDoubt(p, shelfId, false));
          if (shelfId !== null && removedIdsRef.current.has(shelfId)) {
            // Deleted here, so its card must not be missed as if it were deleted elsewhere.
            setIssues((prev) => withoutRefusal(prev, shelfId));
          }
        }
        return result;
      } catch (e) {
        const isUnknown = !isDefiniteRefusal(e);
        if (isCurrent() && (isUnknown || isShelfMissing(e))) markOutdated();
        if (isCurrent() && isUnknown) {
          setIssues((prev) => withDoubt(prev, shelfId, true));
        }
        throw e;
      }
    },
    [markOutdated],
  );

  const writes = useMemo(
    () => publicShelfWrites(apiClient, userId, write, removedIdsRef.current),
    [userId, apiClient, write],
  );

  const reopen = async ({ shelfId, title, expiresDays }: PublicShelf) => {
    const session = sessionRef.current;
    const listed = new Set(state.shelves.map((s) => s.shelfId));
    listed.delete(shelfId);
    // Another card keeps its refusal; everything else on the list was seen by now.
    setIssues((prev) => ({
      ...NO_ISSUES,
      refusedReopens: prev.refusedReopens.filter((r) => listed.has(r.shelfId)),
    }));
    let message = "";
    try {
      await writes.update(shelfId, { expiresDays });
    } catch (e) {
      message = publicShelfRefusalMessage(e, "重新開放失敗");
    }
    if (sessionRef.current !== session) return;
    setIssues((prev) => {
      const others = withoutRefusal(prev, shelfId);
      if (!message) return others;
      const refused = { shelfId, title, message };
      return { ...others, refusedReopens: [...others.refusedReopens, refused] };
    });
  };

  return {
    ...state,
    ...issues,
    ...writes,
    reopen,
    reload: load,
    noteLostEdit: ({ shelfId, title }) =>
      setIssues((prev) =>
        prev.inDoubt.includes(shelfId) ? prev : { ...prev, lostEditOf: title },
      ),
    dismissIssues: () => setIssues(NO_ISSUES),
  };
}
