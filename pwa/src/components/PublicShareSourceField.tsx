import { useId } from "react";
import { Plus } from "lucide-react";
import type { BookEntry, SelectionMode } from "@/api/client";
import { LazyCover } from "@/components/LazyCover";
import { BUTTON_XS, OUTLINE } from "@/components/publicShareStyles";

export interface PublicShareSourceFieldProps {
  value: SelectionMode;
  /** How many books are open to family now. */
  sharedCount: number;
  disabled: boolean;
  onChange: (value: SelectionMode) => void;
}

/** Which books a shelf shows: every shared one, or a hand-picked list. */
export function PublicShareSourceField({
  value,
  sharedCount,
  disabled,
  onChange,
}: PublicShareSourceFieldProps) {
  const name = useId();
  const options = [
    {
      mode: "all-shared" as const,
      label: "所有已開放的書",
      hint: `目前 ${sharedCount} 本。之後開放或取消開放書籍，這份書單會自動更新。`,
    },
    {
      mode: "explicit" as const,
      label: "自選書籍",
      hint: "從已開放的書裡，自己挑要放哪幾本。",
    },
  ];
  return (
    <fieldset className="flex min-w-0 flex-col gap-2" disabled={disabled}>
      <legend className="mb-1 text-[13px] font-medium text-gray-700">
        要分享哪些書
      </legend>
      {options.map(({ mode, label, hint }) => (
        <label
          key={mode}
          className={`flex cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2.5 hover:border-blue-600 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-blue-500 ${
            mode === value ? "border-blue-600 bg-blue-50" : "border-gray-200"
          }`}
        >
          <input
            type="radio"
            name={name}
            checked={mode === value}
            onChange={() => onChange(mode)}
            className="mt-0.5 h-4 w-4 shrink-0 accent-blue-600 outline-none"
          />
          <span>
            <span className="block text-[13px] font-semibold">{label}</span>
            <span className="block text-xs leading-normal text-gray-600">
              {hint}
            </span>
          </span>
        </label>
      ))}
    </fieldset>
  );
}

export interface PublicSharePicksRowProps {
  /** The picked books, shared or not. */
  books: BookEntry[];
  disabled: boolean;
  onPick: () => void;
}

/** What a hand-picked shelf holds, with the button that opens the picker. */
export function PublicSharePicksRow({
  books,
  disabled,
  onPick,
}: PublicSharePicksRowProps) {
  const isEmpty = books.length === 0;
  return (
    <div className="flex min-h-[50px] items-center gap-2.5 rounded-lg border border-gray-200 bg-gray-50 px-3 py-2">
      {!isEmpty && (
        <span className="flex" aria-hidden="true">
          {books.slice(0, 4).map((book) => (
            <span
              key={book.bookId}
              className="-ml-2 overflow-hidden rounded-[3px] border border-white first:ml-0"
            >
              <LazyCover
                src={book.coverUrl}
                alt=""
                className="block h-[30px] w-5 bg-gray-100 object-cover"
                fallback={<span className="block h-[30px] w-5 bg-gray-100" />}
              />
            </span>
          ))}
        </span>
      )}
      <span className="flex-1 text-[13px] text-gray-700">
        {isEmpty ? "還沒挑書" : `已選 ${books.length} 本`}
      </span>
      <button
        type="button"
        onClick={onPick}
        disabled={disabled}
        className={`${BUTTON_XS} ${OUTLINE}`}
      >
        {isEmpty && <Plus size={14} aria-hidden="true" />}
        {isEmpty ? "挑選書籍" : "更換書籍"}
      </button>
    </div>
  );
}
