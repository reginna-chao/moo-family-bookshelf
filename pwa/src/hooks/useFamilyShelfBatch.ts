import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PREF_CAP_TEXT } from "moo-family-bookshelf-shared/borrow/batchMessages";
import {
  batchMarkState,
  batchPrefTargets,
  exceedsPrefCap,
  planBatchBorrow,
  type BatchBorrowPlan,
} from "moo-family-bookshelf-shared/familyShelf/batchActions";
import {
  useBatchBorrowDialog,
  type BatchBorrowDialogState,
  type BatchNoticeInput,
} from "./useBatchBorrowDialog";
import { useFamilyData } from "./useFamilyData";
import type { BookWithMember } from "./useFamilyShelfBooks";
import { useShelfSelection, type ShelfSelection } from "./useShelfSelection";
import type { ShelfSelectControl } from "./ShelfSelectContext";
// Twin: extension/src/dialog/useFamilyShelfBatch.ts — keep behaviour in step (.claude/rules/frontend.md → Extension ↔ PWA twins).

export interface UseFamilyShelfBatchParams {
  /** The books on screen; empty in the series-card view. Keep the array stable between renders. */
  books: readonly BookWithMember[];
  /** False in the series-card view. Turning false ends the multi-select. */
  canSelect: boolean;
  userId: string;
  viewerCanLend: boolean;
  memberCanLendMap: ReadonlyMap<string, boolean>;
  pendingBookIds: ReadonlySet<string>;
  isHidden: (ownerId: string, bookId: string) => boolean;
  isFavorite: (ownerId: string, bookId: string) => boolean;
  onToggleHidden: (ownerId: string, bookId: string) => void;
  onToggleFavorite: (ownerId: string, bookId: string) => void;
}

/** `key` identifies one notice, so the same text shown twice is read out twice. */
export interface BatchNoticeState extends BatchNoticeInput {
  key: number;
}

export interface FamilyShelfBatch extends BatchBorrowDialogState<BookWithMember> {
  /** The 「多選」 switch, for `ShelfSelectContext`. */
  select: ShelfSelectControl;
  selection: ShelfSelection<BookWithMember>;
  plan: BatchBorrowPlan<BookWithMember>;
  /** Which hide / favorite actions would change something. */
  marks: ReturnType<typeof batchMarkState>;
  onHide: () => void;
  onUnhide: () => void;
  onFavorite: () => void;
  onUnfavorite: () => void;
  notice: BatchNoticeState | null;
}

/**
 * Multi-select on the family shelf: the ticks, what each batch action would do
 * to them, and the actions. An action that went through unticks the books on
 * screen but stays in the mode; one that was refused keeps the ticks.
 */
export function useFamilyShelfBatch({
  books,
  canSelect,
  userId,
  viewerCanLend,
  memberCanLendMap,
  pendingBookIds,
  isHidden,
  isFavorite,
  onToggleHidden,
  onToggleFavorite,
}: UseFamilyShelfBatchParams): FamilyShelfBatch {
  const {
    apiClient,
    familyId,
    refreshBorrowRequests,
    hiddenRefs,
    favoriteRefs,
  } = useFamilyData();
  const selection = useShelfSelection(books);
  const { selectedBooks, start, stop, clearVisible } = selection;
  const selecting = selection.selecting && canSelect;
  const toggleRef = useRef<HTMLButtonElement>(null);
  const [notice, setNotice] = useState<BatchNoticeState | null>(null);

  const showNotice = useCallback(
    (next: BatchNoticeInput) =>
      setNotice((prev) => ({ ...next, key: (prev?.key ?? 0) + 1 })),
    [],
  );

  // An open series can close by itself (its last book was hidden), without going through onBack.
  useEffect(() => {
    if (canSelect) return;
    stop();
    setNotice(null);
  }, [canSelect, stop]);

  const onSelectingToggle = useCallback(() => {
    // A notice belongs to the mode: leaving drops it, entering starts without one.
    setNotice(null);
    if (selecting) stop();
    else start();
  }, [selecting, start, stop]);
  const select = useMemo<ShelfSelectControl>(
    () => ({ canSelect, selecting, onSelectingToggle, toggleRef }),
    [canSelect, selecting, onSelectingToggle, toggleRef],
  );

  const plan = useMemo(
    () =>
      planBatchBorrow({
        books: selectedBooks,
        viewerId: userId,
        viewerCanLend,
        memberCanLend: memberCanLendMap,
        pendingBookIds,
      }),
    [selectedBooks, userId, viewerCanLend, memberCanLendMap, pendingBookIds],
  );
  const marks = useMemo(
    () => batchMarkState(selectedBooks, isHidden, isFavorite),
    [selectedBooks, isHidden, isFavorite],
  );

  const onDone = useCallback(
    (next: BatchNoticeInput) => {
      clearVisible();
      showNotice(next);
    },
    [clearVisible, showNotice],
  );
  const borrowDialog = useBatchBorrowDialog({
    apiClient,
    familyId,
    refreshBorrowRequests,
    plan,
    toggleRef,
    onDone,
  });

  const markSelected = (kind: "hidden" | "favorites", marked: boolean) => {
    const isMarked = kind === "hidden" ? isHidden : isFavorite;
    const targets = batchPrefTargets(selectedBooks, isMarked, kind, marked);
    if (
      marked &&
      exceedsPrefCap(hiddenRefs.size, favoriteRefs.size, targets.length)
    ) {
      // Replaces the old notice instead of clearing it first, so its key moves on.
      showNotice({ tone: "warning", text: PREF_CAP_TEXT });
      return;
    }
    setNotice(null);
    const toggle = kind === "hidden" ? onToggleHidden : onToggleFavorite;
    for (const { ownerId, bookId } of targets) toggle(ownerId, bookId);
    clearVisible();
    // With no ticks left the 「動作」 button is disabled and would lose the focus.
    toggleRef.current?.focus({ preventScroll: true });
  };

  return {
    ...borrowDialog,
    openDialog: () => {
      setNotice(null);
      borrowDialog.openDialog();
    },
    select,
    selection,
    plan,
    marks,
    onHide: () => markSelected("hidden", true),
    onUnhide: () => markSelected("hidden", false),
    onFavorite: () => markSelected("favorites", true),
    onUnfavorite: () => markSelected("favorites", false),
    notice,
  };
}
