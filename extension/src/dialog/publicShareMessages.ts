/** 繁體中文 copy for the public-shelf dialog's failures; twin of pwa/src/utils/publicShareMessages.ts.
 *  `ApiError.message` is raw "CODE: english text", so all dialog copy goes through `publicShelfErrorMessage`. */

import { WriteTimeoutError } from "moo-family-bookshelf-shared/async/serialWriteQueue";
import { ApiError, AUTH_REFRESH_RATE_LIMITED } from "../api/types";
import { rateLimitedMessage } from "./verificationMessages";

/** Shown for a 404, and when a shelf turned out to be deleted before its edit was sent. */
export const SHELF_NOT_FOUND_MESSAGE = "找不到這個公開書櫃，請重新開啟視窗";

/** No reply in time: the write may have been stored, so this must not say it failed. */
const WRITE_TIMEOUT_MESSAGE = "不確定有沒有存成功，請重新開啟視窗確認。";

/** Codes the public-shelf endpoints return that a user can act on. A `Map` because `code` is
 *  backend-controlled: an object lookup would resolve `"__proto__"` / `"toString"`. */
const CODE_MESSAGES: ReadonlyMap<string, string> = new Map([
  ["INVALID_TITLE", "書單名稱需為 1 至 60 個字"],
  ["INVALID_EXPIRES_DAYS", "過期時間選項無效，請重新選擇"],
  ["INVALID_BOOK_SELECTION", "這些書無法放進書單，請重新挑選"],
  ["MAX_SHELVES_REACHED", "最多只能有 5 份書單"],
  ["SHELF_NOT_FOUND", SHELF_NOT_FOUND_MESSAGE],
  [
    "PUBLIC_LINK_MISSING",
    "這個連結目前打不開，暫時不能修改。請等一分鐘再試；還是不行的話，按「重設網址」換一個新連結。",
  ],
  ["USER_NOT_FOUND", "請先同步個人書櫃，再啟用公開分享"],
  ["UNAUTHORIZED", "登入狀態已失效，請重新開啟書櫃"],
  ["FORBIDDEN", "沒有權限操作這個公開書櫃"],
  ["NETWORK_ERROR", "連線失敗，請檢查網路後再試"],
]);

/**
 * Map a thrown value to user-facing 繁體中文.
 *
 * 429 reuses the shared back-off copy so the wait (`retryAfter`, whole seconds)
 * reaches the user instead of being dropped; unrecognized failures fall back to
 * the caller's action-specific wording (e.g.「關閉失敗」).
 *
 * The client-synthesized auth-recovery throttle is the one code whose message is
 * already user-facing 繁體中文 — it names an action this module cannot infer
 * (「請重新開啟書櫃」) and carries its own cooldown estimate, so it passes
 * through untouched instead of being flattened into the generic sentence.
 * That passthrough demands `synthesized` as well as the code: the flag is set
 * only by the client's own symbol marker, which no response body can forge, so
 * a BYO backend cannot borrow the code to render arbitrary text in the dialog.
 */
export function publicShelfErrorMessage(
  error: unknown,
  fallback: string,
): string {
  if (error instanceof WriteTimeoutError) return WRITE_TIMEOUT_MESSAGE;
  if (!(error instanceof ApiError)) return fallback;
  if (error.synthesized && error.code === AUTH_REFRESH_RATE_LIMITED) {
    return error.rawMessage || fallback;
  }
  if (error.code === "RATE_LIMITED") {
    return rateLimitedMessage(error.retryAfter ?? null);
  }
  return CODE_MESSAGES.get(error.code) ?? fallback;
}

/** Standalone wording for the "your value is not on the server" notice. */
export const UNSAVED_NOTICE = "變更尚未儲存";

/** Appended to an update failure so the divergence is stated, not implied. */
const UNSAVED_SUFFIX = `（${UNSAVED_NOTICE}）`;

/** Failure copy for the title / expiry writes, which leave the UI diverged. Copy that is a full
 *  sentence of its own already says what to do, so it gets no suffix. */
export function publicShelfSaveErrorMessage(error: unknown): string {
  const message = publicShelfErrorMessage(error, "儲存失敗");
  return message.endsWith("。") ? message : `${message}${UNSAVED_SUFFIX}`;
}

/** Copy for a refused edit; `actionFailed` = the fallback copy of a button press, absent for a title / expiry save. */
export function publicShelfEditErrorMessage(
  error: unknown,
  actionFailed?: string,
): string {
  return actionFailed === undefined
    ? publicShelfSaveErrorMessage(error)
    : publicShelfErrorMessage(error, actionFailed);
}

/**
 * Client-side rejection of a blank title. Sending it would spend one unit of
 * the per-userId write ceiling just to collect a 400.
 */
export const BLANK_TITLE_MESSAGE = `書單名稱不可留白${UNSAVED_SUFFIX}`;
