import { describe, it, expect, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import React from "react";
import {
  FamilyBookCard,
  type FamilyBookCardProps,
} from "@/components/FamilyBookCard";
import { BoolFlag } from "@/api/client";
import type { BookWithMember } from "@/hooks/useFamilyShelfBooks";
import { bookOwner } from "../helpers/bookOwner";

/**
 * The grid card while the family shelf's multi-select is on: any press ticks the book, once, and
 * nothing else happens. The row's half is FamilyBookRow.selection.test.tsx.
 *
 * jsdom does not implement `inert`, so a press on the borrow button or the heart still reaches them
 * here. What is checked is the attribute, and the capture handler that stops such a press where
 * `inert` is not honoured. Real click blocking is a browser check.
 *
 * The keyboard's Space reaches the page as a `click` on the checkbox, which jsdom does not produce
 * from key events: the case sends the key events and that click.
 */

const TITLE = "測試書名";

const BOOK: BookWithMember = {
  bookId: "book-1",
  title: TITLE,
  author: "測試作者",
  coverUrl: "",
  readmooUrl: "https://readmoo.com/book/book-1",
  category: "",
  isUpdated: BoolFlag.FALSE,
  isbn: "",
  isShared: BoolFlag.TRUE,
  owners: [bookOwner("Alice")],
};

function renderCard(selected: boolean | null) {
  const onToggle = vi.fn();
  const actions = {
    onBorrowClick: vi.fn(),
    onHideToggle: vi.fn(),
    onFavoriteToggle: vi.fn(),
  };
  const props: FamilyBookCardProps = {
    book: BOOK,
    showBorrowButton: true,
    borrowRequestPending: false,
    hideActionLabel: "隱藏書籍",
    isFavorite: false,
    ...actions,
    selection: selected === null ? undefined : { selected, onToggle },
  };
  render(<FamilyBookCard {...props} />);
  return { onToggle, actions };
}

const checkbox = () => screen.getByRole("checkbox", { name: `選取 ${TITLE}` });
const borrowButton = () => screen.getByRole("button", { name: "申請借閱" });
const heart = () => screen.getByRole("button", { name: "加入最愛" });

function expectOnlyToggledOnce({
  onToggle,
  actions,
}: ReturnType<typeof renderCard>) {
  expect(onToggle).toHaveBeenCalledTimes(1);
  for (const action of Object.values(actions)) {
    expect(action).not.toHaveBeenCalled();
  }
}

describe("FamilyBookCard — multi-select", () => {
  // The positive half of the negative checks below.
  it("is an ordinary card without a selection", () => {
    const { actions } = renderCard(null);

    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
    expect(screen.getByRole("link")).toHaveAttribute("href", BOOK.readmooUrl);
    expect(
      screen.getByRole("button", { name: "更多選項" }),
    ).toBeInTheDocument();
    expect(borrowButton().closest("[inert]")).toBeNull();

    fireEvent.click(borrowButton());
    fireEvent.click(heart());
    expect(actions.onBorrowClick).toHaveBeenCalledTimes(1);
    expect(actions.onFavoriteToggle).toHaveBeenCalledTimes(1);
  });

  it.each([true, false])("shows a checkbox that is ticked: %s", (selected) => {
    renderCard(selected);
    expect((checkbox() as HTMLInputElement).checked).toBe(selected);
  });

  it("links nowhere and offers no ⋯ menu", () => {
    renderCard(false);

    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    expect(screen.getByText(TITLE).closest("a")).not.toHaveAttribute("href");
    expect(
      screen.queryByRole("button", { name: "更多選項" }),
    ).not.toBeInTheDocument();
  });

  it("makes the borrow button and the heart inert", () => {
    renderCard(false);

    const wrapper = borrowButton().closest("[inert]");
    expect(wrapper).not.toBeNull();
    expect(wrapper).toContainElement(heart());
    expect(wrapper).not.toContainElement(checkbox());
  });

  it.each([
    {
      name: "the title",
      press: () => fireEvent.click(screen.getByText(TITLE)),
    },
    { name: "the checkbox", press: () => fireEvent.click(checkbox()) },
    {
      name: "Space on the checkbox",
      press: () => {
        checkbox().focus();
        fireEvent.keyDown(checkbox(), { key: " " });
        fireEvent.keyUp(checkbox(), { key: " " });
        checkbox().click();
      },
    },
    { name: "the borrow button", press: () => fireEvent.click(borrowButton()) },
    { name: "the heart", press: () => fireEvent.click(heart()) },
  ])("toggles once, and does nothing else, on $name", ({ press }) => {
    const card = renderCard(false);
    press();
    expectOnlyToggledOnce(card);
  });
});
