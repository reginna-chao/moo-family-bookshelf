import {
  ShelfActionMenu,
  type ShelfActionMenuProps,
} from "@/components/ShelfActionMenu";

export interface ShelfActionBarProps extends Omit<
  ShelfActionMenuProps,
  "disabled"
> {
  /** Ticked books on screen. */
  selectedCount: number;
}

/** The bar above the bottom navigation while multi-select is on (PWA). */
export function ShelfActionBar({
  selectedCount,
  ...menu
}: ShelfActionBarProps) {
  return (
    <div
      role="toolbar"
      aria-label="批次操作工具列"
      className="fixed inset-x-0 mx-auto max-w-md bottom-[var(--bottom-nav-total)] bg-white border-t border-gray-200 shadow-[0_-2px_8px_rgba(0,0,0,0.06)] px-4 py-2 flex items-center gap-3 z-30"
    >
      <span className="text-sm text-gray-700 font-medium">
        已選 {selectedCount} 本
      </span>
      <ShelfActionMenu {...menu} disabled={selectedCount === 0} />
    </div>
  );
}
