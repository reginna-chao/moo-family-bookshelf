/** What each app's `usePublicShelfEditor` hands its edit screen, declared once for both twins. */

import type { UpdatePublicShelfBody } from "../api/types";
import type { PublicShelfSnapshot } from "./diff";

export interface PublicShelfEditor extends PublicShelfSnapshot {
  /** Why the last `saveAction` or reopening was refused; stays until the next one or `discard`. Once the
   *  shelf turned out to be gone it says so. An unknown outcome is not here: the list hook has it. */
  actionError: string;
  /** Why a title or expiry was refused; empty again once nothing is unsaved. */
  saveError: string;
  /** A write is queued or on the wire; a title still inside its debounce window does not count. */
  syncing: boolean;
  hasUnsavedChanges: boolean;
  setTitle: (value: string) => void;
  setExpiresDays: (value: number | null) => void;
  retrySave: () => Promise<void>;
  /** For a refused action the user then gave up on. */
  clearActionError: () => void;
  /** Back to the stored title and expiry; an unconfirmed field is sent, as only that makes it true. */
  discard: () => void;
  /** Settle everything before leaving; `false` = stay. `onLostEdit` runs when only this found the shelf
   *  missing and an edit was lost with it. */
  flush: (onLostEdit?: () => void) => Promise<boolean>;
  reopen: () => Promise<boolean>;
  /** Save a choice made by a press: which books to show, or whether visitors need an access code. */
  saveAction: (body: UpdatePublicShelfBody) => Promise<boolean>;
}
