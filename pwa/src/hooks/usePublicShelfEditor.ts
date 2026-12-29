import { useEffect, useRef, useState } from "react";
import type { UpdatePublicShelfBody } from "moo-family-bookshelf-shared/api/types";
import {
  confirmedDraft,
  unsavedFields,
  type PublicShelfDraft,
} from "moo-family-bookshelf-shared/publicShelf/diff";
import type { PublicShelfEditor } from "moo-family-bookshelf-shared/publicShelf/editor";
import {
  PendingEdits,
  blockingFailure,
  isDefiniteRefusal,
  isEditLost,
  isShelfMissing,
  type EditResult,
} from "moo-family-bookshelf-shared/publicShelf/pendingEdits";
import type { PublicShelf } from "@/api/client";
import { useIsMounted } from "@/hooks/useIsMounted";
import {
  BLANK_TITLE_MESSAGE,
  SHELF_NOT_FOUND_MESSAGE,
  publicShelfEditErrorMessage,
} from "@/utils/publicShareMessages";
import type { PublicShelfListControls } from "@/hooks/usePublicShelfList";
// Twin: extension/src/dialog/usePublicShelfEditor.ts — keep identical; parity-tested (.claude/rules/frontend.md → Extension ↔ PWA twins).

/** Debounce window for the title input's write-through. */
const TITLE_SYNC_DELAY_MS = 1000;

export interface UsePublicShelfEditorParams {
  shelf: PublicShelf;
  update: PublicShelfListControls["update"];
}

/**
 * One shelf's edits. A failed write keeps the user's value and reports it as
 * unsaved until `retrySave` sends it or `discard` drops it; a save that may have
 * reached the server stays unsaved until a reply confirms the field, and has no
 * message here (`inDoubt` of the list hook). A gone shelf has nothing unsaved.
 * All the rules: docs/architecture.md → 公開書櫃設定的寫入.
 */
