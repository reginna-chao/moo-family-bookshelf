/** Structure layer for the owner-side public-shelf replies (`/api/user/:id/public-shelf*`); the text layer
 *  (`./entityText.ts`) runs after it. Why: docs/architecture.md → 伺服器回傳資料的檢查. */

import { normalizeAccessCode } from "../publicShelf/accessCode";
import { safeText } from "./safeText";
import { ApiError } from "./types";
import type { PublicShelf, PublicShelfList } from "./types";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** `null` means 永久, so a missing or unusable expiry must never be read as `null`. */
function isExpiry(value: unknown): value is number | null {
  return value === null || Number.isFinite(value);
}

/** The server writes the two together. One `null` alone would reopen an expired shelf as 永久. */
function isExpiryPair(expiresAt: unknown, expiresDays: unknown): boolean {
  return (
    isExpiry(expiresAt) &&
    isExpiry(expiresDays) &&
    (expiresAt === null) === (expiresDays === null)
  );
}

function invalidReply(): ApiError {
  return new ApiError("INVALID_RESPONSE", "response is not a valid shelf");
}

/** The string ids of a real list; only an `explicit` shelf gets an empty list in place of an unusable one. */
function pickedIds(mode: unknown, bookIds: unknown): string[] | undefined {
  if (Array.isArray(bookIds)) {
    return bookIds.filter((id) => typeof id === "string");
  }
  return mode === "explicit" ? [] : undefined;
}

/** A stored code by the Worker's own standard: usable only when it is already tidy, as the Worker refuses
 *  every visitor otherwise. `""` = there is one but it cannot be read; dropping it would show it as open. */
function readableCode(stored: unknown): string {
  if (typeof stored !== "string") return "";
  return normalizeAccessCode(stored) === stored ? stored : "";
}

function checkPublicShelf(claimed: unknown): PublicShelf {
  if (
    !isRecord(claimed) ||
    !isExpiryPair(claimed.expiresAt, claimed.expiresDays)
  ) {
    throw invalidReply();
  }
  const { bookIds, accessCode, ...shelf } = claimed;
  const mode = shelf.selectionMode;
  const picks = pickedIds(mode, bookIds);
  return {
    ...shelf,
    createdAt: Number.isFinite(shelf.createdAt) ? shelf.createdAt : 0,
    // An absent mode stays absent; an unknown one stays unknown, which shows no book.
    ...(mode !== undefined && { selectionMode: safeText(mode) }),
    ...(picks !== undefined && { bookIds: picks }),
    ...(accessCode !== undefined && { accessCode: readableCode(accessCode) }),
  } as PublicShelf;
}

/**
 * Check `GET /api/user/:id/public-shelf`. Throws `ApiError("INVALID_RESPONSE")`
 * for an unusable list or any unusable shelf in it: leaving one out would hide a
 * public link that is still open.
 */
export function checkPublicShelfList(payload: unknown): PublicShelfList {
  if (!isRecord(payload) || !Array.isArray(payload.shelves)) {
    throw invalidReply();
  }
  return { ...payload, shelves: payload.shelves.map(checkPublicShelf) };
}

/** Check a create / update / reset-token reply; throws `ApiError("INVALID_RESPONSE")` without a usable shelf. */
export function checkPublicShelfResult(payload: unknown): {
  shelf: PublicShelf;
} {
  if (!isRecord(payload)) throw invalidReply();
  return { ...payload, shelf: checkPublicShelf(payload.shelf) };
}
