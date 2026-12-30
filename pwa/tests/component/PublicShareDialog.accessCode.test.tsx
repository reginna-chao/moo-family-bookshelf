import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { act, renderHook, screen, within } from "@testing-library/react";
import { ApiError, type PublicShelf } from "@/api/client";
import {
  LIST_REREAD_NOTICE,
  OUTCOME_UNKNOWN_MESSAGE,
} from "@/utils/publicShareMessages";
import { usePublicShelfEditor } from "@/hooks/usePublicShelfEditor";
import { usePublicShelfList } from "@/hooks/usePublicShelfList";
import {
  button,
  cardOf,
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
  typeTitle,
  USER_ID,
  WRITE_GAP_MS,
  type ShelfServer,
} from "./helpers/publicShelfHarness";

/**
 * The optional access code of a public shelf, on the list, create and edit screens. Same cases in
 * both apps: `{extension,pwa}/tests/component/PublicShareDialog.accessCode.test.tsx`.
 *
 * What these cases protect is the owner's belief that a link is protected:
 *
 * - a shelf is shown as protected only when the server checks codes. One rolled back to an older
 *   version still returns a stored code while its link opens for anyone, so there the code is dropped
 *   from the list and from every write reply, and no switch, option or label is shown;
 * - a code that disappears without the owner switching it off (another device saved an old list) is
 *   said out loud, but the owner's own switch-off is not;
 * - a code that cannot be read (`""`) opens for nobody, so it counts as protected, never as open.
 *
 * The code is hidden until it is asked for, because the edit screen may be shown to somebody else.
 *
 * Unconfirmed edits: `usePublicShelfEditor` takes a new shelf object for a server reply, so the clean-up
 * for an old server must not hand out a new object for a shelf that had no code. The last block
 * runs the two hooks together, as the edit screen does.
 *
 * Fake timers run in every case, so `findBy*` / `waitFor` are forbidden here.
 */

installShelfClock();

const CODE = "K7MP3XQT";
const SHOWN_CODE = "K7MP-3XQT";
/** The first code the fake server hands out. */
const NEW_CODE = "NEWCDE22";
const SHOWN_NEW_CODE = "NEWC-DE22";
const MASK = "••••-••••";
const LINK = publicUrl("tok-abc");

const LOST =
  "這份書單現在沒有密碼，拿到連結的人不用密碼就看得到。要加密碼，請再打開一次。";
const UNREADABLE =
  "密碼讀不到了，現在沒有人打得開這個連結。按「重設網址」會換一組新的連結和密碼。";
const CONFIRM_OFF =
  "確定關掉密碼？之後拿到連結的人不用密碼就看得到這份書單。以後再打開，會是一組新的密碼。";

const ON = { accessCodeEnabled: 1 };
const OFF = { accessCodeEnabled: 0 };

/** The whole message a copy button writes for a shelf with a code, word for word. */
const shareMessage = (title: string, link: string, code: string) =>
  [
    "用「墨家書櫃」分享我的書單給你！",
    "",
    `書單：${title}`,
    link,
    `密碼：${code}`,
    "",
    "點開連結，輸入密碼就能看到書單。",
  ].join("\n");

const open = (overrides: Partial<PublicShelf> = {}) =>
  makeShelf({ shelfId: "s1", title: "甲", ...overrides });
const coded = (overrides: Partial<PublicShelf> = {}) =>
  open({ accessCode: CODE, ...overrides });

async function openList(shelves: PublicShelf[], accessCodes = true) {
  const server = createShelfServer({ shelves, accessCodes });
  await openDialog(server);
  return server;
}

async function openShelf(shelf: PublicShelf, accessCodes = true) {
  const server = await openList([shelf], accessCodes);
  await openEdit(shelf.title);
  return server;
}

const codeSwitch = () => screen.getByRole("switch", { name: "需要密碼才能看" });
const alerts = () => screen.queryAllByRole("alert");
const shown = (text: string) => screen.queryAllByText(text).length;
const buttonGone = (name: string) =>
  expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();

