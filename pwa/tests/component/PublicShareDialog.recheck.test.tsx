import { StrictMode } from "react";
import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { ApiError } from "@/api/client";
import { PublicShareDialog } from "@/components/PublicShareDialog";
import {
  EARLIER_WRITES_NOTICE,
  LIST_REREAD_NOTICE,
  lostEditNotice,
  OUTCOME_UNKNOWN_MESSAGE,
  shelfMissingNotice,
  SHELF_NOT_FOUND_MESSAGE,
} from "@/utils/publicShareMessages";
import {
  button,
  cardOf,
  chooseExpiry,
  createShelfServer,
  holdNext,
  installShelfClock,
  loseReply,
  makeExpiredShelf,
  makeShelf,
  openDialog,
  openEdit,
  press,
  publicUrl,
  settle,
  sourceRadio,
  titleInput,
  typeTitle,
  USER_ID,
  WRITE_GAP_MS,
  type ShelfServer,
} from "./helpers/publicShelfHarness";

/**
 * PublicShareDialog after a write whose outcome is unknown, or that found its shelf missing
 * (rules: `docs/architecture.md` → 公開書櫃設定的寫入 → 清單可能過時就重新讀取).
 *
 * The screen follows the server's replies only, so a write that was stored without a usable reply
 * leaves it on the old state. The case that matters most: a shelf switched from hand-picked books to
 * every shared book, whose link already shows them all while the card still says 自選書籍 1 本. So an
 * old card is never shown as confirmed, and nothing fails without a word:
 *
 * - the list is read again, once per event, and shows no card until that read answered;
 * - what is in doubt is said on the edit and create screens until a reply carries the shelf, and above
 *   the list until 建立書單, 編輯 or 重新開放 is pressed;
 * - a write that is clearly refused stored nothing, so it reads nothing again and keeps its own copy.
 *
 * `loseReply` carries the write out on the server and loses the answer; `settle(60_000)` is how a case
 * proves that nothing is read on its own afterwards. Fake timers run in every case, so `findBy*` /
 * `waitFor` are forbidden here.
 */

installShelfClock();

const DAY_MS = 86_400_000;
const LIMITED = "嘗試次數過多，請於 45 秒後再試";
const NO_SHELVES = "還沒有分享書單";

const limited = () => new ApiError("RATE_LIMITED", "too many requests", 45);
const lost = () => new ApiError("NETWORK_ERROR", "reply lost");
const missing = () => new ApiError("SHELF_NOT_FOUND", "shelf not found");

/** 甲 shows one hand-picked book; 乙 and 丙 are expired, so their cards offer 重新開放. */
const picked = () =>
  makeShelf({
    shelfId: "s1",
    title: "甲",
    selectionMode: "explicit",
    bookIds: ["b1"],
  });
const expired = (shelfId: string, title: string, daysOld: number) =>
  makeExpiredShelf({
    shelfId,
    title,
    createdAt: Date.now() - daysOld * DAY_MS,
  });
const three = () => [
  picked(),
  expired("s2", "乙", 40),
  expired("s3", "丙", 41),
];

/** How often the list was read. */
const reads = (server: ShelfServer) =>
  server.listPublicShelves.mock.calls.length;

/** How often a message is on screen, word for word. */
const shown = (text: string) => screen.queryAllByText(text).length;

const alerts = () => screen.queryAllByRole("alert");

function expectScreen(name: string) {
  expect(screen.getByRole("heading", { name })).toBeInTheDocument();
}

function expectLoading() {
  expect(screen.getByText("載入中...")).toBeInTheDocument();
  expect(screen.queryAllByRole("listitem")).toHaveLength(0);
}

const back = () => press("返回書單列表");

async function openList(shelves = three()) {
  const server = createShelfServer({ shelves });
  return { server, ...(await openDialog(server)) };
}

/** Open the edit screen of 甲. */
async function openPicked() {
  const opened = await openList();
  await openEdit("甲");
  return opened;
}

