import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";
import React from "react";
import { BookCard, type BookWithMember } from "@/dialog/BookCard";
import { FamilyBookRow } from "@/dialog/FamilyBookRow";
import { BoolFlag } from "@/api/client";
import { bookOwner } from "../helpers/bookOwner";

/**
 * A family-shelf book in multi-select mode, as a card and as a list row: a press anywhere ticks the book
 * exactly once, never opens its link, and never reaches its own buttons.
 *
 * jsdom does not implement `inert`, so a press on the borrow button or the heart really lands there. The
 * cases therefore prove the attribute is set and that the capture handler turns such a press into one tick;
 * that a browser cannot reach the buttons at all is outside their reach. jsdom does not turn Space into a
 * click either: `pressSpace` replays what a browser does with it.
 */

const LAYOUTS = [
  { layout: "card", Book: BookCard },
  { layout: "list row", Book: FamilyBookRow },
] as const;

const TITLE = "測試書名";
const BOOK: BookWithMember = {
  bookId: "book-1",
  title: TITLE,
  author: "測試作者",
  isbn: "",
  coverUrl: "https://cdn.readmoo.com/cover/1.jpg",
  readmooUrl: "https://readmoo.com/book/book-1",
  category: "",
  isShared: BoolFlag.TRUE,
  isUpdated: BoolFlag.FALSE,
  owners: [bookOwner("Alice")],
};

const checkbox = () =>
  screen.getByRole<HTMLInputElement>("checkbox", { name: `選取 ${TITLE}` });

function pressSpace(el: HTMLElement) {
  const down = fireEvent.keyDown(el, { key: " " });
  const up = fireEvent.keyUp(el, { key: " " });
  if (down && up) el.click();
}

describe.each(LAYOUTS)("$layout in multi-select mode", ({ Book }) => {
  function renderBook(selected?: boolean) {
    const handlers = {
      onToggle: vi.fn(),
      onBorrowClick: vi.fn(),
      onFavoriteToggle: vi.fn(),
      onHideToggle: vi.fn(),
    };
    const { onToggle, ...own } = handlers;
    const { container } = render(
      <Book
        book={BOOK}
        showBorrowButton
        hideActionLabel="隱藏書籍"
        selection={selected === undefined ? undefined : { selected, onToggle }}
        {...own}
      />,
    );
    return { ...handlers, container };
  }

  function expectOneTickOnly(handlers: ReturnType<typeof renderBook>) {
    expect(handlers.onToggle).toHaveBeenCalledTimes(1);
    expect(handlers.onBorrowClick).not.toHaveBeenCalled();
    expect(handlers.onFavoriteToggle).not.toHaveBeenCalled();
    expect(handlers.onHideToggle).not.toHaveBeenCalled();
  }

  it("has a link, a ⋯ menu and working buttons, and no checkbox, outside the mode", () => {
    const { onBorrowClick, onFavoriteToggle, container } = renderBook();

    expect(screen.getByRole("link")).toHaveAttribute("href", BOOK.readmooUrl);
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "更多選項" }),
    ).toBeInTheDocument();
    expect(container.querySelector("[inert]")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "申請借閱" }));
    fireEvent.click(screen.getByRole("button", { name: "加入最愛" }));
    expect(onBorrowClick).toHaveBeenCalledTimes(1);
    expect(onFavoriteToggle).toHaveBeenCalledTimes(1);
  });

  it("has no link and no ⋯ menu in the mode", () => {
    const { container } = renderBook(false);

    expect(screen.getByText(TITLE)).toBeInTheDocument();
    expect(container.querySelector("[href]")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "更多選項" }),
    ).not.toBeInTheDocument();
  });

  it.each([true, false])("shows its tick (selected: %s)", (selected) => {
    renderBook(selected);
    expect(checkbox().checked).toBe(selected);
  });

  it.each([
    { name: "the title", target: () => screen.getByText(TITLE) },
    { name: "the cover", target: () => screen.getByAltText(TITLE) },
    { name: "the checkbox", target: checkbox },
    {
      name: "the borrow button",
      target: () => screen.getByRole("button", { name: "申請借閱" }),
    },
    {
      name: "the heart",
      target: () => screen.getByRole("button", { name: "加入最愛" }),
    },
  ])("ticks once on a press on $name, and does nothing else", ({ target }) => {
    const handlers = renderBook(false);
    fireEvent.click(target());
    expectOneTickOnly(handlers);
  });

  it("ticks once on Space in the checkbox", () => {
    const handlers = renderBook(false);
    checkbox().focus();
    pressSpace(checkbox());
    expectOneTickOnly(handlers);
  });

  it("puts the borrow button and the heart, but not the checkbox, inside an inert element", () => {
    const { container } = renderBook(false);

    const inert = container.querySelectorAll<HTMLElement>("[inert]");
    expect(inert).toHaveLength(1);
    const controls = within(inert[0]);
    expect(
      controls.getByRole("button", { name: "申請借閱" }),
    ).toBeInTheDocument();
    expect(
      controls.getByRole("button", { name: "加入最愛" }),
    ).toBeInTheDocument();
    expect(controls.queryByRole("checkbox")).toBeNull();
  });
});