/** The bodies of the updates the dialog sent. */
const sent = (server: ShelfServer) =>
  server.updatePublicShelf.mock.calls.map(([, , body]) => body);

/** Neither form of the code is anywhere in the page, attributes included. */
function expectHidden(code = CODE) {
  const page = document.body.innerHTML;
  expect(page).not.toContain(code);
  expect(page).not.toContain(`${code.slice(0, 4)}-${code.slice(4)}`);
  expect(shown(MASK)).toBe(1);
  expect(button("顯示密碼")).toBeInTheDocument();
  buttonGone("隱藏密碼");
}

function expectVisible(text: string) {
  expect(shown(`密碼：${text}`)).toBe(1);
  expect(shown(MASK)).toBe(0);
  expect(button("隱藏密碼")).toBeInTheDocument();
}

async function reset() {
  await press("重設網址");
  await press("確定重設");
  await settle(WRITE_GAP_MS);
}

async function saveTitle(title: string) {
  typeTitle(title);
  await settle(1000 + WRITE_GAP_MS);
}

let writeText: ReturnType<typeof vi.fn>;

beforeEach(() => {
  writeText = vi.fn().mockResolvedValue(undefined);
  Object.assign(navigator, { clipboard: { writeText } });
});

afterEach(() => {
  Reflect.deleteProperty(navigator, "clipboard");
});

describe("PublicShareDialog · creating a shelf with an access code", () => {
  const option = () => screen.getByRole("checkbox", { name: "加上密碼" });

  it("asks for a code only once the option is ticked", async () => {
    const server = await openList([]);
    await press("建立書單");
    typeTitle("沒有密碼");
    expect(option()).not.toBeChecked();
    await press("建立書單");

    await press("建立書單");
    typeTitle("有密碼");
    await press(option());
    await press("建立書單");
    await settle(WRITE_GAP_MS);

    expect(server.createPublicShelf.mock.calls.map(([, body]) => body)).toEqual(
      [
        { title: "沒有密碼", expiresDays: 30 },
        { title: "有密碼", expiresDays: 30, ...ON },
      ],
    );
    expect(cardOf("有密碼")).toHaveTextContent("需要密碼");
    expect(cardOf("沒有密碼")).not.toHaveTextContent("需要密碼");
  });

  it("never reports a shelf as created when the server gave it no code", async () => {
    const server = await openList([]);
    server.rollBackAccessCodes();
    await press("建立書單");
    typeTitle("新的");
    await press(option());
    await press("建立書單");
    expect(shown(OUTCOME_UNKNOWN_MESSAGE)).toBe(1);
    expect(button("建立書單")).toBeInTheDocument();

    await press("返回書單列表");

    expect(shown(LIST_REREAD_NOTICE)).toBe(1);
    expect(shown("書單建立好了，複製連結就能分享。")).toBe(0);
    expect(cardOf("新的")).not.toHaveTextContent("需要密碼");
  });
});

describe("PublicShareDialog · the access-code switch", () => {
  it("switches on at once, and shows a code of the server's making", async () => {
    const server = await openShelf(open());
    expect(codeSwitch()).not.toBeChecked();
    expect(
      shown("打開後，拿到連結的人要輸入密碼才看得到書單。約一分鐘內生效。"),
    ).toBe(1);

    await press(codeSwitch());

    expect(sent(server)).toEqual([ON]);
    expect(codeSwitch()).toBeChecked();
    expectHidden(NEW_CODE);
    await press("顯示密碼");
    expectVisible(SHOWN_NEW_CODE);
  });

  it("sends nothing on the way off until it is confirmed", async () => {
    const server = await openShelf(coded());
    await press(codeSwitch());
    expect(shown(CONFIRM_OFF)).toBe(1);
    expect(codeSwitch()).toBeChecked();

    await press("取消");
    await settle(5000);
    expect(shown(CONFIRM_OFF)).toBe(0);
    expect(sent(server)).toEqual([]);

    await press(codeSwitch());
    const answer = holdNext(server.updatePublicShelf);
    await press("確定關掉");
    expect(shown(LOST)).toBe(0);
    await answer.pass();

    expect(sent(server)).toEqual([OFF]);
    expect(codeSwitch()).not.toBeChecked();
    expect(alerts()).toHaveLength(0);
  });

  it.each([
    { way: "on", shelf: open, checked: false, confirm: false },
    { way: "off", shelf: coded, checked: true, confirm: true },
  ])(
    "stays as it was when switching $way is refused, and says so",
    async ({ shelf, checked, confirm }) => {
      const server = await openShelf(shelf());
      server.updatePublicShelf.mockRejectedValueOnce(
        new ApiError("INVALID_PAYLOAD", "refused"),
      );

      await press(codeSwitch());
      if (confirm) await press("確定關掉");

      expect(screen.getByRole("alert")).toHaveTextContent(/^儲存失敗$/);
      expect(codeSwitch().getAttribute("aria-checked")).toBe(String(checked));
    },
  );
});

