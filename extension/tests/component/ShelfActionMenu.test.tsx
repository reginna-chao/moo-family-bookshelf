import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { describe, it, expect, vi, afterEach } from "vitest";
import React from "react";
import {
  BATCH_NONE_BORROWABLE_TEXT,
  borrowLimitReasonText,
} from "moo-family-bookshelf-shared/borrow/batchMessages";
import {
  ShelfActionMenu,
  type ShelfActionMenuProps,
} from "@/dialog/ShelfActionMenu";
import type { FamilyShelfBook } from "@/dialog/useFamilyShelfBooks";
import { BoolFlag } from "@/api/client";
import { bookOwner } from "../helpers/bookOwner";

/**
 * The 「動作」 menu of the family-shelf multi-select: its three groups, which items are off and why, and
 * the keyboard model. The labels are literals because the component does not export them; the two reason
 * sentences are pinned in tests/unit/batchMessages.test.ts.
 *
 * Every focus move must pass `preventScroll`: a scroll behind the menu closes it (useDismissableMenu), and
 * jsdom never scrolls, so only the spied argument can show it.
 *
 * Mirrored by pwa/tests/component/ShelfActionMenu.test.tsx.
 */

const FAVORITE = "加入最愛";
const UNFAVORITE = "取消最愛";
const HIDE = "隱藏";
const UNHIDE = "取消隱藏";
const BORROW_OFF = "申請借閱";

const ALL_MARKS = {
  canHide: true,
  canUnhide: true,
  canFavorite: true,
  canUnfavorite: true,
};

function sendable(count: number): ShelfActionMenuProps["plan"]["toSend"] {
  const owner = bookOwner("Alice");
  return Array.from(
    { length: count },
    (_, i): { book: FamilyShelfBook; owner: typeof owner } => ({
      owner,
      book: {
        bookId: `b${i}`,
        title: `書${i}`,
        author: "",
        isbn: "",
        coverUrl: "",
        readmooUrl: "",
        category: "",
        isShared: BoolFlag.TRUE,
        isUpdated: BoolFlag.FALSE,
        owners: [owner],
      },
    }),
  );
}

const plan = (
  count: number,
  limits: { remaining?: number; overLimit?: boolean } = {},
) => ({
  toSend: sendable(count),
  remaining: 20,
  overLimit: false,
  ...limits,
});

function renderMenu(
  overrides: Partial<ShelfActionMenuProps> = {},
  container?: HTMLElement,
) {
  const handlers = {
    onBorrow: vi.fn(),
    onFavorite: vi.fn(),
    onUnfavorite: vi.fn(),
    onHide: vi.fn(),
    onUnhide: vi.fn(),
  };
  render(
    <ShelfActionMenu
      disabled={false}
      plan={plan(2)}
      marks={ALL_MARKS}
      {...handlers}
      {...overrides}
    />,
    container && { container },
  );
  return handlers;
}

const trigger = () => screen.getByRole("button", { name: "動作" });
const menu = () => screen.getByRole("menu", { name: "批次動作" });
const item = (name: string) => screen.getByRole("menuitem", { name });
const press = (key: string, shiftKey = false) =>
  fireEvent.keyDown(document.activeElement ?? document.body, { key, shiftKey });

function openMenu(overrides?: Partial<ShelfActionMenuProps>) {
  const handlers = renderMenu(overrides);
  fireEvent.click(trigger());
  return handlers;
}

