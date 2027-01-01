import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PREF_CAP_TEXT } from "moo-family-bookshelf-shared/borrow/batchMessages";
import {
  batchMarkState,
  batchPrefTargets,
  exceedsPrefCap,
  planBatchBorrow,
  type BatchBorrowPlan,
} from "moo-family-bookshelf-shared/familyShelf/batchActions";
import { useFamilyData } from "./FamilyDataContext";
import type { ShelfSelectControl } from "./ShelfSelectContext";
import {
  useBatchBorrowDialog,
  type BatchBorrowDialogState,
  type BatchNoticeInput,
} from "./useBatchBorrowDialog";
import type { FamilyShelfBook } from "./useFamilyShelfBooks";
import { useShelfSelection, type ShelfSelection } from "./useShelfSelection";
// Twin: pwa/src/hooks/useFamilyShelfBatch.ts — keep behaviour in step (.claude/rules/frontend.md → Extension ↔ PWA twins).

export interface UseFamilyShelfBatchParams {
  /** The books on screen; empty in the series-card view. */
  books: readonly FamilyShelfBook[];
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

/** Which of the hide / favorite actions would change something. */
export type BatchMarks = ReturnType<typeof batchMarkState>;

export interface BatchNoticeState extends BatchNoticeInput {
  /** Changes with every notice, so a repeated text is read out again. */
  key: number;
}

export interface FamilyShelfBatch extends BatchBorrowDialogState<FamilyShelfBook> {
  select: ShelfSelectControl;
  selection: ShelfSelection<FamilyShelfBook>;
  plan: BatchBorrowPlan<FamilyShelfBook>;
  marks: BatchMarks;
  onHide: () => void;
  onUnhide: () => void;
  onFavorite: () => void;
  onUnfavorite: () => void;
  notice: BatchNoticeState | null;
}

/**
 * Multi-select on the family shelf: the ticks, what each batch action would do
 * to the ticked books, the four hide / favorite actions, the borrow confirm
 * window and the notice after an action. The mode ends by itself when nothing
 * on screen can be ticked any more, e.g. an open series closed because its last
 * book was hidden.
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

  // The notice belongs to the mode: it goes away with it, on 「完成」 (below) as well as here.
  useEffect(() => {
    if (canSelect) return;
    stop();
    setNotice(null);
  }, [canSelect, stop]);

  const showNotice = useCallback((next: BatchNoticeInput) => {
    setNotice((prev) => ({ ...next, key: (prev?.key ?? 0) + 1 }));
  }, []);

  const onSelectingToggle = useCallback(() => {
    setNotice(null);
    if (selecting) stop();
    else start();
  }, [selecting, start, stop]);

  const select = useMemo(
    () => ({ canSelect, selecting, onSelectingToggle, toggleRef }),
    [canSelect, selecting, onSelectingToggle, toggleRef],
  );

  const onDone = useCallback(
    (done: BatchNoticeInput) => {
      clearVisible();
      showNotice(done);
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

  const applyMark = (kind: "hidden" | "favorites", marked: boolean) => {
    const isMarked = kind === "hidden" ? isHidden : isFavorite;
    const toggleMark = kind === "hidden" ? onToggleHidden : onToggleFavorite;
    const targets = batchPrefTargets(selectedBooks, isMarked, kind, marked);
    if (
      marked &&
      exceedsPrefCap(hiddenRefs.size, favoriteRefs.size, targets.length)
    ) {
      // Replaces the old notice without clearing it first, or a second refusal would reuse its key.
      showNotice({ tone: "warning", text: PREF_CAP_TEXT });
      return;
    }
    setNotice(null);
    targets.forEach(({ ownerId, bookId }) => toggleMark(ownerId, bookId));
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
    onHide: () => applyMark("hidden", true),
    onUnhide: () => applyMark("hidden", false),
    onFavorite: () => applyMark("favorites", true),
    onUnfavorite: () => applyMark("favorites", false),
    notice,
  };
}