describe("PublicShareDialog · a code that disappeared", () => {
  /** Another device saved the shelf from a list without the code. */
  const dropCode = (server: ShelfServer) =>
    server.updatePublicShelf(USER_ID, "s1", OFF);

  it.each([
    { reply: "a title save", write: () => saveTitle("乙") },
    { reply: "a reset link", write: reset },
  ])("warns once the reply to $reply lacks it", async ({ write }) => {
    const server = await openShelf(coded());
    await dropCode(server);
    expect(shown(LOST)).toBe(0);

    await write();

    expect(codeSwitch()).not.toBeChecked();
    expect(alerts()).toHaveLength(1);
    expect(screen.getByRole("alert")).toHaveTextContent(LOST);

    await press(codeSwitch());
    await settle(WRITE_GAP_MS);
    expect(codeSwitch()).toBeChecked();
    expect(alerts()).toHaveLength(0);
  });

  it("keeps the warning through the book picker", async () => {
    const server = await openShelf(
      coded({ selectionMode: "explicit", bookIds: ["b1"] }),
    );
    await dropCode(server);
    await press("更換書籍");
    await press("確定（1 本）");
    await settle(WRITE_GAP_MS);
    await saveTitle("乙");
    expect(shown(LOST)).toBe(1);

    await press("更換書籍");
    expect(shown(LOST)).toBe(0);
    await press("返回上一頁");

    expect(shown(LOST)).toBe(1);
  });

  it("remembers a code that was switched on without a reply, once it shows up", async () => {
    const server = await openShelf(open());
    loseReply(server.updatePublicShelf);
    await press(codeSwitch());
    expect(codeSwitch()).not.toBeChecked();
    await settle(WRITE_GAP_MS);
    await saveTitle("乙");
    expect(codeSwitch()).toBeChecked();
    expect(shown(LOST)).toBe(0);

    await dropCode(server);
    await saveTitle("丙");

    expect(shown(LOST)).toBe(1);
  });

  it("still warns after a refused switch-off of its own", async () => {
    const server = await openShelf(coded());
    server.updatePublicShelf.mockRejectedValueOnce(
      new ApiError("INVALID_PAYLOAD", "refused"),
    );
    await press(codeSwitch());
    await press("確定關掉");
    expect(shown(LOST)).toBe(0);

    await dropCode(server);
    await saveTitle("乙");

    expect(shown(LOST)).toBe(1);
  });
});

