import { describe, it, expect, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import React from "react";
import {
  FamilyBookList,
  type FamilyBookListProps,
} from "@/components/FamilyBookList";
import { BoolFlag } from "@/api/client";
import type { BookWithMember } from "@/hooks/useFamilyShelfBooks";
import { bookOwner } from "../helpers/bookOwner";

/**
 * FamilyBookList: the PWA family-shelf list that decides, per book, whether the
 * borrow control is shown and hands the pending state down to the row / card.
 *
 * Pending borrow in row view (#381): a book with a borrow request already sent
 * rendered NO borrow control at all in row view, because the list computed
 * `showBorrowButton` with a `!borrowRequestPending` term, and FamilyBookRow only
 * renders its disabled 「申請中」 button when `showBorrowButton` is true. The row
 * component on its own already did the right thing (FamilyBookRow.test.tsx), so
 * the regression could only be caught here, at the list, where the term lived.
 *
 * A book two members share: what a press on it hands to the page. Mirrored in
 * extension/tests/component/FamilyShelfBookList.test.tsx.
 */

const VIEW_MODES = ["grid", "row"] as const;

function book(bookId: string, title: string): BookWithMember {
  return {
    bookId,
    title,
    author: "作者",
    isbn: "",
    coverUrl: "",
    readmooUrl: `https://readmoo.com/book/${bookId}`,
    category: "",
    isShared: BoolFlag.TRUE,
    owners: [bookOwner("Alice", { ownerId: "user-2" })],
    isUpdated: BoolFlag.FALSE,
  };
}

function renderList(
  overrides: Partial<FamilyBookListProps> &
    Pick<FamilyBookListProps, "books" | "isFiltering" | "viewMode">,
) {
  return render(
    <FamilyBookList
      userId="user-1"
      viewerCanLend
      hasMore={false}
      totalFilteredCount={overrides.books.length}
      memberCanLendMap={new Map()}
      pendingBookIds={new Set()}
      canBorrow
      onBorrow={vi.fn()}
      onToggleHidden={vi.fn()}
      isHidden={() => false}
      isFavorite={() => false}
      onToggleFavorite={vi.fn()}
      onLoadMore={vi.fn()}
      {...overrides}
    />,
  );
}

describe("FamilyBookList", () => {
  it("shows a disabled 申請中 button in row view for another member's book with a pending request", () => {
    renderList({
      books: [book("b1", "書一")],
      isFiltering: false,
      viewMode: "row",
      memberCanLendMap: new Map([["user-2", true]]),
      pendingBookIds: new Set(["b1"]),
    });

    expect(screen.getByRole("button", { name: "申請中" })).toBeDisabled();
  });
});

/** A book the viewer and Alice both share: every press acts on the owners listed on the card. */
describe("FamilyBookList with a book two members share", () => {
  const VIEWER_ID = "user-1";
  const ALICE_ID = "user-2";
  const ME = bookOwner("我", { ownerId: VIEWER_ID });
  const ALICE = bookOwner("Alice", { ownerId: ALICE_ID });

  function renderShared(overrides: Partial<FamilyBookListProps>) {
    const handlers = {
      onBorrow: vi.fn(),
      onToggleHidden: vi.fn(),
      onToggleFavorite: vi.fn(),
    };
    renderList({
      books: [{ ...book("b1", "書一"), owners: [ME, ALICE] }],
      isFiltering: false,
      viewMode: "grid",
      ...handlers,
      ...overrides,
    });
    return handlers;
  }
  const isOneOf = (ids: string[]) => (ownerId: string) => ids.includes(ownerId);

  describe.each(VIEW_MODES)("in the %s layout", (viewMode) => {
    it("shows one entry with both names", () => {
      renderShared({ viewMode });
      expect(screen.getAllByText("書一")).toHaveLength(1);
      expect(screen.getByText("我、Alice")).toBeInTheDocument();
    });

    it("asks the other owner, with their own copy, in one press", () => {
      const { onBorrow } = renderShared({ viewMode });
      fireEvent.click(screen.getByRole("button", { name: "申請借閱" }));
      expect(onBorrow.mock.calls).toEqual([["b1", ALICE]]);
    });

    it("shows a disabled 申請中 that sends nothing while a request is pending", () => {
      const { onBorrow } = renderShared({
        viewMode,
        pendingBookIds: new Set(["b1"]),
      });
      const button = screen.getByRole("button", { name: "申請中" });
      expect(button).toBeDisabled();
      fireEvent.click(button);
      expect(onBorrow).not.toHaveBeenCalled();
    });

    it.each<{ name: string; overrides: Partial<FamilyBookListProps> }>([
      {
        name: "the other owner turned lending off",
        overrides: { memberCanLendMap: new Map([[ALICE_ID, false]]) },
      },
      {
        name: "the viewer turned lending off",
        overrides: { viewerCanLend: false },
      },
      {
        name: "only the viewer owns it",
        overrides: { books: [{ ...book("b1", "書一"), owners: [ME] }] },
      },
      {
        name: "there is no client or family to borrow through",
        overrides: { canBorrow: false },
      },
    ])("offers no borrow button when $name", ({ overrides }) => {
      renderShared({ viewMode, ...overrides });
      expect(screen.getByText("書一")).toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: /^申請/ }),
      ).not.toBeInTheDocument();
    });

    it.each([
      {
        name: "neither copy",
        favorited: [],
        label: "加入最愛",
        toggled: [VIEWER_ID, ALICE_ID],
      },
      {
        name: "only Alice's copy",
        favorited: [ALICE_ID],
        label: "取消最愛",
        toggled: [ALICE_ID],
      },
      {
        name: "both copies",
        favorited: [VIEWER_ID, ALICE_ID],
        label: "取消最愛",
        toggled: [VIEWER_ID, ALICE_ID],
      },
    ])(
      "offers $label and toggles $toggled when $name is a favorite",
      ({ favorited, label, toggled }) => {
        const { onToggleFavorite } = renderShared({
          viewMode,
          isFavorite: isOneOf(favorited),
        });
        fireEvent.click(screen.getByRole("button", { name: label }));
        expect(onToggleFavorite.mock.calls).toEqual(
          toggled.map((ownerId) => [ownerId, "b1"]),
        );
      },
    );

    // The favorites and borrowed views list a book whatever is hidden, so a mix can be on screen.
    it.each([
      {
        name: "neither copy",
        hidden: [],
        label: "隱藏書籍",
        toggled: [VIEWER_ID, ALICE_ID],
      },
      {
        name: "only Alice's copy",
        hidden: [ALICE_ID],
        label: "隱藏書籍",
        toggled: [VIEWER_ID],
      },
      {
        name: "both copies",
        hidden: [VIEWER_ID, ALICE_ID],
        label: "取消隱藏",
        toggled: [VIEWER_ID, ALICE_ID],
      },
    ])(
      "offers $label and toggles $toggled when $name is hidden",
      ({ hidden, label, toggled }) => {
        const { onToggleHidden } = renderShared({
          viewMode,
          isHidden: isOneOf(hidden),
        });
        fireEvent.click(screen.getByRole("button", { name: "更多選項" }));
        fireEvent.click(screen.getByRole("menuitem", { name: label }));
        expect(onToggleHidden.mock.calls).toEqual(
          toggled.map((ownerId) => [ownerId, "b1"]),
        );
      },
    );
  });
});
