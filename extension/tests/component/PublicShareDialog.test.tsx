import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { PublicShareDialog } from "@/dialog/PublicShareDialog";
import { ApiClient, ApiError, BoolFlag } from "@/api/client";
import {
  publicShelfErrorMessage,
  publicShelfSaveErrorMessage,
  UNSAVED_NOTICE,
  BLANK_TITLE_MESSAGE,
} from "@/dialog/publicShareMessages";
import {
  button,
  cardOf,
  chooseExpiry,
  createShelfServer,
  holdNext,
  installShelfClock,
  makeBook,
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
} from "./helpers/publicShelfHarness";

/**
 * PublicShareDialog: its screens (list, create, edit, picker) driven end to end against a stateful
 * stand-in for the API. The write order and the leave-the-screen rules are in
 * `PublicShareDialog.writeSync.test.tsx`, writes of unknown outcome and the re-read of the list in
 * `PublicShareDialog.recheck.test.tsx`, the edit screen's own rules in `PublicShareEdit.test.tsx`.
 *
 * Fake timers run in every case, so `findBy*` / `waitFor` are forbidden here: they would poll a frozen
 * clock. `settle()` flushes effects and replies, `settle(ms)` also lets time pass. The write queue is
 * shared by the whole file; `installShelfClock` runs it dry between cases.
 *
 * Refused writes: a refused write never advances the UI past what the server confirmed, and its reason
 * reaches the user in 繁體中文. Copy is asserted through the production builders in
 * `publicShareMessages` (literals pinned in that module's own unit test), except the one
 * production-literal assertion marked in that block.
 *
 * Old server: a server that sends no `maxShelves` ignores `selectionMode` and `bookIds`, so a
 * hand-picked shelf sent to it would publish every shared book. Neither field may ever leave.
 */

installShelfClock();

const TITLE = "小明 的公開書櫃";

/** Modal keyboard model (twin of the PWA's): focus moves in on open and back to the opener on close,
 *  Escape closes, Tab / Shift+Tab wrap inside the panel and come back in from outside it. */
