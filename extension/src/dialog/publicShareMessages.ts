/** 繁體中文 copy for the public-shelf dialog's failures; twin of pwa/src/utils/publicShareMessages.ts.
 *  `ApiError.message` is raw "CODE: english text", so all dialog copy goes through the functions below. */

import {
  WRITE_SERVER_CHANGED_CODE,
  isDefiniteRefusal,
} from "moo-family-bookshelf-shared/publicShelf/pendingEdits";
import { ApiError, AUTH_REFRESH_RATE_LIMITED } from "../api/types";
import { rateLimitedMessage } from "./verificationMessages";

/** Shown for a 404, and when a shelf turned out to be deleted before its edit was sent. */
export const SHELF_NOT_FOUND_MESSAGE = "找不到這個公開書櫃，請重新開啟視窗";

/** For every write that may have been carried out without a usable reply, so it must not say it failed. */
export const OUTCOME_UNKNOWN_MESSAGE =
  "沒有收到伺服器的確認，不確定有沒有成功。請檢查網路，再返回書單列表，內容會重新讀取。";

/** On the list, once it was read again after such a write. */
export const LIST_REREAD_NOTICE =
  "有一次變更沒有收到伺服器的確認，書單已經重新讀取，請看一下內容對不對。";

/** On the list, when it was read before earlier writes were done; the buttons it names are disabled then. */
export const EARLIER_WRITES_NOTICE =
  "之前的變更還在儲存，處理完後列表會自動更新。更新前不能編輯、重新開放或複製連結。";

/** On the list, in place of a card whose reopening was refused, when the shelf is not there any more. */
export function shelfMissingNotice(title: string): string {
  return `找不到「${title}」，可能已經在別的裝置刪除了。`;
}

/** On the list, when 返回 found the edited shelf missing. A lagging server can say so of a shelf that
 *  is still listed, so this names who did not find it and claims no deletion. */
export function lostEditNotice(title: string): string {
  return `伺服器找不到「${title}」，剛才的修改沒有儲存。`;
}

/** Codes of the public-shelf endpoints, and of the client itself, that a user can act on. A `Map` because `code` is
 *  backend-controlled: an object lookup would resolve `"__proto__"` / `"toString"`. */
const CODE_MESSAGES: ReadonlyMap<string, string> = new Map([
  ["INVALID_TITLE", "書單名稱需為 1 至 60 個字"],
  ["INVALID_EXPIRES_DAYS", "過期時間選項無效，請重新選擇"],
  ["INVALID_BOOK_SELECTION", "這些書無法放進書單，請重新挑選"],
  ["INVALID_ACCESS_CODE_ENABLED", "密碼設定無效，請重新開啟視窗再試"],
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
  [
    WRITE_SERVER_CHANGED_CODE,
    "伺服器已更換，這次變更沒有送出。請關閉視窗再重新開啟。",
  ],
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
  if (!(error instanceof ApiError)) return fallback;
  if (error.synthesized && error.code === AUTH_REFRESH_RATE_LIMITED) {
    return error.rawMessage || fallback;
  }
  if (error.code === "RATE_LIMITED") {
    return rateLimitedMessage(error.retryAfter ?? null);
  }
  return CODE_MESSAGES.get(error.code) ?? fallback;
}

/** Copy for a definite refusal of a write; `""` for an unknown outcome, whose copy is `OUTCOME_UNKNOWN_MESSAGE`. */
export function publicShelfRefusalMessage(
  error: unknown,
  fallback: string,
): string {
  return isDefiniteRefusal(error)
    ? publicShelfErrorMessage(error, fallback)
    : "";
}

/** Standalone wording for the "your value is not on the server" notice. */
export const UNSAVED_NOTICE = "變更尚未儲存";

/** Appended to an update failure so the divergence is stated, not implied. */
const UNSAVED_SUFFIX = `（${UNSAVED_NOTICE}）`;

/** Refusal copy for the title / expiry writes, which leave the UI diverged. Copy that is a full
 *  sentence of its own already says what to do, so it gets no suffix. */
export function publicShelfSaveErrorMessage(error: unknown): string {
  const message = publicShelfRefusalMessage(error, "儲存失敗");
  if (message === "" || message.endsWith("。")) return message;
  return `${message}${UNSAVED_SUFFIX}`;
}

/** Copy for a refused edit; `actionFailed` = the fallback copy of a button press, absent for a title / expiry save. */
export function publicShelfEditErrorMessage(
  error: unknown,
  actionFailed?: string,
): string {
  return actionFailed === undefined
    ? publicShelfSaveErrorMessage(error)
    : publicShelfRefusalMessage(error, actionFailed);
}

/**
 * Client-side rejection of a blank title. Sending it would spend one unit of
 * the per-userId write ceiling just to collect a 400.
 */
export const BLANK_TITLE_MESSAGE = `書單名稱不可留白${UNSAVED_SUFFIX}`;
