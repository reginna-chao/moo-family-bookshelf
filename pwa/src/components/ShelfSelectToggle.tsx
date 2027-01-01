import type { RefObject } from "react";

export interface ShelfSelectToggleProps {
  selecting: boolean;
  onToggle: () => void;
  buttonRef: RefObject<HTMLButtonElement | null>;
}

/** Turns the family shelf's multi-select on and off; also takes the focus back after a batch action. */
export function ShelfSelectToggle({
  selecting,
  onToggle,
  buttonRef,
}: ShelfSelectToggleProps) {
  const stateClasses = selecting
    ? "bg-blue-50 border-blue-600 text-blue-600 font-semibold"
    : "bg-white border-gray-300 text-gray-500";
  return (
    <button
      ref={buttonRef}
      type="button"
      aria-pressed={selecting}
      onClick={onToggle}
      className={`h-10 px-3 inline-flex flex-shrink-0 items-center justify-center rounded-lg border text-sm whitespace-nowrap ${stateClasses}`}
    >
      {selecting ? "完成" : "多選"}
    </button>
  );
}
