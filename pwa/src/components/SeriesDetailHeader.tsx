import { useEffect, useRef } from "react";
import { ChevronLeft } from "lucide-react";
import { ShelfSelectToggle } from "@/components/ShelfSelectToggle";
import {
  ViewModeToggle,
  type FamilyShelfViewMode,
} from "@/components/ViewModeToggle";
import { useShelfSelectControl } from "@/hooks/ShelfSelectContext";

export interface SeriesDetailHeaderProps {
  title: string;
  /** Books listed below the header. */
  count: number;
  onBack: () => void;
  viewMode: FamilyShelfViewMode;
  onViewModeChange: (mode: FamilyShelfViewMode) => void;
}

/** Replaces the family-shelf toolbar while a series is open; focuses the back button on mount. */
export function SeriesDetailHeader({
  title,
  count,
  onBack,
  viewMode,
  onViewModeChange,
}: SeriesDetailHeaderProps) {
  const backRef = useRef<HTMLButtonElement>(null);
  const select = useShelfSelectControl();

  useEffect(() => backRef.current?.focus(), []);

  return (
    <div className="mb-3">
      <div className="mb-3 flex items-center justify-between gap-2">
        <button
          ref={backRef}
          type="button"
          onClick={onBack}
          className="inline-flex h-10 items-center gap-1 rounded-lg border border-gray-300 bg-white pl-2 pr-3 text-sm text-gray-700"
        >
          <ChevronLeft size={18} aria-hidden="true" />
          返回系列
        </button>
        <div className="flex items-center gap-2">
          {select?.canSelect && (
            <ShelfSelectToggle
              selecting={select.selecting}
              onToggle={select.onSelectingToggle}
              buttonRef={select.toggleRef}
            />
          )}
          <ViewModeToggle mode={viewMode} onChange={onViewModeChange} />
        </div>
      </div>
      <h2 className="break-words text-xl font-bold text-gray-900">{title}</h2>
      <p className="mt-1 text-xs text-gray-500">{count} 本</p>
    </div>
  );
}
