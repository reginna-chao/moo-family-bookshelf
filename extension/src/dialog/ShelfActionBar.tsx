import { ShelfActionMenu } from "./ShelfActionMenu";
import type { FamilyShelfBatch } from "./useFamilyShelfBatch";

export interface ShelfActionBarProps {
  batch: Pick<
    FamilyShelfBatch,
    | "selection"
    | "plan"
    | "marks"
    | "openDialog"
    | "onFavorite"
    | "onUnfavorite"
    | "onHide"
    | "onUnhide"
  >;
}

/** Stays at the bottom of the family shelf during multi-select: the count and the 「動作」 menu. */
export function ShelfActionBar({ batch }: ShelfActionBarProps) {
  const count = batch.selection.selectedBooks.length;
  return (
    <div
      role="toolbar"
      aria-label="批次操作工具列"
      className="moo-shelf-action-bar"
    >
      <span className="moo-shelf-action-bar__count">已選 {count} 本</span>
      <ShelfActionMenu
        disabled={count === 0}
        plan={batch.plan}
        marks={batch.marks}
        onBorrow={batch.openDialog}
        onFavorite={batch.onFavorite}
        onUnfavorite={batch.onUnfavorite}
        onHide={batch.onHide}
        onUnhide={batch.onUnhide}
      />
    </div>
  );
}