/** The shelf is deleted by another device. */
const deleteElsewhere = (server: ShelfServer, shelfId: string) =>
  server.deletePublicShelf(USER_ID, shelfId);

// Each waits out the gap, so a write queued behind an answered one is sent and answered too.
async function shareAll() {
  fireEvent.click(sourceRadio(/所有已開放的書/));
  await press("確定");
  await settle(WRITE_GAP_MS);
}

async function pickBoth() {
  await press("更換書籍");
  fireEvent.click(screen.getByRole("checkbox", { name: /書 b2/ }));
  await press("確定（2 本）");
  await settle(WRITE_GAP_MS);
}

async function resetLink() {
  await press("重設網址");
  await press("確定重設");
  await settle(WRITE_GAP_MS);
}

async function deleteShelf() {
  await press("關閉公開分享");
  await press("確定關閉");
  await settle(WRITE_GAP_MS);
}

async function saveTitle(title: string) {
  typeTitle(title);
  await settle(1000 + WRITE_GAP_MS);
}

describe("PublicShareDialog · after a write of unknown outcome", () => {
  it("never shows the old card of a shelf that now shares every book", async () => {
    const { server } = await openPicked();
    loseReply(server.updatePublicShelf);
    await shareAll();
    expect(shown(OUTCOME_UNKNOWN_MESSAGE)).toBe(1);
    expect(reads(server)).toBe(1);

    const read = holdNext(server.listPublicShelves);
    await back();
    expectLoading();
    await read.pass();

    expect(cardOf("甲")).toHaveTextContent("所有已開放的書");
    expect(cardOf("甲")).toHaveTextContent("2 本");
    expect(shown(LIST_REREAD_NOTICE)).toBe(1);
  });

  /** The five writes, each from the list: `lose` and `refuse` answer the next one. */
  const WRITES = [
    {
      name: "a creation",
      shelves: () => [],
      lose: (server: ShelfServer, reason: ApiError | null) =>
        loseReply(server.createPublicShelf, reason),
      refuse: (server: ShelfServer) =>
        server.createPublicShelf.mockRejectedValueOnce(limited()),
      send: async () => {
        await press("建立書單");
        typeTitle("新的");
        await press("建立書單");
      },
      leaves: true,
      expectStored: async () => expect(cardOf("新的")).toBeInTheDocument(),
    },
    {
      name: "a deletion",
      shelves: () => [picked()],
      lose: (server: ShelfServer, reason: ApiError | null) =>
        loseReply(server.deletePublicShelf, reason),
      refuse: (server: ShelfServer) =>
        server.deletePublicShelf.mockRejectedValueOnce(limited()),
      send: async () => {
        await openEdit("甲");
        await deleteShelf();
      },
      leaves: true,
      expectStored: async () => expect(shown(NO_SHELVES)).toBe(1),
    },
    {
      name: "a reset link",
      shelves: () => [picked()],
      lose: (server: ShelfServer, reason: ApiError | null) =>
        loseReply(server.resetPublicShelfToken, reason),
      refuse: (server: ShelfServer) =>
        server.resetPublicShelfToken.mockRejectedValueOnce(limited()),
      send: async () => {
        await openEdit("甲");
        await resetLink();
      },
      leaves: true,
      expectStored: async () => {
        await openEdit("甲");
        expect(
          screen.getByDisplayValue(publicUrl("tok-new")),
        ).toBeInTheDocument();
      },
    },
    {
      name: "a reopening on the edit screen",
      shelves: () => [expired("s2", "乙", 40)],
      lose: (server: ShelfServer, reason: ApiError | null) =>
        loseReply(server.updatePublicShelf, reason),
      refuse: (server: ShelfServer) =>
        server.updatePublicShelf.mockRejectedValueOnce(limited()),
      send: async () => {
        await openEdit("乙");
        await press("重新開放");
      },
      leaves: true,
      expectStored: async () =>
        expect(cardOf("乙")).not.toHaveTextContent("已過期"),
    },
    {
      name: "a reopening from its card",
      shelves: () => [expired("s2", "乙", 40)],
      lose: (server: ShelfServer, reason: ApiError | null) =>
        loseReply(server.updatePublicShelf, reason),
      refuse: (server: ShelfServer) =>
        server.updatePublicShelf.mockRejectedValueOnce(limited()),
      send: () => press("重新開放「乙」"),
      leaves: false,
      expectStored: async () =>
        expect(cardOf("乙")).not.toHaveTextContent("已過期"),
    },
  ];

  describe.each(WRITES)("$name", (write) => {
    it.each([
      { name: "a lost connection", reason: lost(), waitMs: 0 },
      {
        name: "a 5xx",
        reason: new ApiError("INTERNAL_ERROR", "boom"),
        waitMs: 0,
      },
      {
        name: "an unreadable reply",
        reason: new ApiError("INVALID_RESPONSE", "bad shape"),
        waitMs: 0,
      },
      { name: "30 s of silence", reason: null, waitMs: 30_000 },
    ])("reads the list again once after $name", async ({ reason, waitMs }) => {
      const { server } = await openList(write.shelves());
      write.lose(server, reason);
      await write.send();
      await settle(waitMs);
      if (write.leaves) {
        expect(shown(OUTCOME_UNKNOWN_MESSAGE)).toBe(1);
        expect(reads(server)).toBe(1);
        await back();
      }

      expect(shown(LIST_REREAD_NOTICE)).toBe(1);
      await settle(60_000);
      expect(reads(server)).toBe(2);
      await write.expectStored();
    });

    it("reads nothing again after a refusal, and says why", async () => {
      const { server } = await openList(write.shelves());
      write.refuse(server);
      await write.send();
      expect(alerts()).toHaveLength(1);
      expect(shown(LIMITED)).toBe(1);

      if (write.leaves) await back();

      await settle(60_000);
      expectScreen("公開書櫃分享");
      expect(shown(LIST_REREAD_NOTICE)).toBe(0);
      expect(reads(server)).toBe(1);
    });
  });

  it("waits for 重試 when the read fails, however often, and keeps the notice", async () => {
    const { server } = await openList();
    loseReply(server.updatePublicShelf);
    server.listPublicShelves
      .mockRejectedValueOnce(lost())
      .mockRejectedValueOnce(lost());
    await press("重新開放「乙」");
    for (const read of [2, 3]) {
      await settle(60_000);
      expect(reads(server)).toBe(read);
      expect(alerts()).toHaveLength(1);
      expect(screen.queryAllByRole("listitem")).toHaveLength(0);
      await press("重試");
    }

    expect(reads(server)).toBe(4);
    expect(alerts()).toHaveLength(0);
    expect(cardOf("乙")).not.toHaveTextContent("已過期");
    expect(shown(LIST_REREAD_NOTICE)).toBe(1);
  });

  it("shows no result of a read that a second unknown outcome overtook, and reads once more", async () => {
    const { server } = await openList();
    const first = holdNext(server.updatePublicShelf);
    const second = holdNext(server.updatePublicShelf);
    await press("重新開放「乙」");
    await press("重新開放「丙」");
    await first.fail(lost());
    const overtaken = holdNext(server.listPublicShelves);
    const last = holdNext(server.listPublicShelves);
    // The second write holds the queue, so the read leaves without it.
    await settle(5000);
    expect(reads(server)).toBe(2);
    await second.fail(lost());

    await overtaken.pass();
    expectLoading();
    expect(reads(server)).toBe(3);
    await last.pass();

    expect(screen.getAllByRole("listitem")).toHaveLength(3);
    expect(shown(EARLIER_WRITES_NOTICE)).toBe(0);
    await settle(60_000);
    expect(reads(server)).toBe(3);
  });

  it("does not list a deleted shelf that a lagging read still holds", async () => {
    const { server } = await openPicked();
    const stale = { shelves: three(), maxShelves: 5 };
    loseReply(server.updatePublicShelf);
    await chooseExpiry("7");
    await settle(WRITE_GAP_MS);
    server.listPublicShelves.mockResolvedValueOnce(stale);

    await deleteShelf();

    expectScreen("公開書櫃分享");
    expect(reads(server)).toBe(2);
    expect(screen.queryByText("甲")).not.toBeInTheDocument();
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
  });
});

