import { describe, it, expect } from "vitest";
import { screen, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { ApiError } from "@/api/client";
import {
  LIST_REREAD_NOTICE,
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
  settle,
  type ShelfServer,
} from "./helpers/publicShelfHarness";

/**
 * PublicShareDialog while a card's 重新開放 has not ended (rules: `docs/architecture.md` →
 * 公開書櫃設定的寫入 → 清單可能過時就重新讀取).
 *
 * Going to another screen and back builds the cards again, so a card cannot be what remembers its own
 * reopening: the button would come back while the request is still out, a second press would send it
 * twice, and 編輯 would open on the old state. Every case here therefore leaves the list and returns
 * before it looks at the card.
 *
 * Fake timers run in every case, so `findBy*` / `waitFor` are forbidden here.
 */

installShelfClock();

const DAY_MS = 86_400_000;
const LIMITED = new ApiError("RATE_LIMITED", "too many requests", 45);
const LOST = new ApiError("NETWORK_ERROR", "reply lost");

/** 甲 and 乙 ran out; 丙 is live. */
const three = () => [
  makeExpiredShelf({ shelfId: "s1", title: "甲" }),
  makeExpiredShelf({
    shelfId: "s2",
    title: "乙",
    createdAt: Date.now() - 40 * DAY_MS,
  }),
  makeShelf({ shelfId: "s3", title: "丙" }),
];

/** How often the list was read. */
const reads = (server: ShelfServer) =>
  server.listPublicShelves.mock.calls.length;

const back = () => press("返回書單列表");

async function viaCreate() {
  await press("建立書單");
  await back();
}

async function viaEdit() {
  await openEdit("丙");
  await back();
}

/** Press 重新開放「甲」, whose request stays unanswered. */
async function reopenHeld() {
  const server = createShelfServer({ shelves: three() });
  const view = await openDialog(server);
  const write = holdNext(server.updatePublicShelf);
  await press("重新開放「甲」");
  return { server, write, ...view };
}
type Write = Awaited<ReturnType<typeof reopenHeld>>["write"];

function expectReopening(title: string) {
  const reopen = button(`重新開放「${title}」`);
  expect(reopen).toHaveTextContent(/^重新開放中…$/);
  expect(reopen).toBeDisabled();
  expect(button(`編輯「${title}」`)).toBeDisabled();
}

function expectReopenable(title: string) {
  const reopen = button(`重新開放「${title}」`);
  expect(reopen).toHaveTextContent(/^重新開放$/);
  expect(reopen).toBeEnabled();
  expect(button(`編輯「${title}」`)).toBeEnabled();
}

describe("PublicShareDialog · back on the list while a shelf is reopened", () => {
  it.each([
    { name: "the create screen", leave: viaCreate },
    { name: "the edit screen of another shelf", leave: viaEdit },
  ])(
    "keeps that card marked and off after $name, and sends one request",
    async ({ leave }) => {
      const { server } = await reopenHeld();

      await leave();

      expectReopening("甲");
      expectReopenable("乙");
      await press("重新開放「甲」");
      await openEdit("甲");
      expect(
        screen.getByRole("heading", { name: "公開書櫃分享" }),
      ).toBeInTheDocument();
      await settle(29_000);
      expect(server.updatePublicShelf).toHaveBeenCalledTimes(1);
      expectReopening("甲");
    },
  );

  it("turns the buttons back on with the reply", async () => {
    const { server, write } = await reopenHeld();
    await viaCreate();

    await write.pass();

    expect(cardOf("甲")).not.toHaveTextContent("已過期");
    expect(button("複製「甲」的連結")).toBeEnabled();
    expect(button("編輯「甲」")).toBeEnabled();
    expect(reads(server)).toBe(1);
  });

  it.each([
    {
      name: "back on the list",
      end: async (write: Write) => {
        await viaCreate();
        await write.fail(LIMITED);
      },
    },
    {
      name: "still on the create screen",
      end: async (write: Write) => {
        await press("建立書單");
        await write.fail(LIMITED);
        await back();
      },
    },
  ])(
    "turns them back on when it is refused $name, and says why on the card",
    async ({ end }) => {
      const { server, write } = await reopenHeld();

      await end(write);

      expectReopenable("甲");
      expect(within(cardOf("甲")).getByRole("alert")).toHaveTextContent(
        publicShelfErrorMessage(LIMITED, ""),
      );
      expect(screen.getAllByRole("alert")).toHaveLength(1);
      expect(reads(server)).toBe(1);
    },
  );

  it.each([
    { name: "a lost reply", end: (write: Write) => write.fail(LOST) },
    { name: "30 s of silence", end: () => settle(30_000) },
  ])(
    "turns them back on after $name, the list read again once",
    async ({ end }) => {
      const { server, write } = await reopenHeld();
      await viaCreate();

      await end(write);

      expectReopenable("甲");
      expect(screen.getByText(LIST_REREAD_NOTICE)).toBeInTheDocument();
      expect(screen.queryAllByRole("alert")).toHaveLength(0);
      await settle(60_000);
      expect(reads(server)).toBe(2);
    },
  );

  it("does not mark the card of the next account", async () => {
    const { server, write, switchUser } = await reopenHeld();
    await viaCreate();

    await switchUser("b".repeat(64));
    await settle(5000);

    // Off as every card is while an earlier write is unanswered, but not as one that is reopened.
    expect(button("重新開放「甲」")).toHaveTextContent(/^重新開放$/);
    expect(button("重新開放「甲」")).toBeDisabled();

    await write.fail(LIMITED);

    expectReopenable("甲");
    expect(screen.queryAllByRole("alert")).toHaveLength(0);
    expect(reads(server)).toBe(3);
  });
});
