import { describe, it, expect } from "vitest";
import {
  BATCH_ALL_PENDING_TEXT,
  BATCH_NONE_BORROWABLE_TEXT,
  BATCH_SKIP_REASON_TEXT,
  BORROW_BATCH_UNSUPPORTED_TEXT,
  borrowBatchAllRejectedText,
  borrowBatchSentText,
  borrowLimitReasonText,
  PREF_CAP_TEXT,
} from "moo-family-bookshelf-shared/borrow/batchMessages";
import {
  BORROW_FAILURE_FALLBACK_TEXT,
  buildBorrowFailureText,
} from "moo-family-bookshelf-shared/borrow/messages";

/**
 * Copy of the family-shelf multi-select, shared by both apps. This is the one place its sentences are
 * spelled out (`.claude/rules/test.md` → Anti-Drift); every other suite asserts through the exports.
 * The single-borrow failure sentences are pinned in `borrowMessages.test.ts`.
 */

describe("fixed sentences", () => {
  it.each([
    [
      BORROW_BATCH_UNSUPPORTED_TEXT,
      "目前的伺服器還不支援一次申請多本，請逐本申請。",
    ],
    [BATCH_NONE_BORROWABLE_TEXT, "選取的書都無法申請借閱"],
    [BATCH_ALL_PENDING_TEXT, "選取的書都已在申請中。"],
    [PREF_CAP_TEXT, "加入後隱藏和最愛合計會超過 2500 本，請減少選取的書。"],
  ])("reads %s", (actual, expected) => {
    expect(actual).toBe(expected);
  });

  it("names each reason a ticked book is not sent", () => {
    expect([...BATCH_SKIP_REASON_TEXT]).toEqual([
      ["own", "自己的書"],
      ["pending", "已在申請中"],
      ["unavailable", "無法借閱"],
    ]);
  });
});

describe("borrowBatchSentText", () => {
  it.each([
    { created: 3, rejected: 0, text: "已送出 3 本借閱申請。" },
    {
      created: 2,
      rejected: 1,
      text: "已送出 2 本借閱申請，1 本無法申請。",
    },
  ])("$created created, $rejected rejected", ({ created, rejected, text }) => {
    expect(borrowBatchSentText(created, rejected)).toBe(text);
  });
});

describe("borrowLimitReasonText", () => {
  it.each([
    { remaining: 5, text: "最多 20 筆待處理，還能申請 5 本" },
    { remaining: 0, text: "待處理的申請已達 20 筆上限" },
  ])("$remaining left", ({ remaining, text }) => {
    expect(borrowLimitReasonText(remaining)).toBe(text);
  });
});

describe("borrowBatchAllRejectedText", () => {
  it("gives the reason every book shares", () => {
    const shared = borrowBatchAllRejectedText([
      "LENDING_DISABLED",
      "LENDING_DISABLED",
    ]);

    expect(shared).toBe(buildBorrowFailureText("LENDING_DISABLED"));
    expect(shared).not.toBe(BORROW_FAILURE_FALLBACK_TEXT);
  });

  it.each([
    {
      name: "the reasons differ",
      codes: ["LENDING_DISABLED", "INVALID_OWNER"],
    },
    { name: "no book was named", codes: [] },
    // The code comes from the server: only a known one may pick a sentence.
    { name: "the shared code is unknown", codes: ["<b>x</b>", "<b>x</b>"] },
    { name: "the shared code is a prototype key", codes: ["__proto__"] },
  ])("gives the generic failure when $name", ({ codes }) => {
    expect(borrowBatchAllRejectedText(codes)).toBe(
      BORROW_FAILURE_FALLBACK_TEXT,
    );
  });
});