describe("PublicShareDialog · showing and copying the code", () => {
  it("hides the code until 顯示密碼, and again after 隱藏密碼", async () => {
    await openShelf(coded());
    expectHidden();

    await press("顯示密碼");
    expectVisible(SHOWN_CODE);

    await press("隱藏密碼");
    expectHidden();
  });

  it("copies the bare code while it stays hidden, and says 已複製 for 2 seconds", async () => {
    await openShelf(coded());

    await press("複製密碼");

    expect(writeText.mock.calls).toEqual([[SHOWN_CODE]]);
    expectHidden();
    // One button only: the link's own keeps its name.
    expect(button("已複製")).toBeInTheDocument();
    expect(button("複製")).toBeInTheDocument();
    await settle(1999);
    expect(button("已複製")).toBeInTheDocument();
    await settle(1);
    expect(button("複製密碼")).toBeInTheDocument();
  });

  it("shows the code when it could not be copied, until it is hidden again", async () => {
    writeText.mockRejectedValue(new Error("denied"));
    await openShelf(coded());

    await press("複製密碼");

    expectVisible(SHOWN_CODE);
    expect(screen.getByRole("alert")).toHaveTextContent(
      /^複製失敗，請手動選取上面的密碼$/,
    );
    expect(shown("已複製")).toBe(0);

    await press("隱藏密碼");
    expectHidden();
    expect(alerts()).toHaveLength(0);
  });

  it("shows the new code after a reset, still visible", async () => {
    await openShelf(coded());
    await press("顯示密碼");

    await reset();

    expectVisible(SHOWN_NEW_CODE);
    expect(screen.getByDisplayValue(publicUrl("tok-new"))).toBeInTheDocument();
    expect(document.body.innerHTML).not.toContain(SHOWN_CODE);
  });

  // A reset on its way is about to replace the code, so the old one must not be handed out.
  it.each([
    { name: "is on the wire", earlier: async () => undefined, asked: 1 },
    {
      name: "waits for its turn",
      earlier: async () => {
        typeTitle("乙");
        await settle(1000);
      },
      asked: 0,
    },
  ])(
    "copies no code while a reset $name, but still shows it",
    async ({ earlier, asked }) => {
      const server = await openShelf(coded());
      await earlier();
      const answer = holdNext(server.resetPublicShelfToken);
      await press("重設網址");
      await press("確定重設");
      expect(server.resetPublicShelfToken).toHaveBeenCalledTimes(asked);

      expect(button("複製密碼")).toBeDisabled();
      await press("複製密碼");
      expect(writeText).not.toHaveBeenCalled();
      expect(button("顯示密碼")).toBeEnabled();
      await press("顯示密碼");
      expectVisible(SHOWN_CODE);

      await settle(WRITE_GAP_MS);
      await answer.pass();

      expect(button("複製密碼")).toBeEnabled();
      await press("複製密碼");
      expect(writeText.mock.calls).toEqual([[SHOWN_NEW_CODE]]);
    },
  );

  it.each([
    {
      way: "it was switched off and on",
      code: NEW_CODE,
      leave: async () => {
        await press(codeSwitch());
        await press("確定關掉");
        await settle(WRITE_GAP_MS);
        await press(codeSwitch());
        await settle(WRITE_GAP_MS);
      },
    },
    {
      way: "the book picker was open",
      code: CODE,
      leave: async () => {
        await press("更換書籍");
        await press("返回上一頁");
      },
    },
  ])("starts hidden again once $way", async ({ code, leave }) => {
    await openShelf(coded({ selectionMode: "explicit", bookIds: ["b1"] }));
    await press("顯示密碼");

    await leave();

    expectHidden(code);
  });

  it.each([
    { name: "no code", shelf: open },
    { name: "an unreadable one", shelf: () => coded({ accessCode: "" }) },
  ])("offers neither button for a shelf with $name", async ({ shelf }) => {
    await openShelf(shelf());

    expect(codeSwitch()).toBeInTheDocument();
    buttonGone("顯示密碼");
    buttonGone("隱藏密碼");
    buttonGone("複製密碼");
    expect(shown(MASK)).toBe(0);
  });
});

