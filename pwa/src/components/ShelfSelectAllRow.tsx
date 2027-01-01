import { useEffect, useRef } from "react";

export interface ShelfSelectAllRowProps {
  allSelected: boolean;
  /** Some, not all, of the books on screen are ticked. */
  someSelected: boolean;
  onToggleAll: () => void;
}

/** 「全選」 above the list: ticks or unticks every book on screen. */
export function ShelfSelectAllRow({
  allSelected,
  someSelected,
  onToggleAll,
}: ShelfSelectAllRowProps) {
  const checkboxRef = useRef<HTMLInputElement>(null);

  // `indeterminate` is a DOM property only; React has no prop for it.
  useEffect(() => {
    if (checkboxRef.current) checkboxRef.current.indeterminate = someSelected;
  }, [someSelected]);

  return (
    <label className="mb-3 inline-flex cursor-pointer items-center gap-2 text-sm text-gray-700">
      <input
        ref={checkboxRef}
        type="checkbox"
        checked={allSelected}
        onChange={onToggleAll}
        className="h-5 w-5 accent-blue-600"
      />
      全選
    </label>
  );
}
