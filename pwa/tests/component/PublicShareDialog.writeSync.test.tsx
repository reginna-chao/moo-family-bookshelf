import { describe, it, expect } from "vitest";
import "@testing-library/jest-dom/vitest";
import { fireEvent, screen, within } from "@testing-library/react";
import { ApiError } from "@/api/client";
import {
  EARLIER_WRITES_NOTICE,
  LIST_REREAD_NOTICE,
  publicShelfSaveErrorMessage,
  UNSAVED_NOTICE,
} from "@/utils/publicShareMessages";
import {
  button,
  cardOf,
  chooseExpiry,
  createShelfServer,
  holdNext,
  installShelfClock,
  makeExpiredShelf,
  makeShelf,
  openDialog,
  openEdit,
  press,
  settle,
  sourceRadio,
  titleInput,
  typeTitle,
  USER_ID,
  WRITE_GAP_MS,
} from "./helpers/publicShelfHarness";

/**
 * PublicShareDialog write sequencing, against the production write queue (rules:
 * `docs/architecture.md` → 公開書櫃設定的寫入).
 *
 * Every shelf of an account lives in one KV value that is read, changed and written back whole, so two
 * writes at once lose one of them, and KV takes one write per second per key: one write at a time, the
 * next at least 1.1 s after the previous reply. The queue belongs to the page, not to the dialog — a
 * deletion the user confirmed is sent even when the window is closed first, and a window opened again
 * waits for it (5 s at most) before reading the list. After 5 s it reads anyway, says so, and reads
 * once more when the queue is done (all the endings: `PublicShareDialog.recheck.test.tsx`).
 *
 * Fake timers run in every case, so `findBy*` / `waitFor` are forbidden here. `settle()` flushes
 * effects and replies, `settle(ms)` also lets time pass; `installShelfClock` runs the queue dry
 * between cases.
 *
 * 返回 saves first and leaves only when the server holds everything: a title still in its 1 s window is
 * sent at once, a write on the wire is waited for, a title or expiry refused earlier is sent again.
 */

installShelfClock();

/** Zero-width space: survives `trim()`, so only the server can strip it. */
const ZWSP = "\u200b";

const TITLE = "小明 的公開書櫃";

const limited = () => new ApiError("RATE_LIMITED", "too many requests", 45);

/** Open the edit screen of the only shelf. */
async function openOnlyShelf() {
  const server = createShelfServer({ shelves: [makeShelf()] });
  const view = await openDialog(server);
  await openEdit(TITLE);
  /** The bodies of every update sent so far. */
  const sent = () => server.updatePublicShelf.mock.calls.map((call) => call[2]);
  return { server, sent, ...view };
}

/** Neither a failure nor the unsaved notice is on screen. */
function expectNoNotice() {
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "重試儲存" })).toBeNull();
  expect(screen.queryAllByText(new RegExp(UNSAVED_NOTICE))).toHaveLength(0);
}

function expectOnEditScreen() {
  expect(screen.getByRole("heading", { name: "編輯書單" })).toBeInTheDocument();
}

function expectOnListScreen() {
  expect(
    screen.getByRole("heading", { name: "公開書櫃分享" }),
  ).toBeInTheDocument();
}

