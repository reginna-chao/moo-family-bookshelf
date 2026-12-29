/** What each app's `usePublicShelfEditor` hands its edit screen, declared once for both twins. */

import type { PublicShelfSelection } from "../api/types";
import type { PublicShelfSnapshot } from "./diff";

export interface PublicShelfEditor extends PublicShelfSnapshot {
  /** Why the last source switch, picks or reopening failed; stays until the next one or `discard`. */
  actionError: string;
  /** Why a title or expiry could not be saved; empty again once nothing is unsaved. */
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
  flush: () => Promise<boolean>;
  reopen: () => Promise<boolean>;
  saveSelection: (selection: PublicShelfSelection) => Promise<boolean>;
}