describe("PublicShareDialog · modal focus management", () => {
  let opener: HTMLButtonElement;

  beforeEach(() => {
    opener = document.createElement("button");
    opener.textContent = "公開分享";
    document.body.appendChild(opener);
    opener.focus();
  });

  afterEach(() => {
    opener.remove();
  });

  /** Press Tab on `target`; `true` = left to the browser, which jsdom does not imitate. */
  const pressTab = (target: Element, shiftKey = false) =>
    fireEvent.keyDown(target, { key: "Tab", shiftKey });

  /** Drop the focus to <body>, as the browser does when the focused button is disabled or removed. */
  function dropFocus() {
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    expect(document.body).toHaveFocus();
  }

  it("exposes modal semantics on the focusable dialog container", async () => {
    await openDialog(createShelfServer());

    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(dialog).toHaveAttribute("aria-label", "公開書櫃分享");
    expect(dialog).toHaveAttribute("tabindex", "-1");
  });

  it("keeps the focus on the dialog container after opening, not on the list's title", async () => {
    await openDialog(createShelfServer({ shelves: [makeShelf()] }));

    expect(document.activeElement).toBe(screen.getByRole("dialog"));
  });

  it("restores focus to the opener when the dialog unmounts", async () => {
    const { unmount } = await openDialog(createShelfServer());
    expect(document.activeElement).not.toBe(opener);

    unmount();

    expect(document.activeElement).toBe(opener);
  });

  it("moves the focus to the title of every screen that replaces another", async () => {
    await openDialog(createShelfServer({ shelves: [makeShelf()] }));
    const expectFocusOnTitle = (name: string) =>
      expect(screen.getByRole("heading", { name })).toHaveFocus();

    await press("建立書單");
    expectFocusOnTitle("建立書單");
    fireEvent.click(sourceRadio(/自選書籍/));
    await press("挑選書籍");
    expectFocusOnTitle("挑選書籍");
    await press("返回上一頁");
    expectFocusOnTitle("建立書單");
    await press("返回書單列表");
    expectFocusOnTitle("公開書櫃分享");
    await openEdit(TITLE);
    expectFocusOnTitle("編輯書單");
  });

  it("calls onClose on Escape, and not on other keys", async () => {
    const { onClose } = await openDialog(createShelfServer());

    fireEvent.keyDown(window, { key: "Enter" });
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("calls onClose on Escape pressed inside a form field (the key bubbles to window)", async () => {
    const { onClose } = await openDialog(
      createShelfServer({ shelves: [makeShelf()] }),
    );
    await openEdit(TITLE);

    fireEvent.keyDown(titleInput(), { key: "Escape" });

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("stops listening for Escape once unmounted", async () => {
    const { onClose, unmount } = await openDialog(createShelfServer());

    unmount();
    fireEvent.keyDown(window, { key: "Escape" });

    expect(onClose).not.toHaveBeenCalled();
  });

  /** First and last Tab stop of the list and of the edit screen. */
  const SCREENS = [
    { name: "list", first: "關閉", last: `編輯「${TITLE}」` },
    { name: "edit", first: "返回書單列表", last: "關閉公開分享" },
  ];

  async function openScreen(name: string) {
    await openDialog(createShelfServer({ shelves: [makeShelf()] }));
    if (name === "edit") await openEdit(TITLE);
  }

  it.each(SCREENS)(
    "wraps Tab from the last control of the $name screen back to the first",
    async ({ name, first, last }) => {
      await openScreen(name);
      button(last).focus();

      // fireEvent returns false when the trap called preventDefault().
      expect(fireEvent.keyDown(button(last), { key: "Tab" })).toBe(false);

      expect(document.activeElement).toBe(button(first));
    },
  );

  it.each(SCREENS)(
    "wraps Shift+Tab from the first control of the $name screen to the last",
    async ({ name, first, last }) => {
      await openScreen(name);
      button(first).focus();

      expect(
        fireEvent.keyDown(button(first), { key: "Tab", shiftKey: true }),
      ).toBe(false);

      expect(document.activeElement).toBe(button(last));
    },
  );

  it("wraps Shift+Tab from the dialog container to the last focusable control", async () => {
    await openScreen("list");
    const dialog = screen.getByRole("dialog");
    expect(document.activeElement).toBe(dialog);

    expect(fireEvent.keyDown(dialog, { key: "Tab", shiftKey: true })).toBe(
      false,
    );

    expect(document.activeElement).toBe(button(`編輯「${TITLE}」`));
  });

  it.each(SCREENS)(
    "brings Tab and Shift+Tab back into the $name screen after the focus fell to <body>",
    async ({ name, first, last }) => {
      await openScreen(name);

      dropFocus();
      expect(pressTab(document.body)).toBe(false);
      expect(button(first)).toHaveFocus();

      dropFocus();
      expect(pressTab(document.body, true)).toBe(false);
      expect(button(last)).toHaveFocus();
    },
  );

  it("still brings Tab back when the page stops the event", async () => {
    const stop = (e: Event) => e.stopPropagation();
    document.addEventListener("keydown", stop, true);
    try {
      await openScreen("list");
      dropFocus();

      pressTab(document.body);

      expect(button("關閉")).toHaveFocus();
    } finally {
      document.removeEventListener("keydown", stop, true);
    }
  });

  it("stops trapping Tab once unmounted", async () => {
    const { unmount } = await openDialog(createShelfServer());
    dropFocus();
    expect(pressTab(document.body)).toBe(false);

    unmount();
    dropFocus();

    expect(pressTab(document.body)).toBe(true);
    expect(document.body).toHaveFocus();
  });

  // A title is focused by script only: inside the dialog, but not one of the Tab stops.
  it("leaves Tab and Shift+Tab from a title between two controls to the browser", async () => {
    await openScreen("edit");
    const title = screen.getByRole("heading", { name: "編輯書單" });
    expect(title).toHaveFocus();

    expect(pressTab(title)).toBe(true);
    expect(pressTab(title, true)).toBe(true);
    expect(title).toHaveFocus();
  });

  it("wraps Shift+Tab from a title with no 返回 before it to the last control", async () => {
    await openScreen("edit");
    await press("返回書單列表");
    const title = screen.getByRole("heading", { name: "公開書櫃分享" });
    expect(title).toHaveFocus();
    expect(pressTab(title)).toBe(true);

    expect(pressTab(title, true)).toBe(false);

    expect(button(`編輯「${TITLE}」`)).toHaveFocus();
  });

  // Negative companion: away from the edges the browser's own Tab order applies.
  it("leaves Tab between two inner controls to the browser", async () => {
    await openScreen("edit");
    titleInput().focus();

    expect(fireEvent.keyDown(titleInput(), { key: "Tab" })).toBe(true);
    expect(document.activeElement).toBe(titleInput());
  });

  it("labels the icon-only close button 關閉 and closes through it", async () => {
    const { onClose } = await openDialog(createShelfServer());

    expect(button("關閉")).toHaveAttribute("type", "button");
    await press("關閉");

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("closes on a backdrop click but not on a click inside the panel", async () => {
    const { onClose } = await openDialog(createShelfServer());
    const dialog = screen.getByRole("dialog");

    fireEvent.click(dialog);
    expect(onClose).not.toHaveBeenCalled();

    const backdrop = dialog.parentElement;
    if (!backdrop) throw new Error("dialog has no backdrop");
    fireEvent.click(backdrop);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  describe("mounted inside an open shadow root", () => {
    let host: HTMLDivElement;

    beforeEach(() => {
      host = document.createElement("div");
      document.body.appendChild(host);
    });

    afterEach(() => {
      host.remove();
    });

    /** The dialog in a shadow root, with its first and last Tab stop. */
    async function openInShadow() {
      const shadowRoot = host.attachShadow({ mode: "open" });
      const container = document.createElement("div");
      shadowRoot.append(container);
      await openDialog(createShelfServer({ shelves: [makeShelf()] }), {
        container,
      });
      const { getByRole } = within(container);
      return {
        shadowRoot,
        first: getByRole("button", { name: "關閉" }),
        last: getByRole("button", { name: `編輯「${TITLE}」` }),
      };
    }

    it("keeps Tab inside, and brings it back from outside", async () => {
      const { shadowRoot, first, last } = await openInShadow();
      last.focus();

      expect(pressTab(last)).toBe(false);
      expect(shadowRoot.activeElement).toBe(first);
      // Not the last stop, so the browser moves on from here.
      expect(pressTab(first)).toBe(true);

      first.blur();
      expect(shadowRoot.activeElement).toBeNull();
      expect(pressTab(document.body, true)).toBe(false);
      expect(shadowRoot.activeElement).toBe(last);
    });

    // ReauthModal opens over this dialog in the same shadow root, and its fields must be reachable.
    it("leaves Tab alone while another modal is open on top of it", async () => {
      const { shadowRoot, first } = await openInShadow();
      const above = document.createElement("div");
      above.setAttribute("aria-modal", "true");
      const field = document.createElement("input");
      above.append(field);
      shadowRoot.append(above);
      field.focus();

      expect(pressTab(field)).toBe(true);
      expect(pressTab(field, true)).toBe(true);
      expect(shadowRoot.activeElement).toBe(field);

      above.remove();
      expect(pressTab(document.body)).toBe(false);
      expect(shadowRoot.activeElement).toBe(first);
    });

    // `document.activeElement` is retargeted to the shadow host here; reading it instead of
    // `getRootNode().activeElement` would capture the host, and focus would never return to 公開分享.
    it("captures the shadow-DOM opener and restores focus to it on unmount", async () => {
      const shadowRoot = host.attachShadow({ mode: "open" });
      const shadowOpener = document.createElement("button");
      const container = document.createElement("div");
      shadowRoot.append(shadowOpener, container);
      shadowOpener.focus();

      const { unmount } = await openDialog(createShelfServer(), { container });
      const dialog = shadowRoot.querySelector('[role="dialog"]');
      expect(dialog).not.toBeNull();
      expect(shadowRoot.activeElement).toBe(dialog);

      unmount();

      expect(shadowRoot.activeElement).toBe(shadowOpener);
    });
  });
});

/** jsdom applies no stylesheet, so the shared component classes are the observable contract. */
describe("PublicShareDialog · shared control classes", () => {
  it("opts the title input and the expires select into the shared .moo-form-input base", async () => {
    await openDialog(createShelfServer());
    await press("建立書單");

    const input = titleInput();
    expect(input).toHaveClass("moo-form-input");
    expect(input).not.toHaveClass("moo-form-input--select");
    const select = screen.getByLabelText("過期時間");
    expect(select).toHaveClass("moo-form-input");
    expect(select).toHaveClass("moo-form-input--select");
  });

  it("opts the close and the create button into the shared button base", async () => {
    await openDialog(createShelfServer());

    expect(button("關閉")).toHaveClass("moo-button", "moo-button--ghost-icon");
    const create = button("建立書單");
    expect(create).toHaveClass("moo-button", "moo-button--sm");
    // The default (primary) variant carries no colour modifier.
    expect(create.className).not.toMatch(/--(ghost|outline)/);
  });

  it.each([
    { name: "重設網址", modifier: "moo-button--ghost" },
    { name: "關閉公開分享", modifier: "moo-button--outline-danger" },
  ])(
    "opts the $name action into the shared $modifier button base",
    async ({ name, modifier }) => {
      await openDialog(createShelfServer({ shelves: [makeShelf()] }));
      await openEdit(TITLE);

      expect(button(name)).toHaveClass("moo-button", modifier);
    },
  );
});

describe("PublicShareDialog · loading", () => {
  it("shows neither shelves nor the empty state until both reads answered", async () => {
    const server = createShelfServer({ shelves: [makeShelf()] });
    const books = holdNext(server.getPersonalBooks);
    await openDialog(server);

    expect(screen.getByText("載入中...")).toBeInTheDocument();
    expect(screen.queryByText(TITLE)).not.toBeInTheDocument();
    expect(screen.queryByText("還沒有分享書單")).not.toBeInTheDocument();

    await books.pass();
    expect(cardOf(TITLE)).toHaveTextContent("2 本");
    expect(screen.queryByText("載入中...")).not.toBeInTheDocument();
  });

  it("reports a refused shelf list in 繁體中文 instead of the bare 載入失敗 placeholder", async () => {
    const error = new ApiError("USER_NOT_FOUND", "user not found");
    const server = createShelfServer();
    server.listPublicShelves.mockRejectedValueOnce(error);
    await openDialog(server);

    expect(screen.getByRole("alert")).toHaveTextContent(
      publicShelfErrorMessage(error, "載入失敗"),
    );
    expect(screen.queryByText("載入失敗")).not.toBeInTheDocument();
  });

  // Through the real client: the reply is refused where it arrives, not while it is rendered.
  it("shows 載入失敗 with 重試 for a malformed shelf list", async () => {
    const shelf = makeShelf();
    let shelves: unknown[] = [shelf, { ...shelf, expiresAt: {} }];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        const data = url.endsWith("/public-shelf")
          ? { shelves, maxShelves: 5 }
          : null;
        return { ok: true, status: 200, json: async () => ({ data }) };
      }),
    );
    try {
      await openDialog({ client: new ApiClient("https://api.example.com") });

      expect(screen.getByText("載入失敗")).toBeInTheDocument();
      expect(screen.queryByText(TITLE)).not.toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: "建立書單" }),
      ).not.toBeInTheDocument();

      shelves = [shelf];
      await press("重試");
      expect(cardOf(TITLE)).toBeInTheDocument();
      expect(screen.queryByText("載入失敗")).not.toBeInTheDocument();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  // `getPersonalBooks` never throws: read as data, its `{ error }` would show every shelf as 0 本.
  it("treats an { error } reply to the books read as a load failure, not as zero books", async () => {
    const server = createShelfServer({ shelves: [makeShelf()] });
    server.getPersonalBooks.mockResolvedValueOnce({
      error: { code: "NETWORK_ERROR", message: "fetch failed" },
    });
    await openDialog(server);

    expect(screen.getByRole("alert")).toHaveTextContent(
      publicShelfErrorMessage(
        new ApiError("NETWORK_ERROR", "fetch failed"),
        "載入失敗",
      ),
    );
    expect(screen.queryByText(/0 本/)).not.toBeInTheDocument();
    expect(screen.queryByText(TITLE)).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "建立書單" }),
    ).not.toBeInTheDocument();
  });

  it("reads both again on 重試 and keeps the focus inside the dialog", async () => {
    const server = createShelfServer({ shelves: [makeShelf()] });
    server.getPersonalBooks.mockResolvedValueOnce({
      error: { code: "NETWORK_ERROR", message: "fetch failed" },
    });
    await openDialog(server);
    button("重試").focus();

    await press("重試");

    expect(server.listPublicShelves).toHaveBeenCalledTimes(2);
    expect(server.getPersonalBooks).toHaveBeenCalledTimes(2);
    expect(cardOf(TITLE)).toHaveTextContent("2 本");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByRole("dialog")).toHaveFocus();
  });

  // Positive companion of the { error } case: `data: null` is an account that never saved a book list.
  it("opens normally for an account with no saved book list", async () => {
    const server = createShelfServer({ shelves: [makeShelf()] });
    server.getPersonalBooks.mockResolvedValueOnce({ data: null });
    await openDialog(server);

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(cardOf(TITLE)).toHaveTextContent("0 本");
  });

  it("drops the previous account's late reply after the account changed", async () => {
    const server = createShelfServer({ shelves: [makeShelf()] });
    const oldBooks = holdNext(server.getPersonalBooks);
    const { switchUser } = await openDialog(server);
    server.listPublicShelves.mockResolvedValueOnce({
      shelves: [makeShelf({ title: "小華 的書單" })],
      maxShelves: 5,
    });
    await switchUser("user-2");
    expect(cardOf("小華 的書單")).toBeInTheDocument();

    await oldBooks.pass();

    expect(cardOf("小華 的書單")).toBeInTheDocument();
    expect(screen.queryByText(TITLE)).not.toBeInTheDocument();
  });
});

describe("PublicShareDialog · shelf list", () => {
  it("lists shelves newest first, an expired one in its own place, with type and count", async () => {
    const now = Date.now();
    await openDialog(
      createShelfServer({
        books: [
          makeBook("b1"),
          makeBook("b2"),
          makeBook("b3", { isShared: BoolFlag.FALSE }),
        ],
        shelves: [
          makeShelf({ shelfId: "s1", title: "最舊", createdAt: now - 3000 }),
          makeExpiredShelf({
            shelfId: "s2",
            title: "過期的",
            createdAt: now - 2000,
          }),
          makeShelf({
            shelfId: "s3",
            title: "最新",
            createdAt: now - 1000,
            selectionMode: "explicit",
            bookIds: ["b2", "b3"],
            expiresAt: null,
            expiresDays: null,
          }),
        ],
      }),
    );

    const cards = screen.getAllByRole("listitem");
    const titles = cards.map(
      (card) => within(card).getByText(/^(最新|過期的|最舊)$/).textContent,
    );
    expect(titles).toEqual(["最新", "過期的", "最舊"]);
    expect(cards[0]).toHaveTextContent("自選書籍");
    // b3 is picked but not shared, so the public page shows one book.
    expect(cards[0]).toHaveTextContent("1 本 ・ 永久有效");
    expect(cards[1]).toHaveTextContent("已過期");
    expect(cards[2]).toHaveTextContent("所有已開放的書");
    expect(cards[2]).toHaveTextContent(/2 本 ・ .+ 到期/);
    expect(cards[2]).not.toHaveTextContent("已過期");
  });

  it.each([
    {
      name: "an all-shared shelf with nothing shared",
      selection: { selectionMode: "all-shared" as const },
      expected: "目前沒有已開放的書，朋友打開連結會看不到任何書。",
    },
    {
      name: "picks that are all not shared now",
      selection: {
        selectionMode: "explicit" as const,
        bookIds: ["b1", "b2", "gone"],
      },
      expected: "你選的 2 本書都已取消開放，朋友打開連結會看不到任何書。",
    },
    {
      name: "picks that all left the personal shelf",
      selection: { selectionMode: "explicit" as const, bookIds: ["gone"] },
      expected: "你選的書都不在個人書櫃裡了，請按「編輯」重新挑選。",
    },
  ])("explains why the page is empty for $name", async (testCase) => {
    await openDialog(
      createShelfServer({
        books: [
          makeBook("b1", { isShared: BoolFlag.FALSE }),
          makeBook("b2", { isShared: BoolFlag.FALSE }),
        ],
        shelves: [makeShelf(testCase.selection)],
      }),
    );

    expect(cardOf(TITLE)).toHaveTextContent("0 本");
    expect(cardOf(TITLE)).toHaveTextContent(testCase.expected);
  });

  it("stops at the server's limit, expired shelves included", async () => {
    const shelves = [1, 2, 3, 4].map((n) =>
      makeShelf({ shelfId: `s${n}`, title: `書單 ${n}` }),
    );
    const last = makeExpiredShelf({ shelfId: "s5", title: "書單 5" });
    await openDialog(createShelfServer({ shelves: [...shelves, last] }));

    expect(screen.getByText("5 / 5")).toBeInTheDocument();
    expect(button("建立書單")).toBeDisabled();
    expect(button("建立書單")).toHaveAccessibleDescription(
      "最多 5 份，現在已經滿了。想建立新的，請先到「編輯」關閉或刪除一份。",
    );
  });

  it("still offers 建立書單 one below the limit", async () => {
    const shelves = [1, 2, 3, 4].map((n) =>
      makeShelf({ shelfId: `s${n}`, title: `書單 ${n}` }),
    );
    await openDialog(createShelfServer({ shelves }));

    expect(button("建立書單")).toBeEnabled();
    expect(screen.queryByText(/現在已經滿了/)).not.toBeInTheDocument();
  });
});

describe("PublicShareDialog · copying a link", () => {
  let writeText: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
  });

  afterEach(() => {
    Reflect.deleteProperty(navigator, "clipboard");
  });

  it.each([
    { where: "a list card", onEdit: false, name: `複製「${TITLE}」的連結` },
    { where: "the edit screen", onEdit: true, name: "複製" },
  ])(
    "shows 已複製 for 2 seconds after copying from $where",
    async ({ onEdit, name }) => {
      await openDialog(createShelfServer({ shelves: [makeShelf()] }));
      if (onEdit) await openEdit(TITLE);

      await press(name);
      expect(writeText).toHaveBeenCalledWith(publicUrl("tok-abc"));
      expect(button("已複製")).toBeInTheDocument();

      await settle(1999);
      expect(button("已複製")).toBeInTheDocument();
      await settle(1);
      expect(button(name)).toBeInTheDocument();
    },
  );

  it.each([
    {
      where: "a list card",
      onEdit: false,
      name: `複製「${TITLE}」的連結`,
      expected: "複製失敗，請按「編輯」，手動選取裡面的連結",
    },
    {
      where: "the edit screen",
      onEdit: true,
      name: "複製",
      expected: "複製失敗，請手動選取上面的連結",
    },
  ])(
    "never claims 已複製 when $where could not copy",
    async ({ onEdit, name, expected }) => {
      writeText.mockRejectedValue(new Error("denied"));
      await openDialog(createShelfServer({ shelves: [makeShelf()] }));
      if (onEdit) await openEdit(TITLE);

      await press(name);

      expect(screen.getByRole("alert")).toHaveTextContent(expected);
      expect(screen.queryByText("已複製")).not.toBeInTheDocument();
    },
  );
});

