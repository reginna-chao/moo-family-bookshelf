/** Copy for borrowing or marking several books at once, shared so both apps read alike. SECURITY: a
 *  server value reaches it only as an error code. See docs/architecture.md → 借閱失敗文案只接受錯誤代碼. */

import type { BatchSkipReason } from "../familyShelf/batchActions";
import { FAMILY_PREF_BATCH_TOTAL_MAX } from "../familyShelf/prefLimits";
import { BORROW_MAX_PENDING_PER_BORROWER } from "./limits";
import {
  BORROW_FAILURE_FALLBACK_TEXT,
  buildBorrowFailureText,
} from "./messages";

/** The server predates the batch route and answered 404 `NOT_FOUND`. */
export const BORROW_BATCH_UNSUPPORTED_TEXT =
  "目前的伺服器還不支援一次申請多本，請逐本申請。";

/** Shown after a batch in which at least one request was created. */
export function borrowBatchSentText(created: number, rejected: number): string {
  if (rejected > 0) {
    return `已送出 ${created} 本借閱申請，${rejected} 本無法申請。`;
  }
  return `已送出 ${created} 本借閱申請。`;
}

/** Shown when nothing was created: the reason when every book shares it, else the generic failure. */
export function borrowBatchAllRejectedText(codes: readonly string[]): string {
  const [first] = codes;
  if (codes.every((code) => code === first)) {
    return buildBorrowFailureText(first);
  }
  return BORROW_FAILURE_FALLBACK_TEXT;
}

/** Why a ticked book is not sent, shown beside its title. */
export const BATCH_SKIP_REASON_TEXT: ReadonlyMap<BatchSkipReason, string> =
  new Map([
    ["own", "自己的書"],
    ["pending", "已在申請中"],
    ["unavailable", "無法借閱"],
  ]);

/** Why the ticked books cannot be requested together; `remaining` is how many more still can. */
export function borrowLimitReasonText(remaining: number): string {
  if (remaining > 0) {
    return `最多 ${BORROW_MAX_PENDING_PER_BORROWER} 筆待處理，還能申請 ${remaining} 本`;
  }
  return `待處理的申請已達 ${BORROW_MAX_PENDING_PER_BORROWER} 筆上限`;
}

/** None of the ticked books can be requested. */
export const BATCH_NONE_BORROWABLE_TEXT = "選取的書都無法申請借閱";

/** The server refused every book because a request for it is already waiting. */
export const BATCH_ALL_PENDING_TEXT = "選取的書都已在申請中。";

/** The action would push hidden + favorites past what one save can carry. */
export const PREF_CAP_TEXT = `加入後隱藏和最愛合計會超過 ${FAMILY_PREF_BATCH_TOTAL_MAX} 本，請減少選取的書。`;
