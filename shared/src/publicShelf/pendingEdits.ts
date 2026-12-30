/** One shelf's edits on their way to the server, and what a failed one means for leaving the edit
 *  screen (docs/architecture.md → 公開書櫃設定的寫入). Structural types, so no app type is imported. */

import { ACCOUNT_DELETED_ERROR_CODE } from "../api/accountDeleted";
import { ApiError } from "../api/types";
import {
  unsavedFields,
  type PublicShelfDraft,
  type PublicShelfSnapshot,
  type PublicShelfUpdate,
} from "./diff";

/** `ApiError.code` of a write that was never sent, because the client had moved to another server by its
 *  turn. Client-side only: no server returns it. */
export const WRITE_SERVER_CHANGED_CODE = "WRITE_SERVER_CHANGED";

/** The codes the four write routes refuse with, none leaving anything stored (a 401 from the account-deletion
 *  guard wipes it). The last two are made by the client; `AUTH_REFRESH_…` = a 401 with its refresh on cooldown. */
const REFUSAL_CODES: ReadonlySet<string> = new Set([
  "INVALID_USER_ID",
  "INVALID_SHELF_ID",
  "INVALID_JSON",
  "INVALID_PAYLOAD",
  "INVALID_TITLE",
  "INVALID_EXPIRES_DAYS",
  "INVALID_BOOK_SELECTION",
  "INVALID_ACCESS_CODE_ENABLED",
  "UNAUTHORIZED",
  ACCOUNT_DELETED_ERROR_CODE,
  "FORBIDDEN",
  "NOT_FOUND",
  "SHELF_NOT_FOUND",
  "PUBLIC_LINK_MISSING",
  "MAX_SHELVES_REACHED",
  "USER_NOT_FOUND",
  "PAYLOAD_TOO_LARGE",
  "RATE_LIMITED",
  "AUTH_REFRESH_RATE_LIMITED",
  WRITE_SERVER_CHANGED_CODE,
]);

/**
 * Whether a failed shelf write certainly stored nothing. Anything not known to
 * be a refusal (a timeout, a lost or unreadable reply, a 5xx, an unknown code)
 * is `false`: the server may have carried it out.
 */
export function isDefiniteRefusal(error: unknown): boolean {
  return error instanceof ApiError && REFUSAL_CODES.has(error.code);
}

/** Whether a write was refused because the server holds no such shelf (any more). */
export function isShelfMissing(error: unknown): boolean {
  return error instanceof ApiError && error.code === "SHELF_NOT_FOUND";
}

/** How one edit ended. */
export interface EditResult {
  /** `gone` = the shelf no longer exists, so there is nothing left to save. */
  outcome: "saved" | "failed" | "gone";
  /** Why it was refused; `""` when it was not, or when the outcome is unknown. */
  message: string;
  /** A button press (source, picks, reopening); otherwise a title / expiry save. */
  isAction: boolean;
}

/** The edits that were sent and not answered yet. */
export class PendingEdits {
  private readonly answers = new Set<Promise<EditResult>>();
  private fields: PublicShelfUpdate = {};

  get count(): number {
    return this.answers.size;
  }

  /** Remember an edit until `answer` settles; a failure is a result, so `answer` must never reject. */
  async track(
    edit: PublicShelfUpdate,
    answer: Promise<EditResult>,
  ): Promise<EditResult> {
    this.answers.add(answer);
    this.fields = { ...this.fields, ...edit };
    const result = await answer;
    this.answers.delete(answer);
    if (this.answers.size === 0) this.fields = {};
    return result;
  }

  /** The title / expiry saves to send now, taking the edits still on their way as stored. */
  unsent(
    stored: PublicShelfSnapshot & { expiresAt: number | null },
    draft: PublicShelfDraft,
    now: number,
  ): PublicShelfUpdate {
    const { title, expiresDays } = this.fields;
    const unconfirmed = { ...draft.unconfirmed };
    if (title !== undefined) delete unconfirmed.title;
    if (expiresDays !== undefined) delete unconfirmed.expiresDays;
    const expected = { ...stored, ...this.fields };
    return unsavedFields(expected, { ...draft, unconfirmed }, now) ?? {};
  }

  /** The results of the edits pending now, oldest first, once all of them are answered. */
  settled(): Promise<EditResult[]> {
    return Promise.all(this.answers);
  }
}

/** Whether a missing shelf cost the user an edit: a button press it refused, or a title / expiry that
 *  differs from the stored one. One the server may hold after all is for the list hook's `inDoubt`. */
export function isEditLost(
  results: readonly EditResult[],
  stored: PublicShelfSnapshot & { expiresAt: number | null },
  draft: PublicShelfDraft,
  now: number,
): boolean {
  if (!draft.gone) return false;
  if (results.some((r) => r.isAction && r.outcome === "gone")) return true;
  const edited = { ...draft, gone: false, unconfirmed: undefined };
  return unsavedFields(stored, edited, now) !== null;
}

/** The first failure that keeps the user on the edit screen. A failed title / expiry save stops mattering
 *  once nothing is unsaved; a refused button press always matters. */
export function blockingFailure(
  results: readonly EditResult[],
  hasUnsaved: boolean,
): EditResult | undefined {
  return results.find(
    ({ outcome, isAction }) => outcome === "failed" && (isAction || hasUnsaved),
  );
}