describe("PublicShareDialog · reopening from a card", () => {
  const twoExpired = () => [
    makeExpiredShelf({ shelfId: "s1", title: "甲", expiresDays: 7 }),
    makeExpiredShelf({ shelfId: "s2", title: "乙" }),
  ];

  it("offers no copy button for a link that does not open", async () => {
    await openDialog(createShelfServer({ shelves: twoExpired() }));

    expect(cardOf("甲")).toHaveTextContent(
      "重新開放後，同一個連結可以再用 7 天。",
    );
    expect(
      screen.queryByRole("button", { name: "複製「甲」的連結" }),
    ).not.toBeInTheDocument();
  });

  it("sends the shelf's own unchanged expiresDays and holds only that card meanwhile", async () => {
    const server = createShelfServer({ shelves: twoExpired() });
    await openDialog(server);
    const write = holdNext(server.updatePublicShelf);

    await press("重新開放「甲」");

    expect(server.updatePublicShelf).toHaveBeenCalledWith(USER_ID, "s1", {
      expiresDays: 7,
    });
    expect(button("重新開放「甲」")).toBeDisabled();
    expect(button("重新開放「甲」")).toHaveTextContent("重新開放中…");
    expect(button("編輯「甲」")).toBeDisabled();
    expect(button("重新開放「乙」")).toBeEnabled();
    expect(button("編輯「乙」")).toBeEnabled();

    await write.pass();
    expect(cardOf("甲")).not.toHaveTextContent("已過期");
    expect(button("複製「甲」的連結")).toBeInTheDocument();
    expect(cardOf("乙")).toHaveTextContent("已過期");
  });

  it("keeps a refused card expired and says why inside it", async () => {
    const error = new ApiError("FORBIDDEN", "not your shelf");
    const server = createShelfServer({ shelves: twoExpired() });
    server.updatePublicShelf.mockRejectedValueOnce(error);
    await openDialog(server);

    await press("重新開放「甲」");

    expect(within(cardOf("甲")).getByRole("alert")).toHaveTextContent(
      publicShelfErrorMessage(error, "重新開放失敗"),
    );
    expect(cardOf("甲")).toHaveTextContent("已過期");
    expect(button("重新開放「甲」")).toBeEnabled();
    expect(within(cardOf("乙")).queryByRole("alert")).toBeNull();
  });
});