describe("PublicShareDialog · title and expiry edits that overlap", () => {
  // Queue and wire are independent states: an expiry write finishing must not
  // report a title edit that is still waiting out its debounce as unsaved.
  it("stays quiet when an expiry write completes while a title edit is still queued", async () => {
    const { sent } = await openOnlyShelf();

    typeTitle("新標題");
    await chooseExpiry("7");
    expect(sent()).toEqual([{ expiresDays: 7 }]);
    expectNoNotice();

    // The queued title write then runs on its own schedule, still silently.
    await settle(1000);
    expectNoNotice();
    await settle(WRITE_GAP_MS - 1000);
    expect(sent()).toEqual([{ expiresDays: 7 }, { title: "新標題" }]);
    expect(titleInput()).toHaveValue("新標題");
    expectNoNotice();
  });

  it("drops a queued title write when the shelf was deleted during the debounce", async () => {
    const { sent } = await openOnlyShelf();

    typeTitle("新標題");
    await press("關閉公開分享");
    await press("確定關閉");
    expect(screen.getByText("還沒有分享書單")).toBeInTheDocument();

    await settle(1000 + WRITE_GAP_MS);
    expect(sent()).toEqual([]);
    expectNoNotice();
  });

  // The title joins the queue behind the deletion; by its turn there is nothing left to write to, and
  // a red 找不到這個公開書櫃 over a successful deletion would be noise.
  it("sends nothing for a title queued behind a deletion that succeeds", async () => {
    const { server, sent } = await openOnlyShelf();
    const deletion = holdNext(server.deletePublicShelf);
    typeTitle("新標題");
    await press("關閉公開分享");
    await press("確定關閉");
    await settle(1000);

    await deletion.pass();
    await settle(WRITE_GAP_MS);

    expect(sent()).toEqual([]);
    expect(screen.getByText("還沒有分享書單")).toBeInTheDocument();
    expectNoNotice();
  });

  // Counter-case: the shelf is still there when the deletion was refused.
  it("sends a title queued behind a deletion that was refused", async () => {
    const { server, sent } = await openOnlyShelf();
    const deletion = holdNext(server.deletePublicShelf);
    typeTitle("新標題");
    await press("關閉公開分享");
    await press("確定關閉");
    await settle(1000);

    await deletion.fail(limited());
    await settle(WRITE_GAP_MS);

    expect(sent()).toEqual([{ title: "新標題" }]);
  });

  // Counter-case: a token reset keeps the same shelfId, so the queued write is
  // still addressed to a live resource and must go through.
  it("still sends a queued title write after a token reset", async () => {
    const { sent } = await openOnlyShelf();

    typeTitle("新標題");
    await press("重設網址");
    await press("確定重設");
    await settle(WRITE_GAP_MS);

    expect(sent()).toEqual([{ title: "新標題" }]);
    expect(screen.getByDisplayValue(/tok-new$/)).toBeInTheDocument();
    expect(titleInput()).toHaveValue("新標題");
    expectNoNotice();
  });

  it("still reports a title that failed once a later expiry write succeeded", async () => {
    const { server, sent } = await openOnlyShelf();
    const titleWrite = holdNext(server.updatePublicShelf);
    typeTitle("新標題");
    await settle(1000);
    await chooseExpiry("7");

    const error = limited();
    await titleWrite.fail(error);
    // The title never reached the shelf, so the reason is reported.
    expect(screen.getByRole("alert")).toHaveTextContent(
      publicShelfSaveErrorMessage(error),
    );
    expect(titleInput()).toHaveValue("新標題");

    // The expiry lands; the title is still local-only, so its reason stays.
    await settle(WRITE_GAP_MS);
    expect(sent()).toEqual([{ title: "新標題" }, { expiresDays: 7 }]);
    expect(screen.getByRole("alert")).toHaveTextContent(
      publicShelfSaveErrorMessage(error),
    );
    expect(button("重試儲存")).toBeEnabled();
  });

  // Compared with what the server will hold once the waiting write is answered, not with what it holds.
  it("sends the old expiry again when it is picked back while the change is on the wire", async () => {
    const { server, sent } = await openOnlyShelf();
    const first = holdNext(server.updatePublicShelf);
    await chooseExpiry("7");
    await chooseExpiry("30");
    await first.pass();
    await settle(WRITE_GAP_MS);

    expect(sent()).toEqual([{ expiresDays: 7 }, { expiresDays: 30 }]);
    expect(screen.getByRole("combobox")).toHaveValue("30");
    expectNoNotice();
  });
});

/** Write only when the local value differs from the server's: an echoed `expiresDays` silently restarts
 *  the shelf's expiry clock, and every request spends the per-userId write ceiling. */
describe("PublicShareDialog · writes with nothing to say are skipped", () => {
  it("spends no request when the title is typed back before the debounce fires", async () => {
    const { sent } = await openOnlyShelf();

    typeTitle("新標題");
    await settle(500);
    typeTitle(TITLE);
    await settle(1000 + WRITE_GAP_MS);

    expect(sent()).toEqual([]);
    expectNoNotice();
  });

  // React delivers a <select> change event unconditionally, so re-picking the current option reaches the
  // handler — the divergence check stops it becoming a PUT that restarts the expiry clock.
  it("spends no request when the expiry selection resolves to the value already stored", async () => {
    const { sent } = await openOnlyShelf();

    await chooseExpiry("30");

    expect(sent()).toEqual([]);
    expectNoNotice();
  });
});

