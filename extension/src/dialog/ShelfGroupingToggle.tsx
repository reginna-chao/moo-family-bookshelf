import type { ShelfGrouping } from "moo-family-bookshelf-shared/familyShelf/series";

export interface ShelfGroupingToggleProps {
  grouping: ShelfGrouping;
  onChange: (grouping: ShelfGrouping) => void;
  /** Multi-select keeps the shelf on the list the ticks belong to. */
  disabled?: boolean;
}

const OPTIONS: readonly {
  value: ShelfGrouping;
  label: string;
  position: "first" | "last";
}[] = [
  { value: "books", label: "書籍", position: "first" },
  { value: "series", label: "系列", position: "last" },
];

/** Switches the family shelf between single books and series cards. */
export function ShelfGroupingToggle({
  grouping,
  onChange,
  disabled,
}: ShelfGroupingToggleProps) {
  return (
    <div
      role="group"
      aria-label="家庭書櫃分組方式"
      className="moo-segmented moo-grouping-toggle"
    >
      {OPTIONS.map(({ value, label, position }) => {
        const active = grouping === value;
        const className = [
          "moo-segmented__item",
          `moo-segmented__item--${position}`,
          active ? "moo-segmented__item--active" : "",
          "moo-grouping-toggle__btn",
        ]
          .filter(Boolean)
          .join(" ");
        return (
          <button
            key={value}
            type="button"
            aria-pressed={active}
            disabled={disabled}
            onClick={() => onChange(value)}
            className={className}
          >
            {label}
          </button>
        );
      })}
    </div>
  );
}