/** See the header → "Old server". */
describe("PublicShareDialog · server without maxShelves", () => {
  /** Every body of every write that carries one. */
  const sentBodies = (server: ReturnType<typeof createShelfServer>) => [
    ...server.createPublicShelf.mock.calls.map(([, body]) => body),
    ...server.updatePublicShelf.mock.calls.map(([, , body]) => body),
  ];

  it("creates the one shelf without offering or sending a book selection", async () => {
    const server = createShelfServer({ maxShelves: null });
    await openDialog(server);
    expect(screen.getByText(/目前只能建立 1 份/)).toHaveTextContent(
      "伺服器更新後才能建立多份書單。",
    );

    await press("建立書單");
    expect(screen.queryByRole("radio")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "挑選書籍" }),
    ).not.toBeInTheDocument();
    await press("建立書單");

    expect(sentBodies(server)).toEqual([{ title: TITLE, expiresDays: 30 }]);
    expect(screen.getByText("1 / 1")).toBeInTheDocument();
    expect(button("建立書單")).toBeDisabled();
    expect(button("建立書單")).toHaveAccessibleDescription(
      "伺服器更新後才能建立多份書單。",
    );
  });

  it("edits the shelf without a way to change its books, and sends no selection", async () => {
    const server = createShelfServer({
      maxShelves: null,
      shelves: [makeShelf()],
    });
    await openDialog(server);
    await openEdit(TITLE);

    expect(screen.getByText("所有已開放的書，共 2 本")).toBeInTheDocument();
    expect(screen.queryByRole("radio")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /挑選書籍|更換書籍/ }),
    ).not.toBeInTheDocument();

    typeTitle("新名稱");
    await settle(1000);
    await settle(WRITE_GAP_MS);
    await chooseExpiry("7");
    expect(sentBodies(server)).toEqual([
      { title: "新名稱" },
      { expiresDays: 7 },
    ]);
  });

  // Positive companion: the same screens do offer the choice when the server sends a limit.
  it("offers the choice on both screens of a server that sends maxShelves", async () => {
    await openDialog(createShelfServer({ shelves: [makeShelf()] }));

    await press("建立書單");
    expect(screen.getAllByRole("radio")).toHaveLength(2);
    await press("返回書單列表");
    await openEdit(TITLE);
    expect(screen.getAllByRole("radio")).toHaveLength(2);
  });
});