describe("ShelfActionMenu", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("cannot be opened while nothing is ticked", () => {
    renderMenu({ disabled: true });
    expect(trigger()).toBeDisabled();
  });

  it("opens and closes from its button, saying so to a screen reader", () => {
    renderMenu();
    expect(trigger()).toHaveAttribute("aria-haspopup", "menu");
    expect(trigger()).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();

    fireEvent.click(trigger());
    expect(trigger()).toHaveAttribute("aria-expanded", "true");
    expect(menu()).toBeInTheDocument();

    fireEvent.click(trigger());
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("lists the five actions in three groups, each with a decorative icon", () => {
    openMenu({ plan: plan(3) });

    const rows = [...menu().children].map((el) =>
      el.getAttribute("role") === "separator" ? "---" : el.textContent,
    );
    expect(rows).toEqual([
      "申請借閱 3 本",
      "---",
      FAVORITE,
      UNFAVORITE,
      "---",
      HIDE,
      UNHIDE,
    ]);
    for (const el of within(menu()).getAllByRole("menuitem")) {
      expect(el.querySelectorAll("svg[aria-hidden='true']")).toHaveLength(1);
    }
  });

  it.each([
    { mark: "canFavorite", label: FAVORITE },
    { mark: "canUnfavorite", label: UNFAVORITE },
    { mark: "canHide", label: HIDE },
    { mark: "canUnhide", label: UNHIDE },
  ])("disables only $label when it would change nothing", ({ mark, label }) => {
    openMenu({ marks: { ...ALL_MARKS, [mark]: false } });

    const disabled = screen
      .getAllByRole<HTMLButtonElement>("menuitem")
      .filter((el) => el.disabled)
      .map((el) => el.textContent);
    expect(disabled).toEqual([label]);
  });

  describe("when the ticked books cannot be requested", () => {
    it.each([
      {
        name: "none can be lent",
        blocked: plan(0),
        reason: BATCH_NONE_BORROWABLE_TEXT,
      },
      {
        name: "there are too many",
        blocked: plan(4, { remaining: 3, overLimit: true }),
        reason: borrowLimitReasonText(3),
      },
      {
        name: "no more requests are allowed",
        blocked: plan(1, { remaining: 0, overLimit: true }),
        reason: borrowLimitReasonText(0),
      },
    ])(
      "turns the borrow item off and says why: $name",
      ({ blocked, reason }) => {
        openMenu({ plan: blocked });

        const borrow = item(BORROW_OFF);
        expect(borrow.textContent).toBe(BORROW_OFF);
        expect(borrow).toBeDisabled();
        expect(borrow).toHaveAccessibleDescription(reason);
        expect(screen.getByText(reason)).toBeVisible();
      },
    );

    it("shows no reason when they can", () => {
      openMenu({ plan: plan(1) });

      expect(item("申請借閱 1 本")).toBeEnabled();
      expect(item("申請借閱 1 本")).not.toHaveAttribute("aria-describedby");
      expect(menu().querySelector("p")).toBeNull();
    });
  });

  describe("choosing an item", () => {
    it.each([
      { label: "申請借閱 2 本", handler: "onBorrow" },
      { label: FAVORITE, handler: "onFavorite" },
      { label: UNFAVORITE, handler: "onUnfavorite" },
      { label: HIDE, handler: "onHide" },
      { label: UNHIDE, handler: "onUnhide" },
    ] as const)(
      "$label closes the menu and has the focus back on 動作 before it acts",
      ({ label, handler }) => {
        const handlers = openMenu();
        let focusedDuringAction: Element | null = null;
        handlers[handler].mockImplementation(() => {
          focusedDuringAction = document.activeElement;
        });

        fireEvent.click(item(label));

        expect(focusedDuringAction).toBe(trigger());
        expect(trigger()).toHaveFocus();
        expect(screen.queryByRole("menu")).not.toBeInTheDocument();
        const called = Object.entries(handlers)
          .filter(([, fn]) => fn.mock.calls.length > 0)
          .map(([name]) => name);
        expect(called).toEqual([handler]);
        expect(handlers[handler]).toHaveBeenCalledTimes(1);
      },
    );
  });

  describe("keyboard", () => {
    const SOME_OFF: Partial<ShelfActionMenuProps> = {
      plan: plan(0),
      marks: { ...ALL_MARKS, canUnfavorite: false },
    };

    it("starts on the first item that can be used", () => {
      openMenu();
      expect(item("申請借閱 2 本")).toHaveFocus();
      cleanup();

      openMenu(SOME_OFF);
      expect(item(FAVORITE)).toHaveFocus();
    });

    it.each([
      { name: "ArrowDown", key: "ArrowDown", shift: false, forward: true },
      { name: "Tab", key: "Tab", shift: false, forward: true },
      { name: "ArrowUp", key: "ArrowUp", shift: false, forward: false },
      { name: "Shift+Tab", key: "Tab", shift: true, forward: false },
    ])(
      "$name walks the usable items only, and wraps",
      ({ key, shift, forward }) => {
        openMenu(SOME_OFF);
        const visited: (string | null | undefined)[] = [];
        for (let i = 0; i < 3; i += 1) {
          // `false` = default prevented: Tab must not leave the menu.
          expect(press(key, shift)).toBe(false);
          visited.push(document.activeElement?.textContent);
        }
        expect(visited).toEqual(
          forward ? [HIDE, UNHIDE, FAVORITE] : [UNHIDE, HIDE, FAVORITE],
        );
      },
    );

    it("closes on Escape, back on 動作, without telling the window around it", () => {
      const onWindowKey = vi.fn();
      window.addEventListener("keydown", onWindowKey);
      try {
        const handlers = openMenu();
        // Positive companion: this listener does hear the other keys.
        press("ArrowDown");
        expect(onWindowKey).toHaveBeenCalledTimes(1);

        press("Escape");

        expect(onWindowKey).toHaveBeenCalledTimes(1);
        expect(screen.queryByRole("menu")).not.toBeInTheDocument();
        expect(trigger()).toHaveFocus();
        for (const fn of Object.values(handlers)) {
          expect(fn).not.toHaveBeenCalled();
        }
      } finally {
        window.removeEventListener("keydown", onWindowKey);
      }
    });

    // The shipped Dialog lives in a closed shadow root, where document.activeElement is only the host.
    it("works the same inside a closed shadow root", () => {
      const host = document.body.appendChild(document.createElement("div"));
      const root = host.attachShadow({ mode: "closed" });
      const container = root.appendChild(document.createElement("div"));
      try {
        renderMenu(SOME_OFF, container);
        const inside = within(container);
        fireEvent.click(inside.getByRole("button", { name: "動作" }));
        const focused = () => root.activeElement as HTMLElement;
        expect(focused()).toHaveTextContent(FAVORITE);

        fireEvent.keyDown(focused(), { key: "ArrowDown" });
        expect(focused().textContent).toBe(HIDE);

        fireEvent.keyDown(focused(), { key: "Escape" });
        expect(inside.queryByRole("menu")).toBeNull();
        expect(focused()).toHaveAttribute("aria-haspopup", "menu");
      } finally {
        cleanup();
        host.remove();
      }
    });
  });

  it("closes on a press outside without acting", () => {
    const handlers = openMenu();

    fireEvent.mouseDown(document.body);

    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    for (const fn of Object.values(handlers)) expect(fn).not.toHaveBeenCalled();
  });

  it("never scrolls the page with a focus move", () => {
    renderMenu();
    const focus = vi.spyOn(HTMLElement.prototype, "focus");

    fireEvent.click(trigger());
    press("ArrowDown");
    press("ArrowUp");
    press("Escape");
    fireEvent.click(trigger());
    fireEvent.click(item(HIDE));

    // Open, down, up, escape, open, choose.
    expect(focus.mock.calls).toEqual(
      Array.from({ length: 6 }, () => [{ preventScroll: true }]),
    );
  });
});
