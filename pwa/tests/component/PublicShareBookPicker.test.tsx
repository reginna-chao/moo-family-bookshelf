import { describe, it, expect, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { MAX_BOOK_ID_LENGTH } from "moo-family-bookshelf-shared/api/bookId";
import { MAX_SHELF_BOOK_IDS } from "moo-family-bookshelf-shared/publicShelf/shelfList";
import { BoolFlag, type BookEntry } from "@/api/client";
import {
  PublicShareBookPicker,
  type PublicShareBookPickerProps,
} from "@/components/PublicShareBookPicker";
import {
  button,
  installShelfClock,
  makeBook,
  press,
  settle,
} from "./helpers/publicShelfHarness";

/**
 * PublicShareBookPicker: which books it offers, what 全選 / 只看已選 / search do to the selection, and
 * what 確定 hands to its parent. The picker holds a selection only; it never calls the API.
 *
 * It lists a page of 100 rows at a time, so a book past the first page is selected without ever being
 * rendered. Rows are looked up by title: `makeBook("b1")` is 「書 b1」 by 「作者 b1」.
 *
 * Fake timers run in every case (search waits 300 ms), so `findBy*` / `waitFor` are forbidden here.
 */

installShelfClock();

const SEARCH_DELAY_MS = 300;

const hiddenBook = (bookId: string) =>
  makeBook(bookId, { isShared: BoolFlag.FALSE });

/** `count` shared books with ids k0, k1, … */
const manyBooks = (count: number): BookEntry[] =>
  Array.from({ length: count }, (_, i) => makeBook(`k${i}`));

type PickerState = Pick<
  PublicShareBookPickerProps,
  "books" | "initialIds" | "saving" | "errorMsg"
>;

function renderPicker(overrides: Partial<PickerState> = {}) {
  const props = {
    books: [makeBook("b1"), makeBook("b2"), makeBook("b3")],
    initialIds: [],
    saving: false,
    errorMsg: "",
    onConfirm: vi.fn(),
    onCancel: vi.fn(),
    onClose: vi.fn(),
    onGoToShelf: vi.fn(),
    ...overrides,
  };
  render(<PublicShareBookPicker {...props} />);
  return props;
}

const row = (title: string) =>
  screen.getByRole("checkbox", { name: new RegExp(`^${title}`) });

const listedTitles = () =>
  screen
    .queryAllByRole("checkbox")
    .map((box) => /書 \S+?(?=作者|封存|$)/.exec(labelOf(box))?.[0]);

const labelOf = (box: HTMLElement) => box.closest("label")?.textContent ?? "";

const confirmButton = () => button(/^確定（/);

async function search(term: string) {
  fireEvent.change(screen.getByLabelText("搜尋書名或作者"), {
    target: { value: term },
  });
  await settle(SEARCH_DELAY_MS);
}

describe("PublicShareBookPicker · offered books", () => {
  it("lists shared books only, archived ones included, in the shelf's order", () => {
    renderPicker({
      books: [
        makeBook("b3"),
        hiddenBook("b2"),
        makeBook("b1", { isArchived: BoolFlag.TRUE }),
      ],
    });

    expect(listedTitles()).toEqual(["書 b3", "書 b1"]);
    expect(labelOf(row("書 b1"))).toContain("封存");
    expect(labelOf(row("書 b3"))).not.toContain("封存");
  });

  // An older record may hold such an id; the server refuses the whole selection for it.
  it("leaves out a book whose id is too long for a shelf, even with 全選", async () => {
    const longest = "x".repeat(MAX_BOOK_ID_LENGTH);
    const tooLong = "y".repeat(MAX_BOOK_ID_LENGTH + 1);
    const { onConfirm } = renderPicker({
      books: [
        makeBook(longest, { title: "剛好" }),
        makeBook(tooLong, { title: "過長" }),
      ],
    });

    expect(screen.getByText("剛好")).toBeInTheDocument();
    expect(screen.queryByText("過長")).not.toBeInTheDocument();
    await press("全選");
    await press("確定（1 本）");
    expect(onConfirm).toHaveBeenCalledWith([longest]);
  });

  it("points to the personal shelf when no book is shared", async () => {
    const { onGoToShelf } = renderPicker({ books: [hiddenBook("b1")] });

    expect(screen.getByText("你還沒有開放任何書")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^確定/ })).toBeNull();
    await press("前往個人書櫃");
    expect(onGoToShelf).toHaveBeenCalledTimes(1);
  });
});

