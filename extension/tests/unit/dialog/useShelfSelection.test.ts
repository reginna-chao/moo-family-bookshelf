import { describe, it, expect } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useShelfSelection } from "@/dialog/useShelfSelection";

/**
 * The ticks of the family-shelf multi-select. A ticked book that leaves the screen (search, filter) keeps
 * its tick but counts for nothing until it is back; only `stop` forgets it. The PWA copy is held identical
 * by `useSyncCodeHostVerdict.parity.test.ts`.
 */

const A = { bookId: "a" };
const B = { bookId: "b" };
const C = { bookId: "c" };

function renderSelection(books = [A, B, C]) {
  const view = renderHook((shown) => useShelfSelection(shown), {
    initialProps: books,
  });
  return {
    get: () => view.result.current,
    show: (next: typeof books) => view.rerender(next),
    toggle: (bookId: string) => act(() => view.result.current.toggle(bookId)),
    toggleAll: () => act(() => view.result.current.toggleAll()),
    clearVisible: () => act(() => view.result.current.clearVisible()),
    start: () => act(() => view.result.current.start()),
    stop: () => act(() => view.result.current.stop()),
  };
}

type Selection = ReturnType<typeof renderSelection>;

const ticked = (s: Selection) => s.get().selectedBooks.map((b) => b.bookId);
const allState = (s: Selection) => [s.get().allSelected, s.get().someSelected];

describe("useShelfSelection", () => {
  it("starts outside the mode with nothing ticked, and start / stop switch it", () => {
    const s = renderSelection();
    expect(s.get().selecting).toBe(false);
    expect(ticked(s)).toEqual([]);

    s.start();
    expect(s.get().selecting).toBe(true);

    s.stop();
    expect(s.get().selecting).toBe(false);
  });

  it("toggles one book on and off, listing the ticked ones in list order", () => {
    const s = renderSelection();

    s.toggle("c");
    s.toggle("a");
    expect(ticked(s)).toEqual(["a", "c"]);
    expect(s.get().isSelected("a")).toBe(true);
    expect(s.get().isSelected("b")).toBe(false);
    expect(allState(s)).toEqual([false, true]);

    s.toggle("a");
    expect(ticked(s)).toEqual(["c"]);
  });

  it("ticks everything from a partial selection, then unticks everything", () => {
    const s = renderSelection();
    s.toggle("b");

    s.toggleAll();
    expect(ticked(s)).toEqual(["a", "b", "c"]);
    expect(allState(s)).toEqual([true, false]);

    s.toggleAll();
    expect(ticked(s)).toEqual([]);
    expect(allState(s)).toEqual([false, false]);
  });

  it("does not call an empty list fully ticked", () => {
    expect(allState(renderSelection([]))).toEqual([false, false]);
  });

  it("counts only the ticked books still on screen when the list shrinks", () => {
    const s = renderSelection();
    s.toggle("a");
    s.toggle("b");

    s.show([B, C]);
    expect(ticked(s)).toEqual(["b"]);

    s.show([B]);
    expect(ticked(s)).toEqual(["b"]);
    expect(allState(s)).toEqual([true, false]);
  });

  it("keeps an off-screen tick through 全選 and 取消全選", () => {
    const s = renderSelection();
    s.toggle("a");
    s.show([B, C]);

    s.toggleAll();
    expect(ticked(s)).toEqual(["b", "c"]);
    s.toggleAll();
    expect(ticked(s)).toEqual([]);

    s.show([A, B, C]);
    expect(ticked(s)).toEqual(["a"]);
  });

  it("clears only the on-screen ticks after an action", () => {
    const s = renderSelection();
    s.toggle("a");
    s.show([B, C]);
    s.toggle("b");

    s.clearVisible();
    expect(ticked(s)).toEqual([]);

    s.show([A, B, C]);
    expect(ticked(s)).toEqual(["a"]);
  });

  it("forgets the off-screen ticks too on stop", () => {
    const s = renderSelection();
    s.start();
    s.toggle("a");
    s.show([B, C]);

    s.stop();
    s.show([A, B, C]);

    expect(ticked(s)).toEqual([]);
    expect(s.get().isSelected("a")).toBe(false);
  });
});
