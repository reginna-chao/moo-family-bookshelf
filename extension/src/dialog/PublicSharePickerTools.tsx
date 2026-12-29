import type { Ref } from "react";
import { Search } from "lucide-react";

export interface PublicSharePickerSearchProps {
  inputRef: Ref<HTMLInputElement>;
  value: string;
  onChange: (term: string) => void;
  /** Result count while searching; empty otherwise. */
  hint: string;
}

export function PublicSharePickerSearch({
  inputRef,
  value,
  onChange,
  hint,
}: PublicSharePickerSearchProps) {
  return (
    <>
      <div className="moo-public-share__search">
        <Search size={14} aria-hidden="true" />
        <input
          ref={inputRef}
          type="text"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder="搜尋書名或作者..."
          aria-label="搜尋書名或作者"
          className="moo-form-input moo-public-share__input"
        />
      </div>
      {hint && <p className="moo-public-share__hint">{hint}</p>}
    </>
  );
}

export interface PublicSharePickerToolsProps {
  selectedCount: number;
  /** 只看已選 is on. */
  pickedOnly: boolean;
  onTogglePickedOnly: () => void;
  /** Every listed book is selected, so 全選 turns into 取消全選. */
  allSelected: boolean;
  listEmpty: boolean;
  onToggleAll: () => void;
  disabled: boolean;
}

/** How many books are picked, and the two shortcuts over the listed ones. */
export function PublicSharePickerTools({
  selectedCount,
  pickedOnly,
  onTogglePickedOnly,
  allSelected,
  listEmpty,
  onToggleAll,
  disabled,
}: PublicSharePickerToolsProps) {
  return (
    <div className="moo-public-share__tools">
      <span aria-live="polite" className="moo-public-share__count">
        已選 <strong>{selectedCount}</strong> 本
      </span>
      <button
        type="button"
        aria-pressed={pickedOnly}
        onClick={onTogglePickedOnly}
        disabled={disabled}
        className="moo-public-share__tool"
      >
        只看已選
      </button>
      <button
        type="button"
        onClick={onToggleAll}
        disabled={listEmpty || disabled}
        className="moo-public-share__tool"
      >
        {allSelected ? "取消全選" : "全選"}
      </button>
    </div>
  );
}