describe("PublicShareBookPicker · confirming", () => {
  it("starts from the earlier picks and confirms ids in the shelf's order", async () => {
    const { onConfirm } = renderPicker({ initialIds: ["b3"] });
    expect(row("書 b3")).toBeChecked();

    fireEvent.click(row("書 b1"));
    await press("確定（2 本）");

    expect(onConfirm).toHaveBeenCalledWith(["b1", "b3"]);
  });

  it("cannot confirm zero books", () => {
    renderPicker({ initialIds: ["b1"] });
    expect(confirmButton()).toBeEnabled();

    fireEvent.click(row("書 b1"));

    expect(confirmButton()).toHaveTextContent("確定（0 本）");
    expect(confirmButton()).toBeDisabled();
  });

  // The page would show nothing, so a kept pick that is not shared does not count as a book.
  it("cannot confirm when the only pick left is not shared now", () => {
    renderPicker({
      books: [makeBook("b1"), hiddenBook("b2")],
      initialIds: ["b2"],
    });

    expect(confirmButton()).toHaveTextContent("確定（0 本）");
    expect(confirmButton()).toBeDisabled();
  });

  it("keeps an earlier pick that is not shared now, without counting it", async () => {
    const { onConfirm } = renderPicker({
      books: [makeBook("b1"), hiddenBook("b2")],
      initialIds: ["b1", "b2", "gone"],
    });

    await press("確定（1 本）");

    expect(onConfirm).toHaveBeenCalledWith(["b1", "b2"]);
  });

  it("counts picks that are not shared now toward the 1000-book limit", async () => {
    const books = [...manyBooks(MAX_SHELF_BOOK_IDS), hiddenBook("h1")];
    const { onConfirm } = renderPicker({ books, initialIds: ["h1"] });

    await press("全選");
    expect(confirmButton()).toHaveTextContent("確定（1000 本）");
    expect(confirmButton()).toBeDisabled();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "一份書單最多放 1000 本，請再取消勾選 1 本。之前選的書有 1 本已取消開放，也算在內。",
    );

    fireEvent.click(row("書 k0"));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    await press("確定（999 本）");
    const ids = onConfirm.mock.calls[0][0] as string[];
    expect(ids).toHaveLength(MAX_SHELF_BOOK_IDS);
    expect(ids).toContain("h1");
    expect(ids).not.toContain("k0");
  });

  it("confirms exactly 1000 books, and says nothing about hidden ones past that", async () => {
    renderPicker({ books: manyBooks(MAX_SHELF_BOOK_IDS + 1) });
    await press("全選");
    expect(screen.getByRole("alert")).toHaveTextContent(
      /^一份書單最多放 1000 本，請再取消勾選 1 本。$/,
    );

    fireEvent.click(row("書 k0"));
    expect(confirmButton()).toHaveTextContent("確定（1000 本）");
    expect(confirmButton()).toBeEnabled();
  });
});

describe("PublicShareBookPicker · 全選", () => {
  it("selects the books that are not loaded yet too", async () => {
    const { onConfirm } = renderPicker({ books: manyBooks(101) });
    expect(screen.getAllByRole("checkbox")).toHaveLength(100);
    expect(button("載入更多（已顯示 100 / 共 101 本）")).toBeInTheDocument();

    await press("全選");
    await press("確定（101 本）");

    expect(onConfirm.mock.calls[0][0]).toContain("k100");
  });

  it("selects and unselects only what the search found", async () => {
    const { onConfirm } = renderPicker({
      books: [
        makeBook("b1", { author: "金庸" }),
        makeBook("b2", { author: "金庸" }),
        makeBook("b3"),
      ],
      initialIds: ["b3"],
    });

    await search("金庸");
    expect(screen.getByText("顯示 2 / 3 本")).toBeInTheDocument();
    await press("全選");
    expect(confirmButton()).toHaveTextContent("確定（3 本）");

    await press("取消全選");
    expect(confirmButton()).toHaveTextContent("確定（1 本）");
    await press(confirmButton());
    expect(onConfirm).toHaveBeenCalledWith(["b3"]);
  });

  it("offers 取消全選 only while every listed book is selected", async () => {
    renderPicker({ initialIds: ["b1", "b2"] });
    expect(button("全選")).toBeEnabled();

    fireEvent.click(row("書 b3"));
    expect(button("取消全選")).toBeEnabled();
    fireEvent.click(row("書 b1"));
    expect(button("全選")).toBeEnabled();
  });
});

