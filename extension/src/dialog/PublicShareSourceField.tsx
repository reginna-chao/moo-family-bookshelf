import { useId } from "react";
import { Plus } from "lucide-react";
import type { BookEntry, SelectionMode } from "../api/client";
import { LazyCover } from "./LazyCover";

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
    <fieldset className="moo-public-share__source" disabled={disabled}>
      <legend>要分享哪些書</legend>
      {options.map(({ mode, label, hint }) => (
        <label
          key={mode}
          className={
            mode === value
              ? "moo-public-share__radio moo-public-share__radio--on"
              : "moo-public-share__radio"
          }
        >
          <input
            type="radio"
            name={name}
            checked={mode === value}
            onChange={() => onChange(mode)}
          />
          <span>
            <span className="moo-public-share__radio-label">{label}</span>
            <span className="moo-public-share__radio-hint">{hint}</span>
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
    <div className="moo-public-share__picks">
      {!isEmpty && (
        <span className="moo-public-share__minis" aria-hidden="true">
          {books.slice(0, 4).map((book) => (
            <span key={book.bookId} className="moo-public-share__mini">
              <LazyCover
                src={book.coverUrl}
                alt=""
                width={20}
                height={30}
                className="moo-public-share__mini-cover"
                fallback={<span className="moo-public-share__mini-cover" />}
              />
            </span>
          ))}
        </span>
      )}
      <span className="moo-public-share__picks-count">
        {isEmpty ? "還沒挑書" : `已選 ${books.length} 本`}
      </span>
      <button
        type="button"
        onClick={onPick}
        disabled={disabled}
        className="moo-button moo-button--outline moo-button--xs"
      >
        {isEmpty && <Plus size={14} aria-hidden="true" />}
        {isEmpty ? "挑選書籍" : "更換書籍"}
      </button>
    </div>
  );
}
