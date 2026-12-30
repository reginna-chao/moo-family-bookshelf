import { useState } from "react";
import { describe, it, expect, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import type { UpdatePublicShelfBody } from "moo-family-bookshelf-shared/api/types";
import {
  ApiError,
  BoolFlag,
  type BookEntry,
  type PublicShelf,
} from "@/api/client";
import { PublicShareEdit } from "@/components/PublicShareEdit";
import {
  applyUpdate,
  button,
  chooseExpiry,
  holdNext,
  installShelfClock,
  makeBook,
  makeExpiredShelf,
  makeShelf,
  press,
  settle,
  sourceRadio,
  titleInput,
  typeTitle,
} from "./helpers/publicShelfHarness";

/**
 * PublicShareEdit: one shelf's source, books, expiry and link, with the three writes replaced by
 * mocks (no queue, so no gap between writes here — see `PublicShareDialog.writeSync.test.tsx`).
 *
 * Two rules here protect privacy. Sharing every shared book is never sent before the user confirmed
 * it, because the link shows more books at once. And picks that are not shared now are kept when the
 * books are changed: the picker cannot show them, so dropping them would lose them unasked.
 *
 * Every write that fails here is clearly refused. What the screen says about a write of unknown
 * outcome depends on the list hook too, so it is in `PublicShareDialog.recheck.test.tsx`.
 *
 * Fake timers run in every case, so `findBy*` / `waitFor` are forbidden here.
 */

installShelfClock();

const ALL_SHARED = { selectionMode: "all-shared" };

/** A definite refusal with no copy of its own, so the message is the action's 「…失敗」. */
const refused = () => new ApiError("INVALID_PAYLOAD", "refused");

const hiddenBook = (bookId: string) =>
  makeBook(bookId, { isShared: BoolFlag.FALSE });

const explicitShelf = (bookIds: string[]) =>
  makeShelf({ selectionMode: "explicit", bookIds });

interface EditOptions {
  shelf?: PublicShelf;
  books?: BookEntry[];
  canPick?: boolean;
}

/** Render the screen inside a parent that adopts every confirmed update, as the dialog does. */
async function renderEdit({
  shelf = makeShelf(),
  books = [makeBook("b1"), makeBook("b2")],
  canPick = true,
}: EditOptions = {}) {
  let stored = shelf;
  const update = vi.fn(
    async (
      _shelfId: string,
      body: UpdatePublicShelfBody,
    ): Promise<PublicShelf | null> => {
      stored = applyUpdate(stored, body);
      return stored;
    },
  );
  const resetToken = vi.fn(async () => stored);
  const remove = vi.fn(async () => undefined);
  const onBack = vi.fn();
  const onClose = vi.fn();

  function Parent() {
    const [current, setCurrent] = useState(shelf);
    return (
      <PublicShareEdit
        shelf={current}
        inDoubt={false}
        books={books}
        canPick={canPick}
        canProtect
        link="https://pwa.example/public/tok-abc"
        update={async (shelfId, body) => {
          const updated = await update(shelfId, body);
          if (updated) setCurrent(updated);
          return updated;
        }}
        resetToken={resetToken}
        remove={remove}
        onBack={onBack}
        onClose={onClose}
      />
    );
  }
  render(<Parent />);
  await settle();
  const sent = () => update.mock.calls.map(([, body]) => body);
  return { update, resetToken, remove, onBack, onClose, sent };
}

const CONFIRM_ALL =
  "確定改成分享所有已開放的書？這個連結會顯示目前開放的 2 本書，之後新開放的也會自動加入。";

describe("PublicShareEdit · switching to every shared book", () => {
  const twoSharedOneHidden = [makeBook("b1"), makeBook("b2"), hiddenBook("b3")];

  it("sends nothing until the switch is confirmed, then exactly the mode", async () => {
    const { sent } = await renderEdit({
      shelf: explicitShelf(["b1"]),
      books: twoSharedOneHidden,
    });

    fireEvent.click(sourceRadio(/所有已開放的書/));
    await settle(5000);
    expect(screen.getByText(CONFIRM_ALL)).toBeInTheDocument();
    expect(sent()).toEqual([]);

    await press("確定");
    expect(sent()).toEqual([ALL_SHARED]);
    expect(sourceRadio(/所有已開放的書/)).toBeChecked();
    expect(screen.queryByText(CONFIRM_ALL)).not.toBeInTheDocument();
  });

  it.each([
    { way: "取消", leave: () => press("取消") },
    {
      way: "choosing 自選書籍 again",
      leave: async () => {
        fireEvent.click(sourceRadio(/自選書籍/));
        await settle();
      },
    },
  ])("goes back to the picks through $way, sending nothing", async (test) => {
    const { sent } = await renderEdit({
      shelf: explicitShelf(["b1"]),
      books: twoSharedOneHidden,
    });
    fireEvent.click(sourceRadio(/所有已開放的書/));

    await test.leave();

    expect(screen.queryByText(CONFIRM_ALL)).not.toBeInTheDocument();
    expect(sourceRadio(/自選書籍/)).toBeChecked();
    expect(screen.getByText("已選 1 本")).toBeInTheDocument();
    expect(sent()).toEqual([]);
  });

  it("sends nothing when the user goes back without confirming", async () => {
    const { sent, onBack } = await renderEdit({
      shelf: explicitShelf(["b1"]),
      books: twoSharedOneHidden,
    });
    fireEvent.click(sourceRadio(/所有已開放的書/));

    await press("返回書單列表");

    expect(onBack).toHaveBeenCalledTimes(1);
    expect(sent()).toEqual([]);
  });

  it("keeps the picks and says why when the switch is refused", async () => {
    const { update } = await renderEdit({
      shelf: explicitShelf(["b1"]),
      books: twoSharedOneHidden,
    });
    update.mockRejectedValueOnce(refused());
    fireEvent.click(sourceRadio(/所有已開放的書/));
    await press("確定");

    expect(screen.getByRole("alert")).toHaveTextContent("儲存失敗");
    expect(sourceRadio(/自選書籍/)).toBeChecked();
    expect(screen.getByText("已選 1 本")).toBeInTheDocument();
  });
});

/** The edit screen of a hand-picked shelf whose switch to every shared book was just refused. */
async function refuseSwitch() {
  const view = await renderEdit({ shelf: explicitShelf(["b1"]) });
  view.update.mockRejectedValueOnce(refused());
  fireEvent.click(sourceRadio(/所有已開放的書/));
  await press("確定");
  return view;
}

describe("PublicShareEdit · a refused action and an unsaved field", () => {
  const SAVE_FAILED = "儲存失敗（變更尚未儲存）";

  async function refuseSwitchAndTitle() {
    const view = await refuseSwitch();
    view.update.mockRejectedValueOnce(refused());
    typeTitle("新標題");
    await settle(1000);
    return view;
  }

  it("shows both messages, and only the action's once the title is saved", async () => {
    await refuseSwitchAndTitle();
    const alerts = screen.getAllByRole("alert");
    expect(alerts).toHaveLength(2);
    expect(within(alerts[0]).getByText("儲存失敗")).toBeInTheDocument();
    expect(within(alerts[1]).getByText(SAVE_FAILED)).toBeInTheDocument();

    await press("重試儲存");

    expect(screen.getAllByRole("alert")).toEqual([alerts[0]]);
    expect(screen.getByText("儲存失敗")).toBeInTheDocument();
  });

  it("clears both on 放棄修改", async () => {
    await refuseSwitchAndTitle();

    await press("放棄修改");

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(titleInput()).toHaveValue(makeShelf().title);
  });

  it("keeps the refused switch's message out of the picker, and there after 取消", async () => {
    await refuseSwitch();

    await press("更換書籍");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    await press("取消");

    expect(screen.getByRole("alert")).toHaveTextContent("儲存失敗");
  });
});

describe("PublicShareEdit · a blank title beside an unsaved expiry", () => {
  it("says only 變更尚未儲存, with both buttons, once the title is filled in again", async () => {
    const { update, sent } = await renderEdit();
    update.mockRejectedValueOnce(refused());
    await chooseExpiry("7");
    typeTitle(" ");
    await settle(1000);
    expect(
      within(screen.getByRole("alert")).getByText(
        "書單名稱不可留白（變更尚未儲存）",
      ),
    ).toBeInTheDocument();

    typeTitle(makeShelf().title);
    await settle(1000);

    // Exact match: the blank-title message contains the same words.
    const notice = within(screen.getByRole("alert"));
    expect(notice.getByText("變更尚未儲存")).toBeInTheDocument();
    expect(notice.getByRole("button", { name: "重試儲存" })).toBeEnabled();
    expect(notice.getByRole("button", { name: "放棄修改" })).toBeEnabled();
    expect(sent()).toEqual([{ expiresDays: 7 }]);
  });
});

describe("PublicShareEdit · switching to hand-picked books", () => {
  it("starts from no book, sends the picks on 確定 and shows them", async () => {
    const { sent } = await renderEdit();

    fireEvent.click(sourceRadio(/自選書籍/));
    await settle();
    expect(button("確定（0 本）")).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox", { name: /書 b2/ }));
    expect(sent()).toEqual([]);
    await press("確定（1 本）");

    expect(sent()).toEqual([{ selectionMode: "explicit", bookIds: ["b2"] }]);
    expect(sourceRadio(/自選書籍/)).toBeChecked();
    expect(screen.getByText("已選 1 本")).toBeInTheDocument();
  });

  it.each(["取消", "返回上一頁"])(
    "changes nothing when the picker is left through %s",
    async (name) => {
      const { sent } = await renderEdit();
      fireEvent.click(sourceRadio(/自選書籍/));
      await settle();
      fireEvent.click(screen.getByRole("checkbox", { name: /書 b2/ }));

      await press(name);

      expect(sent()).toEqual([]);
      expect(sourceRadio(/所有已開放的書/)).toBeChecked();
    },
  );
});

describe("PublicShareEdit · changing the picks", () => {
  // b2 is picked but not shared now, "gone" left the personal shelf. See the header, second paragraph.
  it("keeps a pick that is not shared now, and drops one that left the shelf", async () => {
    const { sent } = await renderEdit({
      shelf: explicitShelf(["b1", "b2", "gone"]),
      books: [makeBook("b1"), hiddenBook("b2"), makeBook("b3")],
    });
    await press("更換書籍");
    expect(screen.queryByRole("checkbox", { name: /書 b2/ })).toBeNull();
    fireEvent.click(screen.getByRole("checkbox", { name: /書 b1/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: /書 b3/ }));
    await press("確定（1 本）");

    expect(sent()).toEqual([
      { selectionMode: "explicit", bookIds: ["b2", "b3"] },
    ]);
    expect(screen.getByText("已選 2 本")).toBeInTheDocument();
  });

  it("counts the picks that are not shared now apart from those shown", async () => {
    await renderEdit({
      shelf: explicitShelf(["b1", "b2", "b3"]),
      books: [makeBook("b1"), hiddenBook("b2"), hiddenBook("b3")],
    });

    expect(screen.getByText("已選 3 本")).toBeInTheDocument();
    expect(
      screen.getByText("其中 2 本已取消開放，公開頁只會顯示 1 本。"),
    ).toBeInTheDocument();
  });

  it.each([
    {
      name: "every pick is not shared now",
      books: [hiddenBook("b1"), hiddenBook("b2")],
      expected:
        "你選的 2 本書都已取消開放，朋友打開連結會看不到任何書。請到「個人書櫃」把書設回「開放」，或按「更換書籍」改選其他書。",
    },
    {
      name: "every pick left the personal shelf",
      books: [makeBook("b9")],
      expected: "你選的書都不在個人書櫃裡了，請重新挑選。",
    },
  ])("warns that the page is empty when $name", async (testCase) => {
    await renderEdit({
      shelf: explicitShelf(["b1", "b2"]),
      books: testCase.books,
    });

    expect(screen.getByText(testCase.expected)).toBeInTheDocument();
    expect(screen.queryByText(/公開頁只會顯示/)).not.toBeInTheDocument();
  });

  it("stays in the picker with the selection when the save is refused", async () => {
    const { update, sent } = await renderEdit({ shelf: explicitShelf(["b1"]) });
    update.mockRejectedValueOnce(
      new ApiError("INVALID_BOOK_SELECTION", "bad selection"),
    );
    await press("更換書籍");
    fireEvent.click(screen.getByRole("checkbox", { name: /書 b2/ }));
    await press("確定（2 本）");

    expect(screen.getByRole("alert")).toHaveTextContent(
      "這些書無法放進書單，請重新挑選",
    );
    expect(screen.getByRole("checkbox", { name: /書 b2/ })).toBeChecked();
    // The same press works once the server accepts it.
    await press("確定（2 本）");
    expect(sent()).toHaveLength(2);
    expect(screen.getByText("已選 2 本")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("does not carry a refused save's message back to the edit screen", async () => {
    const { update } = await renderEdit({ shelf: explicitShelf(["b1"]) });
    update.mockRejectedValueOnce(refused());
    await press("更換書籍");
    fireEvent.click(screen.getByRole("checkbox", { name: /書 b2/ }));
    await press("確定（2 本）");
    expect(screen.getByRole("alert")).toBeInTheDocument();

    await press("取消");

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByText("已選 1 本")).toBeInTheDocument();
  });

  it("says the shelf is gone when it was deleted before the picks were sent", async () => {
    const { update } = await renderEdit({ shelf: explicitShelf(["b1"]) });
    update.mockResolvedValueOnce(null);
    await press("更換書籍");
    await press("確定（1 本）");

    expect(screen.getByRole("alert")).toHaveTextContent(
      "找不到這個公開書櫃，請重新開啟視窗",
    );
  });

  it("closes the window through the X of the picker", async () => {
    const { onClose, sent } = await renderEdit({
      shelf: explicitShelf(["b1"]),
    });
    await press("更換書籍");
    await press("關閉");

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(sent()).toEqual([]);
  });
});

describe("PublicShareEdit · expired shelf", () => {
  it("treats a chosen expiry as a draft: nothing sent, nothing unsaved, free to leave", async () => {
    const { sent, onBack } = await renderEdit({ shelf: makeExpiredShelf() });

    await chooseExpiry("7");
    await settle(5000);
    expect(sent()).toEqual([]);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "重試儲存" })).toBeNull();

    await press("返回書單列表");
    expect(onBack).toHaveBeenCalledTimes(1);
    expect(sent()).toEqual([]);
  });

  it.each([
    { name: "the same expiry as before", pick: null, expiresDays: 30 },
    { name: "a newly chosen expiry", pick: "7", expiresDays: 7 },
    { name: "永久", pick: "null", expiresDays: null },
  ])("sends $name on 重新開放", async ({ pick, expiresDays }) => {
    const { sent } = await renderEdit({ shelf: makeExpiredShelf() });
    if (pick !== null) await chooseExpiry(pick);

    await press("重新開放");

    expect(sent()).toEqual([{ expiresDays }]);
    // Live again: the reopen box is gone and the usual expiry field is back.
    expect(screen.queryByRole("button", { name: "重新開放" })).toBeNull();
    expect(screen.getByLabelText("過期時間")).toHaveValue(String(expiresDays));
    expect(button("關閉公開分享")).toBeInTheDocument();
  });

  it("stays expired and says why when the reopening is refused", async () => {
    const { update } = await renderEdit({ shelf: makeExpiredShelf() });
    update.mockRejectedValueOnce(refused());

    await press("重新開放");

    expect(screen.getByRole("alert")).toHaveTextContent("重新開放失敗");
    expect(button("重新開放")).toBeEnabled();
  });

  it("still saves a new title, without the drafted expiry", async () => {
    const { sent } = await renderEdit({ shelf: makeExpiredShelf() });
    await chooseExpiry("7");
    typeTitle("新標題");
    await settle(1000);

    expect(sent()).toEqual([{ title: "新標題" }]);
  });

  it("offers deletion instead of closing the link, and no way to copy or reset it", async () => {
    const shelf = makeExpiredShelf();
    const { remove } = await renderEdit({ shelf });

    expect(button("複製")).toBeDisabled();
    expect(screen.queryByRole("button", { name: "重設網址" })).toBeNull();
    expect(screen.queryByRole("button", { name: "關閉公開分享" })).toBeNull();
    await press("刪除書單");
    expect(
      screen.getByText(`確定刪除「${shelf.title}」？刪除後就不能再重新開放。`),
    ).toBeInTheDocument();
    expect(remove).not.toHaveBeenCalled();
    await press("確定刪除");
    expect(remove).toHaveBeenCalledWith(shelf.shelfId);
  });

  it("names the action when an expired shelf's deletion is refused", async () => {
    const { remove } = await renderEdit({ shelf: makeExpiredShelf() });
    remove.mockRejectedValueOnce(refused());
    await press("刪除書單");
    await press("確定刪除");

    expect(screen.getByRole("alert")).toHaveTextContent("刪除失敗");
  });
});