describe("PublicShareDialog · writes an earlier window left", () => {
  /** A second window, open for 5 s while the first one's creation is still on the wire. */
  async function openBesideCreation() {
    const { server, unmount } = await openList([picked()]);
    await press("建立書單");
    typeTitle("新的");
    const creation = holdNext(server.createPublicShelf);
    await press("建立書單");
    unmount();
    const second = await openDialog(server);
    await settle(4999);
    expect(reads(server)).toBe(1);
    await settle(1);
    expect(reads(server)).toBe(2);
    expect(shown(EARLIER_WRITES_NOTICE)).toBe(1);
    expect(screen.queryByText("新的")).not.toBeInTheDocument();
    return { server, creation, ...second };
  }
  type Creation = Awaited<ReturnType<typeof openBesideCreation>>["creation"];

  it.each([
    {
      ending: "succeeds",
      end: (creation: Creation) => creation.pass(),
      cards: 2,
    },
    {
      ending: "is refused",
      end: (creation: Creation) => creation.fail(limited()),
      cards: 1,
    },
    { ending: "times out", end: () => settle(25_000), cards: 1 },
  ])("reads once more when a slow one $ending", async ({ end, cards }) => {
    const { server, creation } = await openBesideCreation();

    await end(creation);

    expect(reads(server)).toBe(3);
    expect(screen.getAllByRole("listitem")).toHaveLength(cards);
    // This window cannot tell what the write was, so it doubts nothing.
    for (const notice of [EARLIER_WRITES_NOTICE, LIST_REREAD_NOTICE]) {
      expect(shown(notice)).toBe(0);
    }
    await settle(60_000);
    expect(reads(server)).toBe(3);
  });

  it("leaves the create screen alone meanwhile, and reads on return", async () => {
    const { server, creation } = await openBesideCreation();
    await press("建立書單");
    typeTitle("打到一半");

    await creation.pass();
    await settle(5000);
    expect(titleInput()).toHaveValue("打到一半");
    expect(reads(server)).toBe(2);

    await back();
    expect(reads(server)).toBe(3);
    expect(cardOf("新的")).toBeInTheDocument();
  });

  // This window cannot tell which shelf the write is for, so no card may be acted on.
  it("opens no edit screen meanwhile: the cards are locked, 建立書單 is not", async () => {
    const { creation } = await openBesideCreation();
    const onCard = ["編輯「甲」", "複製「甲」的連結"];
    for (const name of onCard) expect(button(name)).toBeDisabled();
    expect(button("建立書單")).toBeEnabled();

    await openEdit("甲");
    expectScreen("公開書櫃分享");

    await creation.pass();
    for (const name of onCard) expect(button(name)).toBeEnabled();
    await openEdit("甲");
    expectScreen("編輯書單");
  });

  it("reads nothing for a window that was closed as well", async () => {
    const { server, creation, unmount } = await openBesideCreation();
    unmount();

    await creation.pass();
    await settle(60_000);

    expect(reads(server)).toBe(2);
  });
});