/** The server sanitizes titles beyond `trim()` (zero-width and control characters); adopting the value
 *  it confirms keeps the unsaved notice from sticking on a title the user can never retype. */
describe("PublicShareDialog · server-sanitized titles", () => {
  async function typeSanitizedTitle() {
    const opened = await openOnlyShelf();
    opened.server.updatePublicShelf.mockImplementation(async () => ({
      shelf: makeShelf({ title: "書櫃" }),
    }));
    const write = holdNext(opened.server.updatePublicShelf);
    typeTitle(`書櫃${ZWSP}`);
    await settle(1000);
    return { ...opened, write };
  }

  it("adopts the title the server stored and clears the divergence", async () => {
    const { write, sent } = await typeSanitizedTitle();
    await write.pass();

    // What the user typed is what gets sent — the client never pre-sanitizes.
    expect(sent()).toEqual([{ title: `書櫃${ZWSP}` }]);
    expect(titleInput()).toHaveValue("書櫃");
    expectNoNotice();
  });

  it("leaves the field alone when the user typed again while the write was in flight", async () => {
    const { write } = await typeSanitizedTitle();
    typeTitle("書櫃 v2");
    await write.pass();

    // A landing response must never clobber a field being edited.
    expect(titleInput()).toHaveValue("書櫃 v2");
  });
});

/** See the file header, last paragraph. */
describe("PublicShareDialog · 返回 saves before leaving", () => {
  it("sends a title still in its debounce window at once, and lists it", async () => {
    const { server, sent } = await openOnlyShelf();
    const write = holdNext(server.updatePublicShelf);
    typeTitle("新標題");

    await press("返回書單列表");
    expect(sent()).toEqual([{ title: "新標題" }]);
    expectOnEditScreen();

    await write.pass();
    expectOnListScreen();
    expect(cardOf("新標題")).toBeInTheDocument();
    // The cancelled timer sends nothing more.
    await settle(1000 + WRITE_GAP_MS);
    expect(sent()).toHaveLength(1);
  });

  it("waits for a title already on the wire instead of sending it twice", async () => {
    const { server, sent } = await openOnlyShelf();
    const write = holdNext(server.updatePublicShelf);
    typeTitle("新標題");
    await settle(1000);

    await press("返回書單列表");
    expectOnEditScreen();
    await write.pass();

    expectOnListScreen();
    expect(cardOf("新標題")).toBeInTheDocument();
    expect(sent()).toEqual([{ title: "新標題" }]);
  });

  it("sends a title and an expiry refused earlier again, together", async () => {
    const { server, sent } = await openOnlyShelf();
    server.updatePublicShelf
      .mockRejectedValueOnce(limited())
      .mockRejectedValueOnce(limited());
    typeTitle("新標題");
    await settle(1000);
    await chooseExpiry("7");
    await settle(WRITE_GAP_MS);
    expect(sent()).toEqual([{ title: "新標題" }, { expiresDays: 7 }]);

    await press("返回書單列表");
    await settle(WRITE_GAP_MS);

    expect(sent().slice(2)).toEqual([{ title: "新標題", expiresDays: 7 }]);
    expectOnListScreen();
    expect(cardOf("新標題")).toBeInTheDocument();
  });

  it("stays on the edit screen with the reason when the save is refused", async () => {
    const error = limited();
    const { server } = await openOnlyShelf();
    server.updatePublicShelf.mockRejectedValueOnce(error);
    typeTitle("新標題");

    await press("返回書單列表");

    expectOnEditScreen();
    expect(titleInput()).toHaveValue("新標題");
    expect(screen.getByRole("alert")).toHaveTextContent(
      publicShelfSaveErrorMessage(error),
    );
  });

  it("stays on the edit screen for a blank title, sending nothing", async () => {
    const { sent } = await openOnlyShelf();
    typeTitle(" ");

    await press("返回書單列表");

    expectOnEditScreen();
    expect(screen.getByRole("alert")).toHaveTextContent("書單名稱不可留白");
    expect(sent()).toEqual([]);
  });

  it("shows the wait-a-minute copy for PUBLIC_LINK_MISSING, and leaves after 放棄修改", async () => {
    const { server, sent } = await openOnlyShelf();
    server.updatePublicShelf.mockRejectedValue(
      new ApiError("PUBLIC_LINK_MISSING", "snapshot missing"),
    );
    typeTitle("新標題");
    await press("返回書單列表");

    expectOnEditScreen();
    expect(
      screen.getByText(
        "這個連結目前打不開，暫時不能修改。請等一分鐘再試；還是不行的話，按「重設網址」換一個新連結。",
      ),
    ).toBeInTheDocument();

    await press("放棄修改");
    expect(titleInput()).toHaveValue(TITLE);
    expectNoNotice();
    await press("返回書單列表");
    expectOnListScreen();
    expect(cardOf(TITLE)).toBeInTheDocument();
    expect(sent()).toHaveLength(1);
  });

  it("does not send a title still in its debounce window when the window is closed", async () => {
    const { sent, unmount } = await openOnlyShelf();
    typeTitle("新標題");

    unmount();
    await settle(1000 + WRITE_GAP_MS);

    expect(sent()).toEqual([]);
  });

  it("stays and shows the reason when a switch to every shared book fails while it waits", async () => {
    const server = createShelfServer({
      shelves: [makeShelf({ selectionMode: "explicit", bookIds: ["b1"] })],
    });
    await openDialog(server);
    await openEdit(TITLE);
    fireEvent.click(sourceRadio(/所有已開放的書/));
    const write = holdNext(server.updatePublicShelf);
    await press("確定");

    await press("返回書單列表");
    expectOnEditScreen();
    await write.fail(limited());

    expectOnEditScreen();
    expect(screen.getByRole("alert")).toHaveTextContent("請於 45 秒後再試");

    // That failure is settled now: the next 返回 has nothing to save and leaves.
    await press("返回書單列表");
    expectOnListScreen();
    expect(cardOf(TITLE)).toHaveTextContent("自選書籍");
    expect(server.updatePublicShelf).toHaveBeenCalledTimes(1);
  });

  it("stays and shows the reason when a deletion fails while it waits", async () => {
    const { server } = await openOnlyShelf();
    const write = holdNext(server.deletePublicShelf);
    await press("關閉公開分享");
    await press("確定關閉");

    await press("返回書單列表");
    expectOnEditScreen();
    await write.fail(limited());

    expectOnEditScreen();
    expect(screen.getByRole("alert")).toHaveTextContent("請於 45 秒後再試");
  });
});

