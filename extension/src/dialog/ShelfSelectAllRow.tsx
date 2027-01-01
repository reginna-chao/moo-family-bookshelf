import { useEffect, useRef } from "react";

export interface ShelfSelectAllRowProps {
  allSelected: boolean;
  someSelected: boolean;
  onToggleAll: () => void;
}

/** 「全選」 for the books on screen; half-ticked while only some of them are. */
export function ShelfSelectAllRow({
  allSelected,
  someSelected,
  onToggleAll,
}: ShelfSelectAllRowProps) {
  const checkboxRef = useRef<HTMLInputElement>(null);

  // `indeterminate` has no HTML attribute, so React cannot set it.
  useEffect(() => {
    if (checkboxRef.current) checkboxRef.current.indeterminate = someSelected;
  }, [someSelected]);

  return (
    <label className="moo-shelf-select-all">
      <input
        ref={checkboxRef}
        type="checkbox"
        checked={allSelected}
        onChange={onToggleAll}
        className="moo-shelf-select-checkbox"
      />
      全選
    </label>
  );
}
