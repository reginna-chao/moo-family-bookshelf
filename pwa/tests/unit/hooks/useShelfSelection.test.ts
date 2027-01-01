import { describe, it, expect } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { useShelfSelection } from "@/hooks/useShelfSelection";

/**
 * The ticks behind the family shelf's multi-select. The rule the whole feature leans on: a ticked
 * book that leaves the screen (search, filter, category) keeps its tick but counts for nothing until
 * it is back, so an action on what is shown never touches it; only leaving the mode forgets it.
 *
 * Mirrors extension/tests/unit/dialog/useShelfSelection.test.ts.
 */

interface Book {
  bookId: string;
}

const A: Book = { bookId: "a" };
const B: Book = { bookId: "b" };
const C: Book = { bookId: "c" };

function renderSelection(books: Book[]) {
  const view = renderHook(
    ({ shown }: { shown: Book[] }) => useShelfSelection(shown),
    { initialProps: { shown: books } },
  );
  const current = () => view.result.current;
  return {
    current,
    show: (shown: Book[]) => view.rerender({ shown }),
    toggle: (book: Book) => act(() => current().toggle(book.bookId)),
    toggleAll: () => act(() => current().toggleAll()),
    clearVisible: () => act(() => current().clearVisible()),
    start: () => act(() => current().start()),
    stop: () => act(() => current().stop()),
    selectedIds: () => current().selectedBooks.map((b) => b.bookId),
  };
}

describe("useShelfSelection", () => {
  it("starts outside the mode with nothing ticked", () => {
    const s = renderSelection([A, B]);

    expect(s.current().selecting).toBe(false);
    expect(s.selectedIds()).toEqual([]);
    expect(s.current().allSelected).toBe(false);
    expect(s.current().someSelected).toBe(false);
  });

  it("ticks and unticks one book, listing the ticked ones in list order", () => {
    const s = renderSelection([A, B, C]);

    s.toggle(C);
    s.toggle(A);
    expect(s.selectedIds()).toEqual(["a", "c"]);
    expect(s.current().isSelected("a")).toBe(true);
    expect(s.current().isSelected("b")).toBe(false);

    s.toggle(A);
    expect(s.selectedIds()).toEqual(["c"]);
  });

  it.each([
    { name: "none", ticked: [], all: false, some: false },
    { name: "one of two", ticked: [A], all: false, some: true },
    { name: "both", ticked: [A, B], all: true, some: false },
  ])(
    "reports all / some with $name of the books ticked",
    ({ ticked, all, some }) => {
      const s = renderSelection([A, B]);
      for (const book of ticked) s.toggle(book);

      expect(s.current().allSelected).toBe(all);
      expect(s.current().someSelected).toBe(some);
    },
  );

  it("never reports an empty list as all ticked", () => {
    const s = renderSelection([]);
    expect(s.current().allSelected).toBe(false);
  });

  it("toggleAll completes a partial selection, then unticks everything", () => {
    const s = renderSelection([A, B, C]);
    s.toggle(B);

    s.toggleAll();
    expect(s.selectedIds()).toEqual(["a", "b", "c"]);

    s.toggleAll();
    expect(s.selectedIds()).toEqual([]);
  });

  it("counts only the books on screen once the list gets shorter", () => {
    const s = renderSelection([A, B, C]);
    s.toggle(A);
    s.toggle(B);

    s.show([B, C]);
    expect(s.selectedIds()).toEqual(["b"]);

    s.show([B]);
    expect(s.current().allSelected).toBe(true);
  });

  describe("ticks on books that are off screen", () => {
    it("survive select-all and unselect-all of another list", () => {
      const s = renderSelection([A, B, C]);
      s.toggle(A);

      s.show([B, C]);
      s.toggleAll();
      expect(s.selectedIds()).toEqual(["b", "c"]);
      s.toggleAll();
      expect(s.selectedIds()).toEqual([]);

      s.show([A, B, C]);
      expect(s.selectedIds()).toEqual(["a"]);
    });

    it("survive clearVisible, which unticks the books on screen", () => {
      const s = renderSelection([A, B, C]);
      s.toggle(A);

      s.show([B, C]);
      s.toggle(B);
      s.clearVisible();
      expect(s.selectedIds()).toEqual([]);

      s.show([A, B, C]);
      expect(s.selectedIds()).toEqual(["a"]);
    });

    it("are forgotten by stop", () => {
      const s = renderSelection([A, B]);
      s.start();
      s.toggle(A);

      s.show([B]);
      s.stop();

      s.show([A, B]);
      expect(s.selectedIds()).toEqual([]);
    });
  });

  it("start enters the mode; stop leaves it and clears the ticks", () => {
    const s = renderSelection([A, B]);

    s.start();
    s.toggle(A);
    expect(s.current().selecting).toBe(true);

    s.stop();
    expect(s.current().selecting).toBe(false);
    expect(s.selectedIds()).toEqual([]);
  });

  it("clearVisible stays in the mode", () => {
    const s = renderSelection([A]);
    s.start();
    s.toggle(A);

    s.clearVisible();

    expect(s.selectedIds()).toEqual([]);
    expect(s.current().selecting).toBe(true);
  });
});