/** See the file header, second paragraph. */
describe("PublicShareDialog · one write at a time", () => {
  /** Two expired shelves whose cards can be reopened independently. */
  async function openTwoExpired() {
    const server = createShelfServer({
      shelves: [
        makeExpiredShelf({ shelfId: "s1", title: "甲" }),
        makeExpiredShelf({ shelfId: "s2", title: "乙" }),
      ],
    });
    await openDialog(server);
    const sentTo = () =>
      server.updatePublicShelf.mock.calls.map((call) => call[1]);
    return { server, sentTo };
  }

  it("sends the second write no sooner than 1.1 s after the first one's reply", async () => {
    const { server, sentTo } = await openTwoExpired();
    const first = holdNext(server.updatePublicShelf);
    await press("重新開放「甲」");
    await press("重新開放「乙」");

    // Long past the gap, but the first write has not been answered.
    await settle(10_000);
    expect(sentTo()).toEqual(["s1"]);

    await first.pass();
    await settle(WRITE_GAP_MS - 1);
    expect(sentTo()).toEqual(["s1"]);
    await settle(1);
    expect(sentTo()).toEqual(["s1", "s2"]);
    expect(cardOf("乙")).not.toHaveTextContent("已過期");
  });

  it("sends the second write after the first was refused", async () => {
    const { server, sentTo } = await openTwoExpired();
    server.updatePublicShelf.mockRejectedValueOnce(limited());
    await press("重新開放「甲」");
    await press("重新開放「乙」");
    await settle(WRITE_GAP_MS);

    expect(sentTo()).toEqual(["s1", "s2"]);
    expect(within(cardOf("甲")).getByRole("alert")).toBeInTheDocument();
    expect(cardOf("乙")).not.toHaveTextContent("已過期");
  });

  it("gives up on a silent write after 30 s, sends the next, then reads the list again", async () => {
    const { server, sentTo } = await openTwoExpired();
    const silent = holdNext(server.updatePublicShelf);
    await press("重新開放「甲」");
    await press("重新開放「乙」");

    await settle(29_999);
    expect(button("重新開放「甲」")).toHaveTextContent("重新開放中…");
    await settle(1);
    // The cards may be wrong now, so they are gone until the list is read again.
    expect(screen.getByText("載入中...")).toBeInTheDocument();
    expect(screen.queryByText("甲")).not.toBeInTheDocument();
    expect(sentTo()).toEqual(["s1"]);
    expect(server.listPublicShelves).toHaveBeenCalledTimes(1);

    await settle(WRITE_GAP_MS);
    expect(sentTo()).toEqual(["s1", "s2"]);
    expect(server.listPublicShelves).toHaveBeenCalledTimes(2);
    expect(screen.getByText(LIST_REREAD_NOTICE)).toBeInTheDocument();
    expect(cardOf("甲")).toHaveTextContent("已過期");
    expect(cardOf("乙")).not.toHaveTextContent("已過期");

    // The late reply changes nothing on screen.
    await silent.pass();
    expect(cardOf("甲")).toHaveTextContent("已過期");
    expect(server.listPublicShelves).toHaveBeenCalledTimes(2);
  });
});