describe("PublicShareDialog · another account, or no window any more", () => {
  const ENDINGS = [
    { ending: "is lost", reason: lost() },
    { ending: "is refused", reason: limited() },
  ];

  it.each(ENDINGS)(
    "says nothing to the new account when the old one's reopening $ending",
    async ({ reason }) => {
      const { server, switchUser } = await openList();
      const write = holdNext(server.updatePublicShelf);
      await press("重新開放「乙」");
      await switchUser("b".repeat(64));
      await settle(5000);
      expect(reads(server)).toBe(2);

      await write.fail(reason);

      expect(alerts()).toHaveLength(0);
      expect(shown(LIST_REREAD_NOTICE)).toBe(0);
      // The one read more is owed to the queue being done, as for any write left by another window.
      await settle(60_000);
      expect(reads(server)).toBe(3);
    },
  );

  it("drops what the old account was told already", async () => {
    const { server, switchUser } = await openList();
    server.updatePublicShelf
      .mockRejectedValueOnce(limited())
      .mockRejectedValueOnce(lost());
    await press("重新開放「乙」");
    await press("重新開放「丙」");
    await settle(WRITE_GAP_MS);
    expect(alerts()).toHaveLength(1);
    expect(shown(LIST_REREAD_NOTICE)).toBe(1);

    await switchUser("b".repeat(64));

    expect(screen.getAllByRole("listitem")).toHaveLength(3);
    expect(alerts()).toHaveLength(0);
    expect(shown(LIST_REREAD_NOTICE)).toBe(0);
  });

  it.each(ENDINGS)(
    "reads and sets nothing once closed when a reopening $ending",
    async ({ reason }) => {
      const onError = vi.spyOn(console, "error");
      const { server, unmount } = await openList();
      const write = holdNext(server.updatePublicShelf);
      await press("重新開放「乙」");
      unmount();

      await write.fail(reason);
      await settle(60_000);

      expect(reads(server)).toBe(1);
      expect(onError).not.toHaveBeenCalled();
      onError.mockRestore();
    },
  );

  it("reads the list once on opening, also under StrictMode", async () => {
    const server = createShelfServer({ shelves: three() });
    render(
      <StrictMode>
        <PublicShareDialog
          userId={USER_ID}
          apiClient={server.client}
          defaultDisplayName="小明"
          onClose={vi.fn()}
        />
      </StrictMode>,
    );
    await settle();
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
    expect(reads(server)).toBe(1);

    loseReply(server.updatePublicShelf);
    await press("重新開放「乙」");
    expect(reads(server)).toBe(2);
  });
});

