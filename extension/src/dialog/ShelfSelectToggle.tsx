import type { ShelfSelectControl } from "./ShelfSelectContext";

export type ShelfSelectToggleProps = Pick<
  ShelfSelectControl,
  "selecting" | "onSelectingToggle" | "toggleRef"
>;

/** Enters and leaves multi-select on the family shelf. */
export function ShelfSelectToggle({
  selecting,
  onSelectingToggle,
  toggleRef,
}: ShelfSelectToggleProps) {
  const className = [
    "moo-button moo-button--outline moo-shelf__tool-btn moo-shelf-select-toggle",
    selecting ? "moo-segmented__item--active" : "",
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <button
      ref={toggleRef}
      type="button"
      aria-pressed={selecting}
      onClick={onSelectingToggle}
      className={className}
    >
      {selecting ? "完成" : "多選"}
    </button>
  );
}