describe("PublicShareDialog · closing with writes pending", () => {
  /** A deletion confirmed while an earlier reopen still holds the queue. */
  async function confirmQueuedDeletion() {
    const server = createShelfServer({
      shelves: [
        makeExpiredShelf({ shelfId: "s1", title: "甲" }),
        makeShelf({ shelfId: "s2", title: "乙" }),
      ],
    });
    const view = await openDialog(server);
    const earlier = holdNext(server.updatePublicShelf);
    await press("重新開放「甲」");
    await openEdit("乙");
    await press("關閉公開分享");
    await press("確定關閉");
    expect(server.deletePublicShelf).not.toHaveBeenCalled();
    return { server, earlier, ...view };
  }

  it("still sends a deletion that was confirmed before the window closed", async () => {
    const { server, earlier, unmount } = await confirmQueuedDeletion();

    unmount();
    await earlier.pass();
    await settle(WRITE_GAP_MS);

    expect(server.deletePublicShelf.mock.calls).toEqual([[USER_ID, "s2"]]);
  });

  it("reads the list only after the earlier window's writes were answered", async () => {
    const { server, earlier, unmount } = await confirmQueuedDeletion();
    unmount();
    server.listPublicShelves.mockClear();

    await openDialog(server);
    expect(screen.getByText("載入中...")).toBeInTheDocument();
    await earlier.pass();
    expect(server.listPublicShelves).not.toHaveBeenCalled();
    await settle(WRITE_GAP_MS);

    expect(server.listPublicShelves).toHaveBeenCalledTimes(1);
    expect(cardOf("甲")).not.toHaveTextContent("已過期");
    expect(screen.queryByText("乙")).not.toBeInTheDocument();
  });

  it("waits at most 5 s for them, then says so and reads again once they are done", async () => {
    const { server, earlier, unmount } = await confirmQueuedDeletion();
    unmount();
    server.listPublicShelves.mockClear();

    await openDialog(server);
    await settle(4999);
    expect(server.listPublicShelves).not.toHaveBeenCalled();
    await settle(1);

    expect(server.listPublicShelves).toHaveBeenCalledTimes(1);
    expect(cardOf("乙")).toBeInTheDocument();
    expect(screen.getByText(EARLIER_WRITES_NOTICE)).toBeInTheDocument();

    await earlier.pass();
    expect(server.listPublicShelves).toHaveBeenCalledTimes(1);
    await settle(WRITE_GAP_MS);

    expect(server.listPublicShelves).toHaveBeenCalledTimes(2);
    expect(cardOf("甲")).not.toHaveTextContent("已過期");
    expect(screen.queryByText("乙")).not.toBeInTheDocument();
    expect(screen.queryByText(EARLIER_WRITES_NOTICE)).not.toBeInTheDocument();
  });
});