/** Only a reply that carries the shelf ends the doubt; a refusal says nothing about the lost write. */
describe("PublicShareDialog · a doubt outlives a refusal", () => {
  it("keeps it when other picks are refused and given up", async () => {
    const { server } = await openPicked();
    loseReply(server.updatePublicShelf);
    await shareAll();
    server.updatePublicShelf.mockRejectedValueOnce(limited());
    await pickBoth();
    expect(shown(LIMITED)).toBe(1);

    await press("取消");

    expect(shown(OUTCOME_UNKNOWN_MESSAGE)).toBe(1);
    expect(shown(LIMITED)).toBe(0);
    await back();
    expect(cardOf("甲")).toHaveTextContent("所有已開放的書");
    expect(shown(LIST_REREAD_NOTICE)).toBe(1);
  });

  it("says that picks may be stored in the picker, and after 取消", async () => {
    const { server } = await openPicked();
    loseReply(server.updatePublicShelf);
    await pickBoth();
    expect(shown(OUTCOME_UNKNOWN_MESSAGE)).toBe(1);

    await press("取消");

    expectScreen("編輯書單");
    expect(shown(OUTCOME_UNKNOWN_MESSAGE)).toBe(1);
  });

  it("ends with the reply to a title save, which brings the reset link too", async () => {
    const { server } = await openPicked();
    loseReply(server.resetPublicShelfToken);
    await resetLink();
    server.resetPublicShelfToken.mockRejectedValueOnce(limited());
    await resetLink();
    expect(alerts()).toHaveLength(2);
    expect(shown(OUTCOME_UNKNOWN_MESSAGE)).toBe(1);
    expect(shown(LIMITED)).toBe(1);

    await saveTitle("甲二");

    expect(shown(OUTCOME_UNKNOWN_MESSAGE)).toBe(0);
    expect(screen.getByDisplayValue(publicUrl("tok-new"))).toBeInTheDocument();
    await back();
    expect(shown(LIST_REREAD_NOTICE)).toBe(0);
    expect(reads(server)).toBe(2);
  });

  it("ends with a confirmed deletion", async () => {
    const { server } = await openPicked();
    server.deletePublicShelf
      .mockRejectedValueOnce(lost())
      .mockRejectedValueOnce(limited());
    await deleteShelf();
    await deleteShelf();
    expect(shown(OUTCOME_UNKNOWN_MESSAGE)).toBe(1);
    expect(shown(LIMITED)).toBe(1);

    await deleteShelf();

    expectScreen("公開書櫃分享");
    expect(screen.queryByText("甲")).not.toBeInTheDocument();
    expect(alerts()).toHaveLength(0);
    expect(shown(LIST_REREAD_NOTICE)).toBe(0);
  });

  it("does not end with a second creation, which says nothing about the first", async () => {
    const { server } = await openList([]);
    await press("建立書單");
    typeTitle("新的");
    loseReply(server.createPublicShelf);
    await press("建立書單");
    server.createPublicShelf.mockRejectedValueOnce(limited());
    await press("建立書單");
    await settle(WRITE_GAP_MS);
    expect(shown(OUTCOME_UNKNOWN_MESSAGE)).toBe(1);
    expect(shown(LIMITED)).toBe(1);

    await press("建立書單");
    await settle(WRITE_GAP_MS);

    expect(shown(LIST_REREAD_NOTICE)).toBe(1);
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    await settle(60_000);
    expect(reads(server)).toBe(2);
  });
});

