import { afterEach, describe, it, expect, vi } from "vitest";
import { fireEvent, screen, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { WRITE_SERVER_CHANGED_CODE } from "moo-family-bookshelf-shared/publicShelf/pendingEdits";
import { ApiClient, ApiError } from "@/api/client";
import {
  EARLIER_WRITES_NOTICE,
  LIST_REREAD_NOTICE,
  OUTCOME_UNKNOWN_MESSAGE,
  publicShelfErrorMessage,
} from "@/utils/publicShareMessages";
import {
  button,
  cardOf,
  createShelfServer,
  holdNext,
  installShelfClock,
  makeExpiredShelf,
  makeShelf,
  openDialog,
  openEdit,
  press,
  publicUrl,
  SERVER_A,
  SERVER_B,
  serveOverFetch,
  settle,
  sourceRadio,
  typeTitle,
  USER_ID,
  WRITE_GAP_MS,
  type ShelfServer,
} from "./helpers/publicShelfHarness";

/**
 * PublicShareDialog while writes from before are unfinished (rules: `docs/architecture.md` →
 * 公開書櫃設定的寫入).
 *
 * The write queue belongs to the page, so a write outlives the window that made it. Three things must
 * not follow from that:
 *
 * - A write that waited its turn reaches another server. In the Extension the `ApiClient` belongs to
 *   the open Dialog, which outlives this window, and leaving a family or switching its server moves
 *   that client. All four writes: `tests/unit/publicShelfListWrites.test.ts`.
 * - A second window acts on what the write is about to change. It reads the list after 5 s without
 *   waiting any longer, so a card may still say 自選書籍 while its link is about to show every shared
 *   book. The cards stay locked, and the edit screen closed, until the list was read again.
 * - A third window shows the answer to the second one's read. That read left before the write was
 *   stored, and by now no write is left that would lock the cards. The real `ApiClient` shares equal
 *   GETs, so the case runs over it.
 *
 * Fake timers run in every case, so `findBy*` / `waitFor` are forbidden here.
 */

installShelfClock();

afterEach(() => {
  vi.unstubAllGlobals();
});

const DAY_MS = 86_400_000;

const SERVER_CHANGED = publicShelfErrorMessage(
  new ApiError(WRITE_SERVER_CHANGED_CODE, "not sent"),
  "",
);

/** 甲 shows one of the two shared books. */
const picked = () =>
  makeShelf({
    shelfId: "s1",
    title: "甲",
    selectionMode: "explicit",
    bookIds: ["b1"],
  });
const expired = (shelfId: string, title: string, daysOld = 40) =>
  makeExpiredShelf({
    shelfId,
    title,
    createdAt: Date.now() - daysOld * DAY_MS,
  });

/** How often the list was read. */
const reads = (server: ShelfServer) =>
  server.listPublicShelves.mock.calls.length;

/** How often a message is on screen, word for word. */
const shown = (text: string) => screen.queryAllByText(text).length;

function expectScreen(name: string) {
  expect(screen.getByRole("heading", { name })).toBeInTheDocument();
}

/** The buttons of 甲's card, by accessible name. */
const cardButtons = () => within(cardOf("甲")).getAllByRole("button");
const names = (buttons: HTMLElement[]) =>
  buttons.map((b) => b.getAttribute("aria-label"));

async function shareAll() {
  fireEvent.click(sourceRadio(/所有已開放的書/));
  await press("確定");
}

async function resetLink() {
  await press("重設網址");
  await press("確定重設");
}

async function create(title: string) {
  await press("建立書單");
  typeTitle(title);
  await press("建立書單");
}

describe("PublicShareDialog · a queued write and the server it was made for", () => {
  /** A creation queued behind a reopening that is on the wire, both over the real `ApiClient`. */
  async function queueCreation() {
    const server = createShelfServer({ shelves: [expired("s2", "乙")] });
    const requests = serveOverFetch(server);
    const client = new ApiClient(SERVER_A);
    client.setAuthToken("token-1");
    const view = await openDialog({ client });
    const reopening = holdNext(server.updatePublicShelf);
    await press("重新開放「乙」");
    await create("只給 A 看");
    const writes = () => requests.filter((r) => r.method !== "GET");
    expect(writes().map((r) => r.method)).toEqual(["PUT"]);
    return { requests, writes, client, reopening, ...view };
  }

  it("sends nothing to the new server after the window was closed", async () => {
    const { requests, writes, client, reopening, unmount } =
      await queueCreation();
    unmount();
    client.setEndpoint(SERVER_B);
    client.setAuthToken(null);

    await reopening.pass();
    await settle(60_000);

    expect(requests.filter((r) => r.url.startsWith(SERVER_B))).toEqual([]);
    expect(writes()).toHaveLength(1);
  });

  it.each([
    { name: "the window was closed", token: "token-1" },
    { name: "it was closed and the token renewed", token: "token-2" },
  ])("is still sent after $name", async ({ token }) => {
    const { writes, client, reopening, unmount } = await queueCreation();
    unmount();
    client.setAuthToken(token);

    await reopening.pass();
    await settle(WRITE_GAP_MS);

    expect(writes().slice(1)).toEqual([
      {
        method: "POST",
        url: `${SERVER_A}/api/user/${USER_ID}/public-shelf`,
        token: `Bearer ${token}`,
      },
    ]);
  });

  it.each([
    {
      name: "a creation",
      send: () => create("新的"),
      mock: (server: ShelfServer) => server.createPublicShelf,
      leaves: true,
    },
    {
      name: "a reset link",
      send: async () => {
        await openEdit("甲");
        await resetLink();
      },
      mock: (server: ShelfServer) => server.resetPublicShelfToken,
      leaves: true,
    },
    {
      name: "a deletion",
      send: async () => {
        await openEdit("甲");
        await press("關閉公開分享");
        await press("確定關閉");
      },
      mock: (server: ShelfServer) => server.deletePublicShelf,
      leaves: true,
    },
    {
      name: "a reopening from its card",
      send: () => press("重新開放「丙」"),
      mock: (server: ShelfServer) => server.updatePublicShelf,
      leaves: false,
    },
  ])(
    "says that $name was not sent while the window is open, and doubts nothing",
    async ({ send, mock, leaves }) => {
      const server = createShelfServer({
        shelves: [picked(), expired("s2", "乙"), expired("s3", "丙", 41)],
      });
      await openDialog(server);
      const reopening = holdNext(server.updatePublicShelf);
      await press("重新開放「乙」");
      await send();
      const sentBefore = mock(server).mock.calls.length;
      server.setEndpoint(SERVER_B);

      await reopening.pass();
      await settle(WRITE_GAP_MS);

      expect(mock(server)).toHaveBeenCalledTimes(sentBefore);
      expect(screen.getAllByRole("alert")).toHaveLength(1);
      expect(shown(SERVER_CHANGED)).toBe(1);
      expect(shown(OUTCOME_UNKNOWN_MESSAGE)).toBe(0);
      if (leaves) await press("返回書單列表");
      await settle(60_000);
      expectScreen("公開書櫃分享");
      expect(screen.getAllByRole("listitem")).toHaveLength(3);
      expect(shown(LIST_REREAD_NOTICE)).toBe(0);
      expect(reads(server)).toBe(1);
    },
  );
});

describe("PublicShareDialog · a third window while the second one's read is unanswered", () => {
  /** The next list read finds 甲 as it was before the write, and answers only when released. */
  function holdOldList(server: ShelfServer) {
    const oldList = { shelves: [picked()], maxShelves: 5 };
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    server.listPublicShelves.mockImplementationOnce(async () => {
      await gate;
      return oldList;
    });
    return async () => {
      release();
      await settle();
    };
  }

  it("shows no card until that read ended, then reads the list itself", async () => {
    const server = createShelfServer({ shelves: [picked()] });
    const requests = serveOverFetch(server);
    const listReads = () =>
      requests.filter(
        (r) => r.method === "GET" && r.url.endsWith("/public-shelf"),
      ).length;
    const client = new ApiClient(SERVER_A);
    client.setAuthToken("token-1");

    const first = await openDialog({ client });
    const write = holdNext(server.updatePublicShelf);
    await openEdit("甲");
    await shareAll();
    first.unmount();

    const releaseOldList = holdOldList(server);
    const second = await openDialog({ client });
    await settle(5000);
    expect(listReads()).toBe(2);
    second.unmount();
    await write.pass();

    await openDialog({ client });
    await settle(5000);
    expect(screen.getByText("載入中...")).toBeInTheDocument();
    expect(screen.queryAllByRole("listitem")).toHaveLength(0);
    expect(listReads()).toBe(2);

    await releaseOldList();

    expect(listReads()).toBe(3);
    expect(cardOf("甲")).toHaveTextContent("所有已開放的書");
    expect(cardOf("甲")).not.toHaveTextContent("自選書籍");
    expect(names(cardButtons())).toEqual(["複製「甲」的連結", "編輯「甲」"]);
    for (const b of cardButtons()) expect(b).toBeEnabled();
    expect(shown(EARLIER_WRITES_NOTICE)).toBe(0);
    await settle(60_000);
    expect(listReads()).toBe(3);
  });
});

describe("PublicShareDialog · a second window while an earlier write is unanswered", () => {
  const LIVE = ["複製「甲」的連結", "編輯「甲」"];
  const SWITCH = {
    name: "a switch to every shared book",
    shelf: picked,
    hold: (server: ShelfServer) => holdNext(server.updatePublicShelf),
    send: async () => {
      await openEdit("甲");
      await shareAll();
    },
    locked: LIVE,
    oldText: "自選書籍",
    expectNew: async () => {
      expect(cardOf("甲")).toHaveTextContent("2 本");
      await openEdit("甲");
      expect(sourceRadio(/所有已開放的書/)).toBeChecked();
    },
  };

  /** Close the window on a held write to 甲, then open another one and wait until it reads the list. */
  async function openSecondWindow({ shelf, hold, send }: typeof SWITCH) {
    const server = createShelfServer({ shelves: [shelf()] });
    const { unmount } = await openDialog(server);
    const write = hold(server);
    await send();
    unmount();
    await openDialog(server);
    await settle(5000);
    expect(reads(server)).toBe(2);
    return { server, write };
  }

  function expectLocked(locked: string[]) {
    expect(shown(EARLIER_WRITES_NOTICE)).toBe(1);
    expect(names(cardButtons())).toEqual(locked);
    for (const b of cardButtons()) expect(b).toBeDisabled();
    expect(button("建立書單")).toBeEnabled();
  }

  function expectUnlocked() {
    expect(shown(EARLIER_WRITES_NOTICE)).toBe(0);
    expect(names(cardButtons())).toEqual(LIVE);
    for (const b of cardButtons()) expect(b).toBeEnabled();
  }

  it.each([
    SWITCH,
    {
      name: "a reset link",
      shelf: picked,
      hold: (server: ShelfServer) => holdNext(server.resetPublicShelfToken),
      send: async () => {
        await openEdit("甲");
        await resetLink();
      },
      locked: LIVE,
      oldText: "自選書籍",
      expectNew: async () => {
        await openEdit("甲");
        expect(screen.getByLabelText("公開連結")).toHaveValue(
          publicUrl("tok-new"),
        );
      },
    },
    {
      name: "a reopening",
      shelf: () => expired("s1", "甲"),
      hold: (server: ShelfServer) => holdNext(server.updatePublicShelf),
      send: () => press("重新開放「甲」"),
      locked: ["重新開放「甲」", "編輯「甲」"],
      oldText: "已過期",
      expectNew: async () => {
        expect(cardOf("甲")).not.toHaveTextContent("已過期");
      },
    },
  ])(
    "locks the old card during $name, then reads again and shows the result",
    async (scenario) => {
      const { server, write } = await openSecondWindow(scenario);
      expect(cardOf("甲")).toHaveTextContent(scenario.oldText);
      expectLocked(scenario.locked);
      for (const name of scenario.locked) await press(name);
      expectScreen("公開書櫃分享");

      await write.pass();

      expect(reads(server)).toBe(3);
      expectUnlocked();
      await scenario.expectNew();
    },
  );

  it("unlocks once an earlier write that is never answered timed out", async () => {
    const { server } = await openSecondWindow(SWITCH);
    await settle(24_999);
    expectLocked(LIVE);

    await settle(1);

    expect(reads(server)).toBe(3);
    expectUnlocked();
    // This window did not send the write, so it cannot say what is in doubt.
    expect(shown(LIST_REREAD_NOTICE)).toBe(0);
  });

  it("closes an edit screen left open when the client is replaced meanwhile", async () => {
    const server = createShelfServer({ shelves: [picked()] });
    const { switchClient } = await openDialog(server);
    const write = SWITCH.hold(server);
    await SWITCH.send();
    expectScreen("編輯書單");

    await switchClient({ ...server.client } as ApiClient);
    await settle(5000);

    expect(reads(server)).toBe(2);
    expectScreen("公開書櫃分享");
    expectLocked(LIVE);

    await write.pass();

    expect(reads(server)).toBe(3);
    expectScreen("公開書櫃分享");
    expectUnlocked();
    await SWITCH.expectNew();
  });
});
