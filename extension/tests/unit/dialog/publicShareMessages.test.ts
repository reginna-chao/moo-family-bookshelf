import { describe, it, expect } from "vitest";
import { WriteTimeoutError } from "moo-family-bookshelf-shared/async/serialWriteQueue";
import { ApiError, AUTH_REFRESH_RATE_LIMITED } from "@/api/types";
import {
  EARLIER_WRITES_NOTICE,
  LIST_REREAD_NOTICE,
  lostEditNotice,
  OUTCOME_UNKNOWN_MESSAGE,
  publicShelfEditErrorMessage,
  publicShelfErrorMessage,
  publicShelfRefusalMessage,
  publicShelfSaveErrorMessage,
  shelfMissingNotice,
  SHELF_NOT_FOUND_MESSAGE,
  UNSAVED_NOTICE,
  BLANK_TITLE_MESSAGE,
} from "@/dialog/publicShareMessages";

/**
 * COPY PIN (anti-drift). This file is the single place where the literal
 * user-facing public-shelf failure strings are asserted. The component test
 * asserts against the imported builders instead of restating the copy, so a
 * wording change fails HERE — loudly and in exactly one place.
 *
 * Client-synthesized auth-recovery throttle: `RECOVERY_COPY` stands in for its
 * message — the real literal is produced by `buildRateLimitMessage` in
 * `@/api/client` and pinned by the "rate-limited recovery" suite in
 * `tests/unit/client.test.ts`; this file only pins that whatever that builder
 * produced reaches the user untouched. `synthesizedRecoveryError` raises it
 * exactly as `client.ts` does: `synthesized` true, set there by an unforgeable
 * module-private Symbol on the envelope. Only that shape earns the verbatim
 * passthrough — the code alone does not, since any backend can put it in a
 * response body. That is the security half of the rule: `userId`-addressed
 * endpoints can be answered by any backend the user (or an invite's `@host`
 * segment) points the client at, so a code alone is never authority to paint
 * attacker-chosen text into the dialog; see the wire-side pin in
 * `tests/unit/api/publicShelfClient.test.ts`.
 *
 * Prototype-chain keys: `error.code` is backend-controlled — it is a bare cast
 * of backend JSON, and BYO self-hosted backends are in the threat model — so the
 * lookup must never resolve a key through `Object.prototype`. The table used to
 * be an object literal, where `code="__proto__"` returned `Object.prototype`:
 * truthy, so it slipped past `?? fallback`. On the save path that interpolated
 * into the copy as「[object Object]」(the old table rendered
 * 「[object Object]（變更尚未儲存）」); on the four direct paths the object went
 * straight into JSX as a React child, which React rejects outright — a Dialog
 * render crash. `"toString"` likewise returned a function. The `Map` has no
 * inherited keys, so every one of these is simply an unmapped code.
 */

/** Stand-in for `buildRateLimitMessage`'s output (pinned in client.test.ts).
 *  See the file header. */
const RECOVERY_COPY = "登入狀態已失效，請約 2 分鐘後重新開啟書櫃";

/** The throttle as `client.ts` raises it (`synthesized` true) — the only shape that
 *  earns verbatim passthrough; the code alone does not. */
const synthesizedRecoveryError = (message: string, retryAfter?: number) =>
  new ApiError(AUTH_REFRESH_RATE_LIMITED, message, retryAfter, true);

