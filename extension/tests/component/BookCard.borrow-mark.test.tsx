import { render, screen } from "@testing-library/react";
import { describe, it, expect } from "vitest";
import {
  BORROW_MARK_LABEL,
  type BorrowMark,
} from "moo-family-bookshelf-shared/borrow/marks";
import { BookCard, type BookWithMember } from "@/dialog/BookCard";
import { BoolFlag } from "@/api/client";
import { bookOwner } from "../helpers/bookOwner";

/**
 * The grid card's borrow ribbon. Mirrored by the "borrow mark" describe of
 * pwa/tests/component/FamilyBookCard.test.tsx.
 */

function makeBook(borrowMark?: BorrowMark): BookWithMember {
  return {
    bookId: "book-1",
    title: "測試書籍",
    author: "測試作者",
    isbn: "",
    coverUrl: "",
    readmooUrl: "https://readmoo.com/book/book-1",
    category: "",
    isShared: BoolFlag.TRUE,
    isUpdated: BoolFlag.FALSE,
    owners: [bookOwner("Alice")],
    borrowMark,
  };
}

describe("BookCard borrow mark", () => {
  it.each<{ mark: BorrowMark; other: BorrowMark }>([
    { mark: "borrowing", other: "borrowed" },
    { mark: "borrowed", other: "borrowing" },
  ])(
    "labels a $mark book with its own label only and still offers the borrow button",
    ({ mark, other }) => {
      render(
        <BookCard
          book={makeBook(mark)}
          showBorrowButton
          onBorrowClick={() => {}}
        />,
      );

      // String queries match the element's whole text, so neither label can pass for the other.
      expect(screen.getByText(BORROW_MARK_LABEL[mark])).toBeInTheDocument();
      expect(screen.queryByText(BORROW_MARK_LABEL[other])).toBeNull();
      expect(screen.getByRole("button", { name: "申請借閱" })).toBeEnabled();
    },
  );

  it("renders neither label on a book the viewer never borrowed", () => {
    render(<BookCard book={makeBook()} showBorrowButton />);

    expect(screen.getByText("測試書籍")).toBeInTheDocument();
    for (const label of Object.values(BORROW_MARK_LABEL)) {
      expect(screen.queryByText(label)).toBeNull();
    }
  });
});