describe("PublicShareDialog · a reopening refused on its card", () => {
  // 乙 is stored without an answer, which has the list read again; 丙 is refused.
  it.each([
    {
      name: "before the re-read was due",
      reopen: async (server: ShelfServer) => {
        server.updatePublicShelf.mockRejectedValueOnce(limited());
        loseReply(server.updatePublicShelf);
        await press("重新開放「丙」");
        await press("重新開放「乙」");
      },
    },
    {
      name: "while the re-read waited for it",
      reopen: async (server: ShelfServer) => {
        loseReply(server.updatePublicShelf, null);
        server.updatePublicShelf.mockRejectedValueOnce(limited());
        await press("重新開放「乙」");
        await press("重新開放「丙」");
        await settle(30_000);
      },
    },
  ])(
    "still says why on that card after the list was read again, refused $name",
    async ({ reopen }) => {
      const { server } = await openList();
      await reopen(server);
      expect(reads(server)).toBe(1);
      await settle(WRITE_GAP_MS);

      expect(reads(server)).toBe(2);
      expect(cardOf("乙")).not.toHaveTextContent("已過期");
      expect(alerts()).toHaveLength(1);
      expect(within(cardOf("丙")).getByText(LIMITED)).toBeInTheDocument();
      // Said for 乙 alone: the refusal of 丙 adds no doubt.
      expect(shown(LIST_REREAD_NOTICE)).toBe(1);
    },
  );

  it("clears only its own refusal when it is pressed again", async () => {
    const { server } = await openList();
    server.updatePublicShelf
      .mockRejectedValueOnce(limited())
      .mockRejectedValueOnce(limited());
    await press("重新開放「乙」");
    await press("重新開放「丙」");
    await settle(WRITE_GAP_MS);
    expect(alerts()).toHaveLength(2);

    await press("重新開放「乙」");
    await settle(WRITE_GAP_MS);

    expect(alerts()).toHaveLength(1);
    expect(within(cardOf("丙")).getByText(LIMITED)).toBeInTheDocument();
  });

  it("names a shelf that is not there any more above the list", async () => {
    const { server } = await openList();
    await deleteElsewhere(server, "s2");

    await press("重新開放「乙」");
    await settle(60_000);

    expect(shown(shelfMissingNotice("乙"))).toBe(1);
    expect(shown("乙")).toBe(0);
    expect(alerts()).toHaveLength(0);
    expect(reads(server)).toBe(2);
  });

  it("says so on the card while a lagging read still lists it, one read per press", async () => {
    const { server } = await openList();
    server.updatePublicShelf.mockRejectedValue(missing());

    for (const read of [2, 3]) {
      await press("重新開放「乙」");
      await settle(60_000);
      expect(reads(server)).toBe(read);
      expect(
        within(cardOf("乙")).getByText(SHELF_NOT_FOUND_MESSAGE),
      ).toBeInTheDocument();
      expect(shown(shelfMissingNotice("乙"))).toBe(0);
    }
  });

  it("is not missed as deleted elsewhere after the user deleted it here", async () => {
    const { server } = await openList();
    server.updatePublicShelf.mockRejectedValueOnce(limited());
    await press("重新開放「乙」");
    expect(within(cardOf("乙")).getByText(LIMITED)).toBeInTheDocument();
    await openEdit("乙");

    await press("刪除書單");
    await press("確定刪除");
    await settle(WRITE_GAP_MS);

    expectScreen("公開書櫃分享");
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    expect(shown(shelfMissingNotice("乙"))).toBe(0);
  });
});