describe("publicShelfErrorMessage", () => {
  it.each([
    ["INVALID_TITLE", "書單名稱需為 1 至 60 個字"],
    ["INVALID_EXPIRES_DAYS", "過期時間選項無效，請重新選擇"],
    ["INVALID_BOOK_SELECTION", "這些書無法放進書單，請重新挑選"],
    ["INVALID_ACCESS_CODE_ENABLED", "密碼設定無效，請重新開啟視窗再試"],
    ["MAX_SHELVES_REACHED", "最多只能有 5 份書單"],
    ["SHELF_NOT_FOUND", "找不到這個公開書櫃，請重新開啟視窗"],
    [
      "PUBLIC_LINK_MISSING",
      "這個連結目前打不開，暫時不能修改。請等一分鐘再試；還是不行的話，按「重設網址」換一個新連結。",
    ],
    ["USER_NOT_FOUND", "請先同步個人書櫃，再啟用公開分享"],
    ["UNAUTHORIZED", "登入狀態已失效，請重新開啟書櫃"],
    ["FORBIDDEN", "沒有權限操作這個公開書櫃"],
    ["NETWORK_ERROR", "連線失敗，請檢查網路後再試"],
    [
      "WRITE_SERVER_CHANGED",
      "伺服器已更換，這次變更沒有送出。請關閉視窗再重新開啟。",
    ],
  ])("maps %s to its 繁體中文 wording", (code, expected) => {
    expect(
      publicShelfErrorMessage(
        new ApiError(code, "english server text"),
        "關閉失敗",
      ),
    ).toBe(expected);
  });

  it.each([
    // [retryAfter, expected] — the wait reaches the user instead of being
    // dropped, and 60s+ flips to the 分/秒 form.
    [0, "嘗試次數過多，請於 0 秒後再試"],
    [45, "嘗試次數過多，請於 45 秒後再試"],
    [90, "嘗試次數過多，請於 1 分 30 秒後再試"],
  ])(
    "renders the RATE_LIMITED countdown for retryAfter=%i",
    (retryAfter, expected) => {
      expect(
        publicShelfErrorMessage(
          new ApiError("RATE_LIMITED", "too many requests", retryAfter),
          "關閉失敗",
        ),
      ).toBe(expected);
    },
  );

  it("falls back to the static RATE_LIMITED wording when the backend sent no retryAfter", () => {
    expect(
      publicShelfErrorMessage(
        new ApiError("RATE_LIMITED", "too many requests"),
        "關閉失敗",
      ),
    ).toBe("嘗試次數過多，請稍後再試");
  });

  it.each([
    ["載入失敗"],
    ["建立失敗"],
    ["儲存失敗"],
    ["重設失敗"],
    ["關閉失敗"],
  ])(
    "falls back to the caller's %s wording for an unmapped code",
    (fallback) => {
      expect(
        publicShelfErrorMessage(
          new ApiError("KV_WRITE_FAILED", "internal server error"),
          fallback,
        ),
      ).toBe(fallback);
    },
  );

  // Backend-controlled codes never resolve through `Object.prototype` (a `Map`).
  // See the header → "Prototype-chain keys".
  it.each([
    ["__proto__"],
    ["toString"],
    ["constructor"],
    ["valueOf"],
    ["hasOwnProperty"],
  ])(
    "falls back for the prototype-chain key %s instead of resolving it through Object.prototype",
    (code) => {
      expect(
        publicShelfErrorMessage(
          new ApiError(code, "english server text"),
          "關閉失敗",
        ),
      ).toBe("關閉失敗");
    },
  );

  it("passes a synthesized AUTH_REFRESH_RATE_LIMITED message through verbatim", () => {
    expect(
      publicShelfErrorMessage(
        synthesizedRecoveryError(RECOVERY_COPY),
        "關閉失敗",
      ),
    ).toBe(RECOVERY_COPY);
  });

  it("does not flatten AUTH_REFRESH_RATE_LIMITED into the generic 429 sentence", () => {
    // A retryAfter on this code must not divert it to the shared back-off copy,
    // which would drop the bespoke「請重新開啟書櫃」guidance.
    const message = publicShelfErrorMessage(
      synthesizedRecoveryError(RECOVERY_COPY, 120),
      "關閉失敗",
    );

    expect(message).toBe(RECOVERY_COPY);
    expect(message).not.toContain("嘗試次數過多");
  });

  it("falls back to the caller's wording when AUTH_REFRESH_RATE_LIMITED carried no message", () => {
    // Marked as client-built, so the passthrough branch IS taken — an empty
    // rawMessage must still not render as a blank error line.
    expect(
      publicShelfErrorMessage(synthesizedRecoveryError(""), "關閉失敗"),
    ).toBe("關閉失敗");
  });

  // The security half: a code alone never earns verbatim passthrough; only the
  // client's own marker does. See the file header.
  it("refuses the verbatim passthrough for an unmarked AUTH_REFRESH_RATE_LIMITED error", () => {
    const message = publicShelfErrorMessage(
      new ApiError(AUTH_REFRESH_RATE_LIMITED, "任意惡意文案"),
      "關閉失敗",
    );

    expect(message).toBe("關閉失敗");
    expect(message).not.toContain("任意惡意文案");
  });

  it("never leaks the raw server English into the returned copy", () => {
    const message = publicShelfErrorMessage(
      new ApiError("KV_WRITE_FAILED", "internal server error"),
      "關閉失敗",
    );

    expect(message).not.toContain("internal server error");
    expect(message).not.toContain("KV_WRITE_FAILED");
  });

  it.each([
    ["a plain Error", new Error("boom")],
    ["a thrown string", "boom"],
    ["undefined", undefined],
    ["null", null],
  ])("falls back for %s (non-ApiError rejections)", (_label, thrown) => {
    expect(publicShelfErrorMessage(thrown, "關閉失敗")).toBe("關閉失敗");
  });
});

/** Writes that may have been carried out: no 「…失敗」 may stand in for them, on any of the write paths. */
const UNKNOWN_OUTCOMES = [
  { name: "a write timeout", error: new WriteTimeoutError() },
  { name: "a lost connection", error: new ApiError("NETWORK_ERROR", "boom") },
  { name: "a 5xx", error: new ApiError("KV_WRITE_FAILED", "boom") },
  { name: "a prototype-chain key", error: new ApiError("__proto__", "boom") },
  { name: "a plain Error", error: new Error("boom") },
];

describe("publicShelfRefusalMessage", () => {
  it.each([
    { code: "MAX_SHELVES_REACHED", expected: "最多只能有 5 份書單" },
    { code: "INVALID_PAYLOAD", expected: "建立失敗" },
  ])("gives the reason of a $code refusal", ({ code, expected }) => {
    expect(
      publicShelfRefusalMessage(new ApiError(code, "refused"), "建立失敗"),
    ).toBe(expected);
  });

  it.each(UNKNOWN_OUTCOMES)("is empty for $name", ({ error }) => {
    expect(publicShelfRefusalMessage(error, "建立失敗")).toBe("");
  });
});

