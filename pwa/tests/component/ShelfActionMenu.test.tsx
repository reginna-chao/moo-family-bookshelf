import { describe, it, expect, vi, afterEach } from "vitest";
import "@testing-library/jest-dom/vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import React from "react";
import {
  BATCH_NONE_BORROWABLE_TEXT,
  borrowLimitReasonText,
} from "moo-family-bookshelf-shared/borrow/batchMessages";
import {
  ShelfActionMenu,
  type ShelfActionMenuProps,
} from "@/components/ShelfActionMenu";
import { BoolFlag } from "@/api/client";
import type { BookWithMember } from "@/hooks/useFamilyShelfBooks";
import { bookOwner } from "../helpers/bookOwner";

/**
 * 「動作」 and its menu: what it lists, what is disabled and why, and where the keyboard focus goes.
 *
 * preventScroll: the button sits in a bar fixed to the bottom of a long list, and a plain `focus()`
 * scrolls the page to it. The cases below therefore check the ARGUMENT of every `focus()` call in a
 * whole open / move / close round, not only where the focus landed.
 *
 * Mirrors extension/tests/component/ShelfActionMenu.test.tsx.
 */

const SEPARATOR = "---";
const ALL_ENABLED = {
  canHide: true,
  canUnhide: true,
  canFavorite: true,
  canUnfavorite: true,
};

function book(bookId: string): BookWithMember {
  return {
    bookId,
    title: `書 ${bookId}`,
    author: "作者",
    coverUrl: "",
    readmooUrl: "",
    category: "",
    isUpdated: BoolFlag.FALSE,
    isbn: "",
    isShared: BoolFlag.TRUE,
    owners: [bookOwner("Alice")],
  };
}

type Plan = ShelfActionMenuProps["plan"];

function planOf(count: number, overrides: Partial<Plan> = {}): Plan {
  const toSend = Array.from({ length: count }, (_, i) => ({
    book: book(`b${i}`),
    owner: bookOwner("Alice"),
  }));
  return {
    toSend,
    skipped: [],
    remaining: 20,
    overLimit: false,
    ...overrides,
  };
}

function renderMenu(overrides: Partial<ShelfActionMenuProps> = {}) {
  const props: ShelfActionMenuProps = {
    disabled: false,
    plan: planOf(2),
    marks: ALL_ENABLED,
    onBorrow: vi.fn(),
    onFavorite: vi.fn(),
    onUnfavorite: vi.fn(),
    onHide: vi.fn(),
    onUnhide: vi.fn(),
    ...overrides,
  };
  render(
    <>
      <ShelfActionMenu {...props} />
      <button type="button">outside</button>
    </>,
  );
  return props;
}

const trigger = () => screen.getByRole("button", { name: "動作" });
const queryMenu = () => screen.queryByRole("menu", { name: "批次動作" });
const item = (name: string) => screen.getByRole("menuitem", { name });

function open(): HTMLElement {
  fireEvent.click(trigger());
  const menu = queryMenu();
  if (!menu) throw new Error("the menu did not open");
  return menu;
}

/** Item labels and group lines, in document order. */
function menuOutline(menu: HTMLElement): (string | null)[] {
  return [
    ...menu.querySelectorAll('[role="menuitem"], [role="separator"]'),
  ].map((el) =>
    el.getAttribute("role") === "separator" ? SEPARATOR : el.textContent,
  );
}

const press = (key: string, init: { shiftKey?: boolean } = {}) =>
  fireEvent.keyDown(document.activeElement ?? document.body, { key, ...init });

