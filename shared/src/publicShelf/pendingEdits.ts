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

/** The codes the update route refuses with, none leaving anything stored (a 401 from the account-deletion
 *  guard wipes it). The last is the Extension's own: a 401 whose token refresh is on cooldown. */
const REFUSAL_CODES: ReadonlySet<string> = new Set([
  "INVALID_USER_ID",
  "INVALID_SHELF_ID",
  "INVALID_JSON",
  "INVALID_PAYLOAD",
  "INVALID_TITLE",
  "INVALID_EXPIRES_DAYS",
  "INVALID_BOOK_SELECTION",
  "UNAUTHORIZED",
  ACCOUNT_DELETED_ERROR_CODE,
  "FORBIDDEN",
  "NOT_FOUND",
  "SHELF_NOT_FOUND",
  "PUBLIC_LINK_MISSING",
  "PAYLOAD_TOO_LARGE",
  "RATE_LIMITED",
  "AUTH_REFRESH_RATE_LIMITED",
]);

/**
 * Whether a failed shelf update certainly stored nothing. Anything not known to
 * be a refusal (a timeout, a lost or unreadable reply, a 5xx, an unknown code)
 * is `false`: the server may hold the new value.
 */
export function isDefiniteRefusal(error: unknown): boolean {
  return error instanceof ApiError && REFUSAL_CODES.has(error.code);
}

/** How one edit ended. */
export interface EditResult {
  /** `gone` = the shelf was deleted first, so nothing was sent. */
  outcome: "saved" | "failed" | "gone";
  /** User-facing reason, or `""`. */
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
