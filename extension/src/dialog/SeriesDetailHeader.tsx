import { useEffect, useRef } from "react";
import { ChevronLeft } from "lucide-react";
import { useShelfSelectControl } from "./ShelfSelectContext";
import { ShelfSelectToggle } from "./ShelfSelectToggle";
import type { FamilyShelfViewMode } from "./useFamilyShelfViewMode";
import { ViewModeToggle } from "./ViewModeToggle";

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
    <div className="moo-series-detail">
      <div className="moo-series-detail__bar">
        <button
          ref={backRef}
          type="button"
          onClick={onBack}
          className="moo-button moo-button--ghost moo-series-detail__back"
        >
          <ChevronLeft size={16} aria-hidden="true" />
          返回系列
        </button>
        <div className="moo-shelf-select-group">
          {select?.canSelect && (
            <ShelfSelectToggle
              selecting={select.selecting}
              onSelectingToggle={select.onSelectingToggle}
              toggleRef={select.toggleRef}
            />
          )}
          <ViewModeToggle mode={viewMode} onChange={onViewModeChange} />
        </div>
      </div>
      <h3 className="moo-series-detail__title">{title}</h3>
      <p className="moo-series-detail__count">{count} 本</p>
    </div>
  );
}