describe("ShelfActionMenu", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("opens nothing while no book is ticked", () => {
    renderMenu({ disabled: true });
    expect(trigger()).toBeDisabled();
    fireEvent.click(trigger());
    expect(queryMenu()).not.toBeInTheDocument();
  });

  it("lists the actions in three groups, each with an icon", () => {
    renderMenu();
    expect(trigger()).toHaveAttribute("aria-expanded", "false");

    const menu = open();

    expect(trigger()).toHaveAttribute("aria-expanded", "true");
    expect(menuOutline(menu)).toEqual([
      "申請借閱 2 本",
      SEPARATOR,
      "加入最愛",
      "取消最愛",
      SEPARATOR,
      "隱藏",
      "取消隱藏",
    ]);
    for (const el of screen.getAllByRole("menuitem")) {
      expect(el.querySelector("svg")).toBeInTheDocument();
    }
  });

  it.each([
    { label: "加入最愛", flag: "canFavorite" },
    { label: "取消最愛", flag: "canUnfavorite" },
    { label: "隱藏", flag: "canHide" },
    { label: "取消隱藏", flag: "canUnhide" },
  ] as const)(
    "disables only 「$label」 when it would change nothing",
    ({ label, flag }) => {
      renderMenu({ marks: { ...ALL_ENABLED, [flag]: false } });
      open();

      const disabled = screen
        .getAllByRole("menuitem")
        .filter((el) => (el as HTMLButtonElement).disabled)
        .map((el) => el.textContent);
      expect(disabled).toEqual([label]);
    },
  );

  describe("the borrow item", () => {
    it.each([
      {
        name: "nothing ticked can be requested",
        plan: planOf(0),
        reason: BATCH_NONE_BORROWABLE_TEXT,
      },
      {
        name: "more are ticked than may still be requested",
        plan: planOf(3, { remaining: 2, overLimit: true }),
        reason: borrowLimitReasonText(2),
      },
      {
        name: "no more may be requested",
        plan: planOf(1, { remaining: 0, overLimit: true }),
        reason: borrowLimitReasonText(0),
      },
    ])(
      "is disabled and says why when $name",
      ({ plan, reason }: { plan: Plan; reason: string }) => {
        const { onBorrow } = renderMenu({ plan });
        open();

        expect(item("申請借閱")).toBeDisabled();
        expect(item("申請借閱")).toHaveAccessibleDescription(reason);
        expect(screen.getByText(reason)).toBeInTheDocument();
        fireEvent.click(item("申請借閱"));
        expect(onBorrow).not.toHaveBeenCalled();
      },
    );

    it("carries no reason when the books can be requested", () => {
      renderMenu();
      open();
      expect(item("申請借閱 2 本")).toBeEnabled();
      expect(item("申請借閱 2 本")).not.toHaveAccessibleDescription();
    });
  });

  describe("keyboard focus", () => {
    /** Enabled: 取消最愛 and 隱藏 only. */
    const SOME_ENABLED = {
      plan: planOf(0),
      marks: { ...ALL_ENABLED, canFavorite: false, canUnhide: false },
    };

    it("starts on the first item that can be pressed", () => {
      renderMenu(SOME_ENABLED);
      open();
      expect(item("取消最愛")).toHaveFocus();
    });

    it("moves over the disabled items with the arrow keys and wraps around", () => {
      renderMenu(SOME_ENABLED);
      open();

      press("ArrowDown");
      expect(item("隱藏")).toHaveFocus();
      press("ArrowDown");
      expect(item("取消最愛")).toHaveFocus();
      press("ArrowUp");
      expect(item("隱藏")).toHaveFocus();
      press("ArrowUp");
      expect(item("取消最愛")).toHaveFocus();
    });

    it("stays in the menu on Tab and Shift+Tab", () => {
      renderMenu(SOME_ENABLED);
      open();

      press("Tab");
      expect(item("隱藏")).toHaveFocus();
      press("Tab", { shiftKey: true });
      expect(item("取消最愛")).toHaveFocus();
    });

    it("returns to 「動作」 on Escape, running nothing", () => {
      const props = renderMenu();
      open();

      press("Escape");

      expect(queryMenu()).not.toBeInTheDocument();
      expect(trigger()).toHaveFocus();
      expect(props.onBorrow).not.toHaveBeenCalled();
    });

    it.each([
      { label: "申請借閱 2 本", handler: "onBorrow" },
      { label: "加入最愛", handler: "onFavorite" },
      { label: "取消最愛", handler: "onUnfavorite" },
      { label: "隱藏", handler: "onHide" },
      { label: "取消隱藏", handler: "onUnhide" },
    ] as const)(
      "is back on 「動作」 by the time a click on 「$label」 runs its action",
      ({ label, handler }) => {
        let focusedDuringAction: Element | null = null;
        const action = vi.fn(() => {
          focusedDuringAction = document.activeElement;
        });
        const props = renderMenu({ [handler]: action });
        open();

        fireEvent.click(item(label));

        expect(action).toHaveBeenCalledTimes(1);
        expect(focusedDuringAction).toBe(trigger());
        expect(queryMenu()).not.toBeInTheDocument();
        const others = (
          [
            "onBorrow",
            "onFavorite",
            "onUnfavorite",
            "onHide",
            "onUnhide",
          ] as const
        ).filter((name) => name !== handler);
        for (const name of others) expect(props[name]).not.toHaveBeenCalled();
      },
    );

    it.each([
      { name: "Escape", leave: () => press("Escape") },
      {
        name: "a click on an item",
        leave: () => fireEvent.click(item("隱藏")),
      },
      {
        name: "a press outside",
        leave: () => fireEvent.mouseDown(screen.getByText("outside")),
      },
    ])(
      "never scrolls the page, from opening to closing by $name",
      ({ leave }) => {
        const focus = vi.spyOn(HTMLElement.prototype, "focus");
        renderMenu();

        open();
        press("ArrowDown");
        press("ArrowUp");
        leave();

        expect(queryMenu()).not.toBeInTheDocument();
        expect(trigger()).toHaveFocus();
        // Opening, two arrows, and the way back.
        expect(focus.mock.calls).toEqual(
          Array.from({ length: 4 }, () => [{ preventScroll: true }]),
        );
      },
    );
  });
});