describe("PublicShareBookPicker · 只看已選", () => {
  it("keeps an unchecked book listed until the filter is turned on again", async () => {
    renderPicker({ initialIds: ["b1", "b2"] });
    await press("只看已選");
    expect(button("只看已選")).toHaveAttribute("aria-pressed", "true");
    expect(listedTitles()).toEqual(["書 b1", "書 b2"]);

    fireEvent.click(row("書 b1"));
    expect(row("書 b1")).not.toBeChecked();
    expect(listedTitles()).toEqual(["書 b1", "書 b2"]);

    await press("只看已選");
    expect(listedTitles()).toEqual(["書 b1", "書 b2", "書 b3"]);
    await press("只看已選");
    expect(listedTitles()).toEqual(["書 b2"]);
  });

  it("drops an unchecked book from the list when the search text changes", async () => {
    renderPicker({ initialIds: ["b1", "b2"] });
    await press("只看已選");
    fireEvent.click(row("書 b1"));

    await search("書");

    expect(listedTitles()).toEqual(["書 b2"]);
  });

  it("limits 取消全選 to the picks it lists", async () => {
    const { onConfirm } = renderPicker({ initialIds: ["b1", "b2"] });
    await press("只看已選");
    await press("取消全選");
    expect(confirmButton()).toBeDisabled();
    // Nothing went out of reach: both are still listed and can be taken back.
    await press("全選");
    await press("確定（2 本）");

    expect(onConfirm).toHaveBeenCalledWith(["b1", "b2"]);
  });

  it("explains an empty list when nothing is picked", async () => {
    renderPicker();
    await press("只看已選");

    expect(screen.getByText("還沒選任何書")).toBeInTheDocument();
    expect(button("全選")).toBeDisabled();
  });
});

describe("PublicShareBookPicker · search", () => {
  it("says the picks are kept when nothing matches, and clears back to the whole list", async () => {
    renderPicker({ initialIds: ["b1"] });
    await search(" 沒有這本 ");

    expect(screen.getByText("找不到符合「沒有這本」的書")).toBeInTheDocument();
    expect(screen.getByText(/之前選的 1 本都還在/)).toBeInTheDocument();
    expect(button("全選")).toBeDisabled();
    expect(confirmButton()).toHaveTextContent("確定（1 本）");

    await press("清除搜尋");
    expect(listedTitles()).toHaveLength(3);
    expect(screen.getByLabelText("搜尋書名或作者")).toHaveFocus();
    expect(screen.getByLabelText("搜尋書名或作者")).toHaveValue("");
  });
});

describe("PublicShareBookPicker · leaving and saving", () => {
  it("closes the window through the X, and only cancels through 返回 and 取消", async () => {
    const { onClose, onCancel, onConfirm } = renderPicker();

    await press("返回上一頁");
    await press("取消");
    expect(onCancel).toHaveBeenCalledTimes(2);
    expect(onClose).not.toHaveBeenCalled();

    await press("關閉");
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("disables its buttons while saving, except 返回 and the X", () => {
    renderPicker({ initialIds: ["b1"], saving: true });

    expect(button("儲存中…")).toBeDisabled();
    for (const name of ["取消", "全選", "只看已選"]) {
      expect(button(name)).toBeDisabled();
    }
    expect(button("返回上一頁")).toBeEnabled();
    expect(button("關閉")).toBeEnabled();
  });

  it("shows the parent's failure and keeps the selection", () => {
    renderPicker({ initialIds: ["b1"], errorMsg: "儲存失敗" });

    expect(screen.getByRole("alert")).toHaveTextContent("儲存失敗");
    expect(row("書 b1")).toBeChecked();
  });
});