describe("PublicShareDialog · a shelf deleted elsewhere while it is edited", () => {
  it("offers no 重試儲存, sends nothing more, and leaves without its card", async () => {
    const { server } = await openPicked();
    await deleteElsewhere(server, "s1");
    await saveTitle("甲改");
    expect(alerts()).toHaveLength(1);
    expect(shown(SHELF_NOT_FOUND_MESSAGE)).toBe(1);
    expect(screen.queryByRole("button", { name: "重試儲存" })).toBeNull();

    await saveTitle("甲改二");
    expect(server.updatePublicShelf).toHaveBeenCalledTimes(1);
    await back();

    expectScreen("公開書櫃分享");
    expect(shown("甲")).toBe(0);
    expect(reads(server)).toBe(2);
    // The edit screen said it already.
    expect(shown(lostEditNotice("甲"))).toBe(0);
  });

  // The second row is a server that lags: it refuses the shelf and lists it all the same.
  it.each([
    { name: "gone", cards: 2 },
    { name: "still listed", cards: 3 },
  ])(
    "says that the edit was not saved when only 返回 found out, the shelf being $name",
    async ({ name, cards }) => {
      const { server } = await openPicked();
      if (name === "gone") await deleteElsewhere(server, "s1");
      else server.updatePublicShelf.mockRejectedValueOnce(missing());
      typeTitle("甲改");

      await back();

      expectScreen("公開書櫃分享");
      expect(shown(lostEditNotice("甲"))).toBe(1);
      expect(screen.getAllByRole("listitem")).toHaveLength(cards);
      expect(reads(server)).toBe(2);
    },
  );

  /** 沒有儲存 may be untrue while the server may hold one of the edits, so only the doubt is said. */
  describe("with an earlier write in doubt", () => {
    function expectOnlyTheDoubt() {
      expectScreen("公開書櫃分享");
      expect(shown(LIST_REREAD_NOTICE)).toBe(1);
      expect(shown(lostEditNotice("甲"))).toBe(0);
    }

    it.each([
      { name: "the title in doubt", next: null },
      { name: "a newer title", next: "甲改二" },
    ])("leaves with $name", async ({ next }) => {
      const { server } = await openPicked();
      loseReply(server.updatePublicShelf);
      await saveTitle("甲改");
      await deleteElsewhere(server, "s1");
      if (next !== null) typeTitle(next);

      await back();

      expectOnlyTheDoubt();
      expect(shown("甲")).toBe(0);
    });

    it("leaves after 放棄修改", async () => {
      const { server } = await openPicked();
      loseReply(server.updatePublicShelf);
      await saveTitle("甲改");
      await deleteElsewhere(server, "s1");
      const discarded = holdNext(server.updatePublicShelf);
      await press("放棄修改");
      await back();

      await discarded.pass();

      expectOnlyTheDoubt();
    });

    it("leaves while the lost switch, pressed again, is answered by a lagging 404", async () => {
      const { server } = await openPicked();
      loseReply(server.updatePublicShelf);
      await shareAll();
      const again = holdNext(server.updatePublicShelf);
      await shareAll();
      await back();
      expectScreen("編輯書單");

      await again.fail(missing());

      expectOnlyTheDoubt();
      expect(cardOf("甲")).toHaveTextContent("所有已開放的書");
    });
  });
});

