import type { Ref } from "react";
import { Search } from "lucide-react";
import { HINT, INPUT } from "@/components/publicShareStyles";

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
      <div className="relative">
        <Search
          size={14}
          aria-hidden="true"
          className="absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-500"
        />
        <input
          ref={inputRef}
          type="text"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder="搜尋書名或作者..."
          aria-label="搜尋書名或作者"
          className={`${INPUT} pl-8`}
        />
      </div>
      {hint && <p className={HINT}>{hint}</p>}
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

const TOOL =
  "whitespace-nowrap rounded-lg border px-2.5 py-1 text-xs font-medium leading-[1.4] disabled:cursor-not-allowed disabled:opacity-50 enabled:hover:border-blue-600 enabled:hover:text-blue-600";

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
    <div className="my-2.5 flex items-center gap-2">
      <span
        aria-live="polite"
        className="flex-1 text-[13px] tabular-nums text-gray-600"
      >
        已選{" "}
        <strong className="font-semibold text-gray-900">{selectedCount}</strong>{" "}
        本
      </span>
      <button
        type="button"
        aria-pressed={pickedOnly}
        onClick={onTogglePickedOnly}
        disabled={disabled}
        className={`${TOOL} ${
          pickedOnly
            ? "border-blue-600 bg-blue-50 text-blue-600"
            : "border-gray-300 text-gray-600"
        }`}
      >
        只看已選
      </button>
      <button
        type="button"
        onClick={onToggleAll}
        disabled={listEmpty || disabled}
        className={`${TOOL} border-gray-300 text-gray-600`}
      >
        {allSelected ? "取消全選" : "全選"}
      </button>
    </div>
  );
}
