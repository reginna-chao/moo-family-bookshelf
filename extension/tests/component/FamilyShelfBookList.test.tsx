import { render, screen } from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";
import React from "react";
import {
  FamilyShelfBookList,
  type FamilyShelfBookListProps,
} from "@/dialog/FamilyShelfBookList";
import type { FamilyShelfBook } from "@/dialog/useFamilyShelfBooks";
import { BoolFlag } from "@/api/client";

/**
 * The family-shelf list's own render: books in either layout, or one line saying why there are none.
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
    memberName: "Alice",
    ownerId: "user-2",
    isUpdated: BoolFlag.FALSE,
  };
}

function renderList(
  overrides: Pick<
    FamilyShelfBookListProps,
    "books" | "isFiltering" | "viewMode"
  >,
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