describe("PublicShareEdit · while a write is pending", () => {
  it("disables the actions but not 返回, the X, the title or the expiry", async () => {
    const { update } = await renderEdit({ shelf: explicitShelf(["b1"]) });
    const write = holdNext(update);
    await chooseExpiry("7");

    expect(screen.getByRole("status")).toHaveTextContent("儲存中…");
    for (const name of ["更換書籍", "複製", "重設網址", "關閉公開分享"]) {
      expect(button(name)).toBeDisabled();
    }
    expect(sourceRadio(/所有已開放的書/)).toBeDisabled();
    expect(button("返回書單列表")).toBeEnabled();
    expect(button("關閉")).toBeEnabled();
    expect(titleInput()).toBeEnabled();
    expect(screen.getByRole("combobox")).toBeEnabled();

    await write.pass();
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
    expect(button("更換書籍")).toBeEnabled();
  });

  it("does not count a title still in its debounce window as saving", async () => {
    await renderEdit();
    typeTitle("新標題");
    await settle(999);

    expect(screen.getByRole("status")).toBeEmptyDOMElement();
    expect(button("關閉公開分享")).toBeEnabled();
  });

  it("goes back only once however often 返回 is pressed", async () => {
    const { update, onBack } = await renderEdit();
    const write = holdNext(update);
    typeTitle("新標題");
    await press("返回書單列表");
    await press("返回書單列表");
    await write.pass();

    expect(onBack).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledTimes(1);
  });
});

describe("PublicShareEdit · 前往個人書櫃", () => {
  const nothingShared = () => ({
    shelf: explicitShelf(["b1"]),
    books: [hiddenBook("b1")],
  });

  it("saves a waiting title first, then closes the window", async () => {
    const { sent, onClose } = await renderEdit(nothingShared());
    typeTitle("新標題");
    await press("更換書籍");
    expect(screen.getByText("你還沒有開放任何書")).toBeInTheDocument();

    await press("前往個人書櫃");

    expect(sent()).toEqual([{ title: "新標題" }]);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("keeps the window open with the reason when that save is refused", async () => {
    const { update, sent, onClose } = await renderEdit(nothingShared());
    update.mockRejectedValueOnce(refused());
    typeTitle("新標題");
    await press("更換書籍");
    await press("前往個人書櫃");

    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent("儲存失敗");

    await press("前往個人書櫃");
    expect(sent()).toEqual([{ title: "新標題" }, { title: "新標題" }]);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