/** The two buttons are below the fold of a phone, where a message at the top of the form is unseen. */
describe("PublicShareDialog · an unknown reset or deletion is said beside its button", () => {
  /** The message is on screen once: below the link, or above the form. */
  function expectSaidOnce({ besideLink }: { besideLink: boolean }) {
    const [message, ...others] = alerts().filter((alert) =>
      alert.textContent?.includes(OUTCOME_UNKNOWN_MESSAGE),
    );
    expect(others).toHaveLength(0);
    const place = screen
      .getByLabelText("公開連結")
      .compareDocumentPosition(message);
    const isBelow = (place & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
    expect(isBelow).toBe(besideLink);
  }

  it.each([
    {
      name: "a reset",
      loseNext: (server: ShelfServer) =>
        loseReply(server.resetPublicShelfToken),
      send: resetLink,
    },
    {
      name: "a deletion",
      loseNext: (server: ShelfServer) => loseReply(server.deletePublicShelf),
      send: deleteShelf,
    },
  ])("says it there for $name, once", async ({ loseNext, send }) => {
    const { server } = await openPicked();
    loseNext(server);

    await send();

    expect(alerts()).toHaveLength(1);
    expectSaidOnce({ besideLink: true });
  });

  it("moves it to the top once another write was sent", async () => {
    const { server } = await openPicked();
    loseReply(server.resetPublicShelfToken);
    await resetLink();
    loseReply(server.updatePublicShelf);

    await shareAll();

    expect(alerts()).toHaveLength(1);
    expectSaidOnce({ besideLink: false });
  });

  it("makes room for the reason when the next press is refused", async () => {
    const { server } = await openPicked();
    loseReply(server.resetPublicShelfToken);
    await resetLink();
    server.resetPublicShelfToken.mockRejectedValueOnce(limited());

    await resetLink();

    expect(alerts()).toHaveLength(2);
    expectSaidOnce({ besideLink: false });
  });

  it("keeps the edit screen when 返回 was waiting for it, and lets the next press go", async () => {
    const { server } = await openPicked();
    const reset = holdNext(server.resetPublicShelfToken);
    await resetLink();
    await back();
    await reset.fail(lost());

    expectScreen("編輯書單");
    expectSaidOnce({ besideLink: true });
    await back();
    expect(shown(LIST_REREAD_NOTICE)).toBe(1);
  });
});

describe("PublicShareDialog · dismissing the notices above the list", () => {
  it.each([
    { name: "建立書單", leave: () => press("建立書單"), returns: true },
    { name: "編輯", leave: () => openEdit("丙"), returns: true },
    {
      name: "重新開放",
      leave: () => press("重新開放「丙」"),
      returns: false,
    },
  ])("forgets a doubt on $name", async ({ leave, returns }) => {
    const { server } = await openList();
    loseReply(server.updatePublicShelf);
    await press("重新開放「乙」");
    await settle(WRITE_GAP_MS);
    expect(shown(LIST_REREAD_NOTICE)).toBe(1);

    await leave();
    if (returns) await back();

    expectScreen("公開書櫃分享");
    expect(shown(LIST_REREAD_NOTICE)).toBe(0);
    expect(reads(server)).toBe(2);
  });

  it("forgets a lost edit and a missing shelf too", async () => {
    const { server } = await openPicked();
    await deleteElsewhere(server, "s1");
    typeTitle("甲改");
    await back();
    expect(shown(lostEditNotice("甲"))).toBe(1);
    await openEdit("丙");
    await back();
    expect(shown(lostEditNotice("甲"))).toBe(0);

    await deleteElsewhere(server, "s2");
    await press("重新開放「乙」");
    await settle(WRITE_GAP_MS);
    expect(shown(shelfMissingNotice("乙"))).toBe(1);
    await press("重新開放「丙」");
    expect(shown(shelfMissingNotice("乙"))).toBe(0);
  });
});