describe("publicShelfEditErrorMessage", () => {
  const refused = new ApiError("INVALID_PAYLOAD", "refused");

  it("names a refused button press, and says a refused save is not stored", () => {
    expect(publicShelfEditErrorMessage(refused, "重新開放失敗")).toBe(
      "重新開放失敗",
    );
    expect(publicShelfEditErrorMessage(refused)).toBe(
      "儲存失敗（變更尚未儲存）",
    );
  });
});

describe("publicShelfSaveErrorMessage", () => {
  it("states the divergence alongside the mapped reason", () => {
    expect(
      publicShelfSaveErrorMessage(new ApiError("INVALID_TITLE", "bad title")),
    ).toBe("書單名稱需為 1 至 60 個字（變更尚未儲存）");
  });

  it("adds no suffix to the copy for PUBLIC_LINK_MISSING, a full sentence that says what to do", () => {
    expect(
      publicShelfSaveErrorMessage(
        new ApiError("PUBLIC_LINK_MISSING", "snapshot missing"),
      ),
    ).toBe(
      "這個連結目前打不開，暫時不能修改。請等一分鐘再試；還是不行的話，按「重設網址」換一個新連結。",
    );
  });

  it("adds no suffix to the copy for WRITE_SERVER_CHANGED, which says it was not sent", () => {
    expect(
      publicShelfSaveErrorMessage(
        new ApiError("WRITE_SERVER_CHANGED", "not sent"),
      ),
    ).toBe("伺服器已更換，這次變更沒有送出。請關閉視窗再重新開啟。");
  });

  it("states the divergence alongside the rate-limit countdown", () => {
    expect(
      publicShelfSaveErrorMessage(
        new ApiError("RATE_LIMITED", "too many requests", 90),
      ),
    ).toBe("嘗試次數過多，請於 1 分 30 秒後再試（變更尚未儲存）");
  });

  it("uses the 儲存失敗 fallback for a refusal without copy of its own", () => {
    expect(
      publicShelfSaveErrorMessage(new ApiError("INVALID_PAYLOAD", "refused")),
    ).toBe("儲存失敗（變更尚未儲存）");
  });

  // 變更尚未儲存 may be untrue then.
  it.each(UNKNOWN_OUTCOMES)("is empty for $name", ({ error }) => {
    expect(publicShelfSaveErrorMessage(error)).toBe("");
  });

  it("keeps the verbatim auth-recovery copy and still states the divergence", () => {
    expect(
      publicShelfSaveErrorMessage(synthesizedRecoveryError(RECOVERY_COPY)),
    ).toBe(`${RECOVERY_COPY}（${UNSAVED_NOTICE}）`);
  });

  // The save path is where this error is most often rendered, so the marker
  // requirement has to hold here too — not just in the bare message mapper.
  it("does not render an unmarked AUTH_REFRESH_RATE_LIMITED message on the save path", () => {
    const message = publicShelfSaveErrorMessage(
      new ApiError(AUTH_REFRESH_RATE_LIMITED, "任意惡意文案"),
    );

    expect(message).toBe(`儲存失敗（${UNSAVED_NOTICE}）`);
    expect(message).not.toContain("任意惡意文案");
  });
});

describe("standalone notices", () => {
  it("pins the unsaved-notice wording", () => {
    expect(UNSAVED_NOTICE).toBe("變更尚未儲存");
  });

  it("pins the client-side blank-title rejection wording", () => {
    expect(BLANK_TITLE_MESSAGE).toBe("書單名稱不可留白（變更尚未儲存）");
  });

  it("pins the copy for a shelf deleted before its edit was sent", () => {
    expect(SHELF_NOT_FOUND_MESSAGE).toBe("找不到這個公開書櫃，請重新開啟視窗");
  });

  it("pins the copy for a write of unknown outcome, and for the list read again after it", () => {
    expect(OUTCOME_UNKNOWN_MESSAGE).toBe(
      "沒有收到伺服器的確認，不確定有沒有成功。請檢查網路，再返回書單列表，內容會重新讀取。",
    );
    expect(LIST_REREAD_NOTICE).toBe(
      "有一次變更沒有收到伺服器的確認，書單已經重新讀取，請看一下內容對不對。",
    );
  });

  it("pins the copy for a list read before earlier writes were done", () => {
    expect(EARLIER_WRITES_NOTICE).toBe(
      "之前的變更還在儲存，處理完後列表會自動更新。更新前不能編輯、重新開放或複製連結。",
    );
  });

  it("names the shelf in both notices about a missing one", () => {
    expect(shelfMissingNotice("甲")).toBe(
      "找不到「甲」，可能已經在別的裝置刪除了。",
    );
    expect(lostEditNotice("甲")).toBe(
      "伺服器找不到「甲」，剛才的修改沒有儲存。",
    );
  });
});
