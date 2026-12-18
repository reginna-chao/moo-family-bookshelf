/** Copy of the settings-page 「通知」 section. The notification texts themselves live in
 *  `pwa/public/sw.js`, which cannot import this module. */

export const SECTION_TITLE = "通知";

export const SWITCH_LABEL = "借閱通知";

export const HINT = "家人想借你的書，或你的借閱申請有結果時，會通知你";

export const LOADING = "讀取中…";

export const NEEDS_INSTALL =
  "iPhone、iPad 要先把墨家書櫃加入主畫面，再從主畫面開啟，才能收到通知";

export const UNSUPPORTED = "這個瀏覽器不支援通知";

export const DENIED = "通知權限已關閉，請到瀏覽器或系統設定重新開啟";

export const LOAD_FAILED = "無法讀取通知設定，請稍後再試";

export const ENABLE_FAILED = "無法開啟通知，請稍後再試";

export const DISABLE_FAILED = "無法關閉通知，請稍後再試";
