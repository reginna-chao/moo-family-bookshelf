import { render, screen, fireEvent } from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";
import React from "react";
import {
  FamilyShelfBookList,
  type FamilyShelfBookListProps,
} from "@/dialog/FamilyShelfBookList";
import type { FamilyShelfBook } from "@/dialog/useFamilyShelfBooks";
import { BoolFlag } from "@/api/client";
import { bookOwner } from "../helpers/bookOwner";

/**
 * The family-shelf list's own render: books in either layout, or one line saying why there are none;
 * and what a press on a book two members share hands to the shelf. The merged-book cases are mirrored in
 * pwa/tests/component/FamilyBookList.test.tsx.
 *
 * Nothing is mocked, so the two literals below pin the production copy. The PWA has its own copy of
 * both sentences in pwa/src/components/FamilyBookList.tsx. The path through the real search box and
 * member filter is covered in FamilyShelf.borrowed.test.tsx.
 */

const EMPTY_VIEW = "目前篩選條件下沒有書籍";
const EMPTY_SEARCH = "找不到符合的書籍";

const VIEW_MODES = ["grid", "row"] as const;

function book(bookId: string, title: string): FamilyShelfBook {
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
  overrides: Partial<FamilyShelfBookListProps> &
    Pick<FamilyShelfBookListProps, "books" | "isFiltering" | "viewMode">,
) {
  return render(
    <FamilyShelfBookList
      userId="user-1"
      viewerCanLend
      memberCanLendMap={new Map()}
      pendingBookIds={new Set()}
      onBorrow={vi.fn()}
      onToggleHidden={vi.fn()}
      isHidden={() => false}
      isFavorite={() => false}
      onToggleFavorite={vi.fn()}
      {...overrides}
    />,
  );
}

describe("FamilyShelfBookList", () => {
  describe.each(VIEW_MODES)("in the %s layout", (viewMode) => {
    it.each([
      {
        name: "no search is active",
        isFiltering: false,
        shown: EMPTY_VIEW,
        absent: EMPTY_SEARCH,
      },
      {
        name: "a search is active",
        isFiltering: true,
        shown: EMPTY_SEARCH,
        absent: EMPTY_VIEW,
      },
    ])(
      "says only $shown when there are no books and $name",
      ({ isFiltering, shown, absent }) => {
        const { container } = renderList({ books: [], isFiltering, viewMode });

        expect(container.textContent).toBe(shown);
        expect(screen.queryByText(absent)).not.toBeInTheDocument();
      },
    );

    it.each([{ isFiltering: false }, { isFiltering: true }])(
      "renders the books and neither empty message (isFiltering: $isFiltering)",
      ({ isFiltering }) => {
        renderList({
          books: [book("b1", "書一"), book("b2", "書二")],
          isFiltering,
          viewMode,
        });

        expect(screen.getByText("書一")).toBeInTheDocument();
        expect(screen.getByText("書二")).toBeInTheDocument();
        expect(screen.queryByText(EMPTY_VIEW)).not.toBeInTheDocument();
        expect(screen.queryByText(EMPTY_SEARCH)).not.toBeInTheDocument();
      },
    );
  });
});

/** A book the viewer and Alice both share: every press acts on the owners listed on the card. */
describe("FamilyShelfBookList with a book two members share", () => {
  const VIEWER_ID = "user-1";
  const ALICE_ID = "user-2";
  const ME = bookOwner("我", { ownerId: VIEWER_ID });
  const ALICE = bookOwner("Alice", { ownerId: ALICE_ID });

  function renderShared(overrides: Partial<FamilyShelfBookListProps>) {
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

    it.each<{ name: string; overrides: Partial<FamilyShelfBookListProps> }>([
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