export function usePublicShelfEditor({
  shelf,
  update,
}: UsePublicShelfEditorParams): PublicShelfEditor {
  const { title, expiresDays } = shelf;
  const [draft, setDraft] = useState<PublicShelfDraft>({ title, expiresDays });
  const [actionError, setActionError] = useState("");
  const [saveError, setSaveError] = useState("");
  const [titleQueued, setTitleQueued] = useState(false);
  const [inFlight, setInFlight] = useState(0);

  // For code that runs after an await or a timer, where a render's own values are out of date.
  const latest = useRef({ shelf, draft });
  const pending = useRef(new PendingEdits());
  const titleTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const isMounted = useIsMounted();

  useEffect(() => {
    if (shelf === latest.current.shelf) return;
    // A reply to another write (重設網址) carries the server's values too.
    const settled = confirmedDraft(latest.current.draft, {}, shelf);
    latest.current = { shelf, draft: settled };
    setDraft(settled);
    if (!unsavedFields(shelf, settled, Date.now())) setSaveError("");
  }, [shelf]);
  useEffect(() => () => clearTimeout(titleTimer.current), []);

  /** What the shared rules compare. */
  const current = () =>
    [latest.current.shelf, latest.current.draft, Date.now()] as const;
  const unsaved = () => unsavedFields(...current());
  const unsent = () => pending.current.unsent(...current());

  function changeDraft(change: Partial<PublicShelfDraft>) {
    latest.current.draft = { ...latest.current.draft, ...change };
    setDraft(latest.current.draft);
    const isSaved = unsaved() === null;
    const isBlank = latest.current.draft.title.trim() === "";
    setSaveError((shown) =>
      isSaved || (shown === BLANK_TITLE_MESSAGE && !isBlank) ? "" : shown,
    );
  }

  /** A save's message says 變更尚未儲存, so it is shown only while that is true. */
  function showFailure({ message, isAction }: EditResult) {
    if (isAction) setActionError(message);
    else if (unsaved() !== null) setSaveError(message);
  }

  function cancelTitleTimer() {
    clearTimeout(titleTimer.current);
    setTitleQueued(false);
  }

  /** `actionFailed` is the fallback copy of a button press, for which a shelf that is gone is a failure. */
  async function runWrite(
    body: UpdatePublicShelfBody,
    actionFailed?: string,
  ): Promise<EditResult> {
    const isAction = actionFailed !== undefined;
    const result: EditResult = { outcome: "failed", message: "", isAction };
    let updated: PublicShelf | null = null;
    try {
      updated = await update(shelf.shelfId, body);
      result.outcome = updated ? "saved" : "gone";
    } catch (e) {
      if (isShelfMissing(e)) result.outcome = "gone";
      else result.message = publicShelfEditErrorMessage(e, actionFailed);
      if (!isAction && isMounted() && !isDefiniteRefusal(e)) {
        const { unconfirmed } = latest.current.draft;
        changeDraft({ unconfirmed: { ...unconfirmed, ...body } });
      }
    }
    if (!isMounted()) return result;
    if (updated) {
      latest.current.shelf = updated;
      changeDraft(confirmedDraft(latest.current.draft, body, updated));
    }
    if (result.outcome === "gone") changeDraft({ gone: true });
    if (result.outcome === "failed") showFailure(result);
    return result;
  }

  /** Every write starts here; a blank title stops here, a certain 400 that would still spend one write. */
  async function send(body: UpdatePublicShelfBody, actionFailed?: string) {
    if (body.title?.trim() === "") {
      setSaveError(BLANK_TITLE_MESSAGE);
      return "failed";
    }
    if (actionFailed) setActionError("");
    const answer = pending.current.track(body, runWrite(body, actionFailed));
    setInFlight(pending.current.count);
    const { outcome } = await answer;
    if (isMounted()) setInFlight(pending.current.count);
    return outcome;
  }

  /** Send what the server does not hold; "saved" when there is nothing to send. */
  async function saveUnsaved(): Promise<EditResult["outcome"]> {
    cancelTitleTimer();
    const body = unsaved();
    return body ? send(body) : "saved";
  }

  return {
    title: draft.title,
    expiresDays: draft.expiresDays,
    actionError: draft.gone ? SHELF_NOT_FOUND_MESSAGE : actionError,
    saveError,
    syncing: inFlight > 0,
    hasUnsavedChanges:
      !titleQueued &&
      inFlight === 0 &&
      unsavedFields(shelf, draft, Date.now()) !== null,
    setTitle: (value) => {
      changeDraft({ title: value });
      setTitleQueued(true);
      clearTimeout(titleTimer.current);
      titleTimer.current = setTimeout(() => {
        setTitleQueued(false);
        // Only the title goes out: echoing the expiry back would extend the shelf's lifetime.
        const { title: typed } = unsent();
        if (typed !== undefined) void send({ title: typed });
      }, TITLE_SYNC_DELAY_MS);
    },
    setExpiresDays: (value) => {
      changeDraft({ expiresDays: value });
      if (unsent().expiresDays !== undefined) void send({ expiresDays: value });
    },
    retrySave: async () => void (await saveUnsaved()),
    clearActionError: () => setActionError(""),
    discard: () => {
      const { shelf: stored } = latest.current;
      changeDraft({ title: stored.title, expiresDays: stored.expiresDays });
      setActionError("");
      // Only unconfirmed fields are left; sending the stored values makes the screen true.
      void saveUnsaved();
    },
    flush: async (onLostEdit) => {
      cancelTitleTimer();
      const wasGone = latest.current.draft.gone;
      const waitedFor = await pending.current.settled();
      if (!isMounted()) return false;
      const failure = blockingFailure(waitedFor, unsaved() !== null);
      if (failure) {
        showFailure(failure);
        return false;
      }
      await saveUnsaved();
      if (!wasGone && isEditLost(waitedFor, ...current())) onLostEdit?.();
      return unsaved() === null;
    },
    reopen: async () =>
      (await send({ expiresDays: draft.expiresDays }, "重新開放失敗")) ===
      "saved",
    saveSelection: async (selection) =>
      (await send(selection, "儲存失敗")) === "saved",
  };
}
