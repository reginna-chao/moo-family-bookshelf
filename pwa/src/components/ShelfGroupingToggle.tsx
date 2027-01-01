import type { ShelfGrouping } from "moo-family-bookshelf-shared/familyShelf/series";

export interface ShelfGroupingToggleProps {
  grouping: ShelfGrouping;
  onChange: (grouping: ShelfGrouping) => void;
  /** Both buttons, while books are being ticked. */
  disabled?: boolean;
}

const OPTIONS: readonly {
  value: ShelfGrouping;
  label: string;
  roundedClass: string;
}[] = [
  { value: "books", label: "書籍", roundedClass: "rounded-l-lg" },
  { value: "series", label: "系列", roundedClass: "rounded-r-lg -ml-px" },
];

/** Switches the family shelf between single books and series cards. */
export function ShelfGroupingToggle({
  grouping,
  onChange,
  disabled = false,
}: ShelfGroupingToggleProps) {
  return (
    <div
      role="group"
      aria-label="家庭書櫃分組方式"
      className="inline-flex flex-shrink-0"
    >
      {OPTIONS.map(({ value, label, roundedClass }) => {
        const active = grouping === value;
        const stateClasses = active
          ? "relative bg-blue-50 border-blue-600 text-blue-600 font-semibold"
          : "bg-white border-gray-300 text-gray-500";
        return (
          <button
            key={value}
            type="button"
            aria-pressed={active}
            disabled={disabled}
            onClick={() => onChange(value)}
            className={`h-10 px-4 inline-flex items-center justify-center border text-sm whitespace-nowrap disabled:opacity-50 disabled:cursor-not-allowed ${roundedClass} ${stateClasses}`}
          >
            {label}
          </button>
        );
      })}
    </div>
  );
}