describe("PublicShareDialog · copying the link with the code", () => {
  it("copies the whole message from the card, and says what the button copies", async () => {
    await openList([coded()]);
    expect(cardOf("甲")).toHaveTextContent("需要密碼");
    const copy = button("複製「甲」的連結和密碼");
    expect(copy).toHaveTextContent(/^複製連結和密碼$/);

    await press(copy);

    expect(writeText.mock.calls).toEqual([
      [shareMessage("甲", LINK, SHOWN_CODE)],
    ]);
    expect(button("已複製")).toBeInTheDocument();
  });

  it("copies the saved title from the edit screen, never the one being typed", async () => {
    await openShelf(coded());
    typeTitle("還沒存的名稱");

    await press("複製");
    expect(writeText).toHaveBeenLastCalledWith(
      shareMessage("甲", LINK, SHOWN_CODE),
    );
    expectHidden();

    await settle(1000 + WRITE_GAP_MS);
    await settle(2000);
    await press("複製");
    expect(writeText).toHaveBeenLastCalledWith(
      shareMessage("還沒存的名稱", LINK, SHOWN_CODE),
    );
  });

  it.each([
    { name: "no code", shelf: open, protectedChip: false },
    {
      name: "an unreadable code",
      shelf: () => coded({ accessCode: "" }),
      protectedChip: true,
    },
  ])(
    "copies the bare link of a shelf with $name",
    async ({ shelf, protectedChip }) => {
      await openList([shelf()]);
      expect(within(cardOf("甲")).queryAllByText("需要密碼")).toHaveLength(
        protectedChip ? 1 : 0,
      );
      expect(button("複製「甲」的連結")).toHaveTextContent(/^複製連結$/);

      await press("複製「甲」的連結");
      await openEdit("甲");
      await press("複製");

      expect(writeText.mock.calls).toEqual([[LINK], [LINK]]);
    },
  );

  it.each([
    {
      name: "a code, on the card",
      shelf: coded,
      copy: () => press("複製「甲」的連結和密碼"),
      message: "複製失敗，請按「編輯」，手動選取裡面的連結和密碼",
    },
    {
      name: "a code, on the edit screen",
      shelf: coded,
      copy: async () => {
        await openEdit("甲");
        await press("複製");
      },
      message: "複製失敗，請先按「顯示密碼」，再手動選取上面的連結和密碼",
    },
    {
      name: "no code, on the card",
      shelf: open,
      copy: () => press("複製「甲」的連結"),
      message: "複製失敗，請按「編輯」，手動選取裡面的連結",
    },
    {
      name: "no code, on the edit screen",
      shelf: open,
      copy: async () => {
        await openEdit("甲");
        await press("複製");
      },
      message: "複製失敗，請手動選取上面的連結",
    },
  ])(
    "says what to select by hand when copying failed: $name",
    async ({ shelf, copy, message }) => {
      writeText.mockRejectedValue(new Error("denied"));
      await openList([shelf()]);

      await copy();

      expect(alerts().map((alert) => alert.textContent)).toEqual([message]);
      expect(shown("已複製")).toBe(0);
    },
  );
});

describe("PublicShareDialog · changing the code by resetting the link", () => {
  const expired = (overrides: Partial<PublicShelf> = {}) =>
    makeExpiredShelf({
      shelfId: "s1",
      title: "甲",
      accessCode: CODE,
      ...overrides,
    });

  it.each([
    {
      name: "a live shelf",
      shelf: coded,
      hint: "想換密碼，請按下面的「重設網址」。網址也會跟著變，要把新的連結和密碼重新傳給朋友。",
    },
    {
      name: "an expired shelf",
      shelf: expired,
      hint: "想換密碼，請先重新開放，再按「重設網址」。網址也會跟著變，要把新的連結和密碼重新傳給朋友。",
    },
  ])("says beside the code of $name that the URL changes too", async (row) => {
    await openShelf(row.shelf());

    expect(shown(row.hint)).toBe(1);
  });

  it.each([
    { name: "a code", shelf: coded, renewsCode: true },
    {
      name: "an unreadable code",
      shelf: () => coded({ accessCode: "" }),
      renewsCode: true,
    },
    { name: "no code", shelf: open, renewsCode: false },
  ])(
    "asks before resetting a shelf with $name, naming all that changes",
    async ({ shelf, renewsCode }) => {
      const server = await openShelf(shelf());
      await press("重設網址");

      const effect = renewsCode
        ? "舊連結會馬上失效，密碼也會換新，要把新的連結和密碼重新傳給朋友。"
        : "舊連結會馬上失效，要把新連結重新傳給朋友。";
      expect(shown(`確定重設「甲」的網址？${effect}`)).toBe(1);
      expect(server.resetPublicShelfToken).not.toHaveBeenCalled();
      await press("確定重設");

      expect(
        screen.getByDisplayValue(publicUrl("tok-new")),
      ).toBeInTheDocument();
      expect(codeSwitch().getAttribute("aria-checked")).toBe(
        String(renewsCode),
      );
      if (renewsCode) await press("顯示密碼");
      expect(shown(`密碼：${SHOWN_NEW_CODE}`)).toBe(renewsCode ? 1 : 0);
    },
  );

  it.each([
    {
      name: "a live shelf",
      shelf: () => coded({ accessCode: "" }),
      warning: UNREADABLE,
    },
    {
      name: "an expired shelf",
      shelf: () => expired({ accessCode: "" }),
      warning:
        "密碼讀不到了。請先重新開放，再按「重設網址」換一組新的連結和密碼。",
    },
  ])(
    "says how to replace the unreadable code of $name, which still counts as on",
    async ({ shelf, warning }) => {
      await openShelf(shelf());

      expect(codeSwitch()).toBeChecked();
      expect(shown(warning)).toBe(1);
      expect(shown(LOST)).toBe(0);
    },
  );
});

