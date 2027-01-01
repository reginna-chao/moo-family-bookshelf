import { useCallback, useMemo, useState } from "react";
// Twin: extension/src/dialog/useShelfSelection.ts — keep identical; parity-tested (.claude/rules/frontend.md → Extension ↔ PWA twins).

export interface ShelfSelection<T> {
  selecting: boolean;
  start: () => void;
  /** Leaves the mode and clears every tick, off-screen ones included. */
  stop: () => void;
  /** Ticked books that are on screen, in list order. */
  selectedBooks: T[];
  isSelected: (bookId: string) => boolean;
  toggle: (bookId: string) => void;
  allSelected: boolean;
  someSelected: boolean;
  /** Every on-screen book ticked → untick the on-screen ones; otherwise tick them all. Off-screen ticks stay. */
  toggleAll: () => void;
  /** Unticks the on-screen books only. */
  clearVisible: () => void;
}

function withoutBooks(
  ids: ReadonlySet<string>,
  books: readonly { bookId: string }[],
): ReadonlySet<string> {
  const next = new Set(ids);
  for (const { bookId } of books) next.delete(bookId);
  return next;
}

function withBooks(
  ids: ReadonlySet<string>,
  books: readonly { bookId: string }[],
): ReadonlySet<string> {
  const next = new Set(ids);
  for (const { bookId } of books) next.add(bookId);
  return next;
}

/**
 * Multi-select over the books on screen. A ticked book that leaves the list
 * (filter, category, search) keeps its tick but counts for nothing until it is
 * back; only `stop` forgets it.
 */
export function useShelfSelection<T extends { bookId: string }>(
  books: readonly T[],
): ShelfSelection<T> {
  const [selecting, setSelecting] = useState(false);
  // May hold ids that are not in `books` right now.
  const [ids, setIds] = useState<ReadonlySet<string>>(new Set());

  const selectedBooks = useMemo(
    () => books.filter((book) => ids.has(book.bookId)),
    [books, ids],
  );
  const allSelected = books.length > 0 && selectedBooks.length === books.length;
  const someSelected = selectedBooks.length > 0 && !allSelected;

  const start = useCallback(() => setSelecting(true), []);

  const stop = useCallback(() => {
    setSelecting(false);
    // Already empty: keep the same object, so nothing re-renders.
    setIds((prev) => (prev.size === 0 ? prev : new Set()));
  }, []);

  const isSelected = useCallback((bookId: string) => ids.has(bookId), [ids]);

  const toggle = useCallback((bookId: string) => {
    setIds((prev) => {
      const next = new Set(prev);
      if (!next.delete(bookId)) next.add(bookId);
      return next;
    });
  }, []);

  const toggleAll = useCallback(() => {
    const update = allSelected ? withoutBooks : withBooks;
    setIds((prev) => update(prev, books));
  }, [books, allSelected]);

  const clearVisible = useCallback(() => {
    setIds((prev) => withoutBooks(prev, books));
  }, [books]);

  return {
    selecting,
    start,
    stop,
    selectedBooks,
    isSelected,
    toggle,
    allSelected,
    someSelected,
    toggleAll,
    clearVisible,
  };
}