describe("PublicShareDialog · creating a shelf", () => {
  it("prefills the name for the first shelf only", async () => {
    const server = createShelfServer();
    await openDialog(server);
    await press("建立書單");
    expect(titleInput()).toHaveValue(TITLE);

    await press("建立書單");
    await press("建立書單");
    expect(titleInput()).toHaveValue("");
    expect(button("建立書單")).toBeDisabled();
  });

  it("puts the new shelf on top, marked, until the list is left", async () => {
    const server = createShelfServer({ shelves: [makeShelf()] });
    await openDialog(server);
    await press("建立書單");
    typeTitle("推薦書單");
    await press("建立書單");

    expect(server.createPublicShelf).toHaveBeenCalledWith(USER_ID, {
      title: "推薦書單",
      expiresDays: 30,
    });
    const notice = "書單建立好了，複製連結就能分享。";
    expect(screen.getByText(notice)).toBeInTheDocument();
    expect(screen.getAllByRole("listitem")[0]).toBe(cardOf("推薦書單"));
    const freshClass = cardOf("推薦書單").className;
    expect(freshClass).not.toBe(cardOf(TITLE).className);

    await openEdit(TITLE);
    await press("返回書單列表");
    expect(screen.queryByText(notice)).not.toBeInTheDocument();
    expect(cardOf("推薦書單").className).toBe(cardOf(TITLE).className);
    expect(cardOf("推薦書單").className).not.toBe(freshClass);
  });

  it("sends the picked books, and only after at least one was picked", async () => {
    const server = createShelfServer();
    await openDialog(server);
    await press("建立書單");
    typeTitle("推薦書單");
    await chooseExpiry("null");
    fireEvent.click(sourceRadio(/自選書籍/));
    expect(button("建立書單")).toBeDisabled();
    expect(screen.getByText("先挑至少 1 本書，才能建立。")).toBeInTheDocument();

    await press("挑選書籍");
    fireEvent.click(screen.getByRole("checkbox", { name: /書 b2/ }));
    await press("確定（1 本）");

    // The draft survived the picker.
    expect(titleInput()).toHaveValue("推薦書單");
    expect(screen.getByText("已選 1 本")).toBeInTheDocument();
    await press("建立書單");
    expect(server.createPublicShelf).toHaveBeenCalledWith(USER_ID, {
      title: "推薦書單",
      expiresDays: null,
      selectionMode: "explicit",
      bookIds: ["b2"],
    });
    expect(cardOf("推薦書單")).toHaveTextContent("1 本");
  });

  it("drops the picks of a shelf switched back to every shared book", async () => {
    const server = createShelfServer();
    await openDialog(server);
    await press("建立書單");
    fireEvent.click(sourceRadio(/自選書籍/));
    await press("挑選書籍");
    fireEvent.click(screen.getByRole("checkbox", { name: /書 b2/ }));
    await press("確定（1 本）");
    fireEvent.click(sourceRadio(/所有已開放的書/));
    await press("建立書單");

    expect(server.createPublicShelf).toHaveBeenCalledWith(USER_ID, {
      title: TITLE,
      expiresDays: 30,
    });
  });

  it("closes the window through the X of the picker, creating nothing", async () => {
    const server = createShelfServer();
    const { onClose } = await openDialog(server);
    await press("建立書單");
    fireEvent.click(sourceRadio(/自選書籍/));
    await press("挑選書籍");
    expect(screen.getByRole("heading")).toHaveTextContent("挑選書籍");

    await press("關閉");

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(server.createPublicShelf).not.toHaveBeenCalled();
  });

  it("disables the form's buttons and says 儲存中… while the shelf is being created", async () => {
    const server = createShelfServer();
    await openDialog(server);
    await press("建立書單");
    const write = holdNext(server.createPublicShelf);
    await press("建立書單");

    expect(button("建立中…")).toBeDisabled();
    expect(screen.getByRole("status")).toHaveTextContent("儲存中…");
    expect(sourceRadio(/自選書籍/)).toBeDisabled();
    expect(button("關閉")).toBeEnabled();
    expect(titleInput()).toBeEnabled();

    await write.pass();
    expect(cardOf(TITLE)).toBeInTheDocument();
  });

  /** The create screen with its creation sent and not answered, and the focus on 返回. */
  async function startCreating() {
    const server = createShelfServer();
    const view = await openDialog(server);
    await press("建立書單");
    const write = holdNext(server.createPublicShelf);
    await press("建立書單");
    button("返回書單列表").focus();
    return { server, write, ...view };
  }
  const expectScreen = (name: string) =>
    expect(screen.getByRole("heading", { name })).toBeInTheDocument();

  it("ignores 返回 until a creation is answered, then shows why it failed and lets it go", async () => {
    const { server, write } = await startCreating();

    await press("返回書單列表");
    expectScreen("建立書單");
    // `aria-disabled`, not `disabled`, which would drop the focus.
    expect(button("返回書單列表")).toHaveAttribute("aria-disabled", "true");
    expect(button("返回書單列表")).toHaveFocus();

    await write.fail(new ApiError("INVALID_PAYLOAD", "refused"));
    expectScreen("建立書單");
    expect(screen.getByRole("alert")).toHaveTextContent("建立失敗");
    expect(button("返回書單列表")).not.toHaveAttribute("aria-disabled");
    expect(button("返回書單列表")).toHaveFocus();

    await press("返回書單列表");
    expectScreen("公開書櫃分享");
    expect(server.createPublicShelf).toHaveBeenCalledTimes(1);
  });

  it("lands on the list with the new shelf when 返回 was pressed while creating", async () => {
    const { server, write } = await startCreating();
    await press("返回書單列表");

    await write.pass();

    expectScreen("公開書櫃分享");
    expect(screen.getByText(/書單建立好了/)).toBeInTheDocument();
    expect(cardOf(TITLE)).toBeInTheDocument();
    expect(server.createPublicShelf).toHaveBeenCalledTimes(1);
  });

  it.each([
    {
      way: "Escape",
      close: () => fireEvent.keyDown(window, { key: "Escape" }),
    },
    { way: "the X", close: () => press("關閉") },
  ])("closes at once through $way while creating", async ({ close }) => {
    const { onClose } = await startCreating();

    await close();

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("reports a refused creation in 繁體中文 and keeps the form with its draft", async () => {
    const error = new ApiError("MAX_SHELVES_REACHED", "limit reached");
    const server = createShelfServer();
    server.createPublicShelf.mockRejectedValueOnce(error);
    await openDialog(server);
    await press("建立書單");
    typeTitle("推薦書單");
    await press("建立書單");

    expect(screen.getByRole("alert")).toHaveTextContent(
      publicShelfErrorMessage(error, "建立失敗"),
    );
    expect(titleInput()).toHaveValue("推薦書單");
    expect(button("建立書單")).toBeEnabled();
    expect(screen.queryByText(/書單建立好了/)).not.toBeInTheDocument();
  });
});

/** See the header → "Refused writes". */
describe("PublicShareDialog · refused writes never advance the UI", () => {
  async function openOnlyShelf() {
    const server = createShelfServer({ shelves: [makeShelf()] });
    await openDialog(server);
    await openEdit(TITLE);
    return server;
  }

  describe("deleting a shelf", () => {
    // The security-critical assertion: the snapshot is still being served, so a
    // refused DELETE must not let the UI claim the link is closed.
    it("keeps the shelf on screen when the server refuses the deletion", async () => {
      const server = await openOnlyShelf();
      server.deletePublicShelf.mockRejectedValueOnce(
        new ApiError("RATE_LIMITED", "too many requests", 45),
      );

      await press("關閉公開分享");
      await press("確定關閉");

      // PRODUCTION-LITERAL PIN (see the copy-pin unit test for the full table).
      expect(screen.getByRole("alert")).toHaveTextContent(
        "嘗試次數過多，請於 45 秒後再試",
      );
      expect(button("關閉公開分享")).toBeEnabled();
      expect(
        screen.getByDisplayValue(publicUrl("tok-abc")),
      ).toBeInTheDocument();

      // The list still holds it too.
      await press("返回書單列表");
      expect(cardOf(TITLE)).toBeInTheDocument();
    });

    it.each([
      { code: "FORBIDDEN", detail: "not your shelf" },
      { code: "SHELF_NOT_FOUND", detail: "shelf not found" },
      { code: "INVALID_PAYLOAD", detail: "invalid payload" },
    ])(
      "reports a $code refusal in 繁體中文 and keeps the link live",
      async ({ code, detail }) => {
        const error = new ApiError(code, detail);
        const server = await openOnlyShelf();
        server.deletePublicShelf.mockRejectedValueOnce(error);

        await press("關閉公開分享");
        await press("確定關閉");

        const alert = screen.getByRole("alert");
        expect(alert).toHaveTextContent(
          publicShelfErrorMessage(error, "關閉失敗"),
        );
        // Raw server English never reaches the user.
        expect(alert).not.toHaveTextContent(detail);
        expect(alert).not.toHaveTextContent(code);
        expect(button("關閉公開分享")).toBeInTheDocument();
      },
    );

    it("asks first, and returns to the list only once the server confirmed", async () => {
      const server = await openOnlyShelf();
      const write = holdNext(server.deletePublicShelf);

      await press("關閉公開分享");
      expect(server.deletePublicShelf).not.toHaveBeenCalled();
      await press("取消");
      expect(server.deletePublicShelf).not.toHaveBeenCalled();
      await press("關閉公開分享");
      await press("確定關閉");

      expect(server.deletePublicShelf).toHaveBeenCalledWith(USER_ID, "shelf-1");
      expect(titleInput()).toBeInTheDocument();
      await write.pass();
      expect(screen.getByText("還沒有分享書單")).toBeInTheDocument();
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    });
  });

  describe("title / expiry writes", () => {
    it("debounces the title so only the last keystroke is sent", async () => {
      const server = await openOnlyShelf();

      typeTitle("新");
      await settle(500);
      typeTitle("新標題");
      await settle(999);
      expect(server.updatePublicShelf).not.toHaveBeenCalled();

      await settle(1);
      expect(server.updatePublicShelf.mock.calls).toEqual([
        [USER_ID, "shelf-1", { title: "新標題" }],
      ]);
    });

    it("keeps the typed title and offers 重試儲存 when the write is refused", async () => {
      const error = new ApiError("RATE_LIMITED", "too many requests", 90);
      const server = await openOnlyShelf();
      server.updatePublicShelf.mockRejectedValueOnce(error);

      typeTitle("新標題");
      await settle(1000);

      // The user's value survives — it is reported as unsaved, not discarded.
      expect(titleInput()).toHaveValue("新標題");
      expect(screen.getByRole("alert")).toHaveTextContent(
        publicShelfSaveErrorMessage(error),
      );
      expect(button("重試儲存")).toBeInTheDocument();
    });

    it("stays quiet while the write is still queued or in flight", async () => {
      const server = await openOnlyShelf();
      const write = holdNext(server.updatePublicShelf);

      // Queued: diverged from the server, but nothing has failed yet.
      typeTitle("新標題");
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      expect(screen.queryByText(UNSAVED_NOTICE)).not.toBeInTheDocument();

      // In flight: still no notice.
      await settle(1000);
      expect(server.updatePublicShelf).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();

      await write.pass();
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    });

    // Echoing an unchanged expiresDays back would silently extend the shelf's lifetime.
    it.each([
      {
        field: "title",
        edit: async () => {
          typeTitle("新標題");
          await settle(1000);
        },
        body: { title: "新標題" },
      },
      {
        field: "expiry",
        edit: () => chooseExpiry("7"),
        body: { expiresDays: 7 },
      },
    ])(
      "re-sends only the diverged $field on 重試儲存 and clears the notice",
      async ({ edit, body }) => {
        const server = await openOnlyShelf();
        server.updatePublicShelf.mockRejectedValueOnce(
          new ApiError("RATE_LIMITED", "too many requests", 45),
        );
        await edit();

        await press("重試儲存");
        await settle(WRITE_GAP_MS);

        expect(server.updatePublicShelf.mock.calls).toEqual([
          [USER_ID, "shelf-1", body],
          [USER_ID, "shelf-1", body],
        ]);
        expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      },
    );

    it("rejects a blank title client-side, without spending an API call", async () => {
      const server = await openOnlyShelf();

      typeTitle("   ");
      await settle(1000);
      expect(screen.getByRole("alert")).toHaveTextContent(BLANK_TITLE_MESSAGE);

      // The retry affordance must not smuggle the blank title out either.
      await press("重試儲存");
      await settle(WRITE_GAP_MS);
      expect(server.updatePublicShelf).not.toHaveBeenCalled();
      expect(screen.getByRole("alert")).toHaveTextContent(BLANK_TITLE_MESSAGE);
    });
  });

  describe("resetting the link", () => {
    it("reports a refused reset in 繁體中文 and keeps the current link", async () => {
      const error = new ApiError("INVALID_PAYLOAD", "invalid payload");
      const server = await openOnlyShelf();
      server.resetPublicShelfToken.mockRejectedValueOnce(error);

      await press("重設網址");
      await press("確定重設");

      expect(screen.getByRole("alert")).toHaveTextContent(
        publicShelfErrorMessage(error, "重設失敗"),
      );
      expect(
        screen.getByDisplayValue(publicUrl("tok-abc")),
      ).toBeInTheDocument();
    });

    it("asks first, and swaps in the new link after a confirmed reset", async () => {
      const server = await openOnlyShelf();

      await press("重設網址");
      expect(server.resetPublicShelfToken).not.toHaveBeenCalled();
      await press("確定重設");

      expect(
        screen.getByDisplayValue(publicUrl("tok-new")),
      ).toBeInTheDocument();
      expect(screen.queryByDisplayValue(publicUrl("tok-abc"))).toBeNull();
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    });
  });
});

describe("PublicShareDialog · link origin", () => {
  it("builds the link with the self-hoster's PWA origin", async () => {
    const server = createShelfServer({ shelves: [makeShelf()] });
    await act(async () => {
      render(
        <PublicShareDialog
          userId={USER_ID}
          apiClient={server.client}
          defaultDisplayName="小明"
          pwaOrigin="https://books.example"
          onClose={vi.fn()}
        />,
      );
    });
    await settle();

    expect(server.getPublicShelfUrl).toHaveBeenCalledWith(
      "tok-abc",
      "https://books.example",
    );
  });
});