/** See the header: here a stored code protects nothing. */
describe("PublicShareDialog · a server that does not check access codes", () => {
  it("shows no trace of a code it still returns, and never sends the switch", async () => {
    const server = await openList([coded()], false);
    const expectOpen = () => {
      expect(screen.queryByText("需要密碼")).not.toBeInTheDocument();
      expect(document.body.innerHTML).not.toContain("密碼");
    };
    expectOpen();
    await press("複製「甲」的連結");
    expect(writeText.mock.calls).toEqual([[LINK]]);

    await openEdit("甲");
    expect(screen.queryByRole("switch")).not.toBeInTheDocument();
    expectOpen();
    // The replies to both writes carry the stored code again.
    await saveTitle("乙");
    await reset();
    await press("重設網址");
    expectOpen();
    await press("返回書單列表");

    expect(cardOf("乙")).toBeInTheDocument();
    expectOpen();
    expect(sent(server)).toEqual([{ title: "乙" }]);
  });

  it("offers no option while creating, and sends no field", async () => {
    const server = await openList([], false);
    await press("建立書單");
    typeTitle("新的");
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
    await press("建立書單");

    expect(server.createPublicShelf.mock.calls.map(([, body]) => body)).toEqual(
      [{ title: "新的", expiresDays: 30 }],
    );
  });

  // See the header → "Unconfirmed edits".
  it("keeps one shelf's unconfirmed edit through a reply about another shelf", async () => {
    const first = open();
    const second = coded({ shelfId: "s2", title: "乙" });
    const server = createShelfServer({ shelves: [first, second] });
    const { result } = renderHook(() => {
      const list = usePublicShelfList({
        userId: USER_ID,
        apiClient: server.client,
      });
      const shelf = list.shelves.find((s) => s.shelfId === "s1") ?? first;
      const editor = usePublicShelfEditor({ shelf, update: list.update });
      return { list, editor };
    });
    await settle();
    loseReply(server.updatePublicShelf);
    act(() => result.current.editor.setExpiresDays(7));
    await settle();
    // Back to the listed value, whose save is lost too: only the memory of the lost ones is left.
    loseReply(server.updatePublicShelf);
    act(() => result.current.editor.setExpiresDays(30));
    await settle(WRITE_GAP_MS);
    expect(result.current.editor.hasUnsavedChanges).toBe(true);

    act(() => void result.current.list.update("s2", { title: "丙" }));
    await settle(WRITE_GAP_MS);

    const updated = result.current.list.shelves.find((s) => s.shelfId === "s2");
    expect(updated?.title).toBe("丙");
    expect(updated).not.toHaveProperty("accessCode");
    expect(result.current.editor.hasUnsavedChanges).toBe(true);
  });
});
