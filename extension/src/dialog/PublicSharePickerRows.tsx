import React from "react";
import { BookOpen, Search } from "lucide-react";
import { BoolFlag, type BookEntry } from "../api/client";
import { LazyCover } from "./LazyCover";
import { PublicShareEmpty } from "./PublicShareNotices";
import { useLoadMore } from "./useLoadMore";

interface PickerRowProps {
  book: BookEntry;
  checked: boolean;
  onToggle: (bookId: string) => void;
}

/** One book in the picker; the whole row toggles it. */
const PickerRow = React.memo(function PickerRow({
  book,
  checked,
  onToggle,
}: PickerRowProps) {
  return (
    <label
      className={
        checked
          ? "moo-public-share__book moo-public-share__book--on"
          : "moo-public-share__book"
      }
    >
      <input
        type="checkbox"
        checked={checked}
        onChange={() => onToggle(book.bookId)}
      />
      <LazyCover
        src={book.coverUrl}
        alt=""
        width={40}
        height={60}
        className="moo-public-share__book-cover"
        fallback={<span className="moo-public-share__book-cover" />}
      />
      <span className="moo-public-share__book-info">
        <span className="moo-public-share__book-line">
          <span className="moo-public-share__book-title">{book.title}</span>
          {book.isArchived === BoolFlag.TRUE && (
            <span className="moo-public-share__book-archived">封存</span>
          )}
        </span>
        <span className="moo-public-share__book-author">{book.author}</span>
      </span>
    </label>
  );
});

export interface PublicSharePickerRowsProps {
  books: BookEntry[];
  selected: ReadonlySet<string>;
  /** What the list is searched for; `null` = not searching. */
  searchTerm: string | null;
  /** Disables the buttons, not the check boxes. */
  disabled: boolean;
  onToggle: (bookId: string) => void;
  onClearSearch: () => void;
}

/** The picker's scrolling list, a page at a time, or why it is empty. */
export function PublicSharePickerRows({
  books,
  selected,
  searchTerm,
  disabled,
  onToggle,
  onClearSearch,
}: PublicSharePickerRowsProps) {
  const { visibleItems, hasMore, loadMore } = useLoadMore({
    items: books,
    narrowingActive: false,
  });

  if (books.length === 0 && searchTerm === null) {
    return (
      <PublicShareEmpty
        inList
        icon={<BookOpen size={28} aria-hidden="true" />}
        title="還沒選任何書"
        text="關掉「只看已選」，就會列出所有已開放的書。"
      />
    );
  }
  if (books.length === 0) {
    const term = searchTerm?.trim();
    const kept =
      selected.size > 0 ? `，之前選的 ${selected.size} 本都還在` : "";
    return (
      <PublicShareEmpty
        inList
        icon={<Search size={28} aria-hidden="true" />}
        title={term ? `找不到符合「${term}」的書` : "找不到符合的書"}
        text={`換個書名或作者試試。這裡只會列出已開放的書${kept}。`}
        action={
          <button
            type="button"
            onClick={onClearSearch}
            disabled={disabled}
            className="moo-button moo-button--outline moo-button--sm"
          >
            清除搜尋
          </button>
        }
      />
    );
  }
  return (
    <div
      role="group"
      aria-label="已開放的書"
      tabIndex={0}
      className="moo-public-share__books"
    >
      {visibleItems.map((book) => (
        <PickerRow
          key={book.bookId}
          book={book}
          checked={selected.has(book.bookId)}
          onToggle={onToggle}
        />
      ))}
      {hasMore && (
        <button
          type="button"
          onClick={loadMore}
          disabled={disabled}
          className="moo-button moo-button--outline moo-button--block moo-button--sm moo-public-share__more"
        >
          載入更多（已顯示 {visibleItems.length} / 共 {books.length} 本）
        </button>
      )}
    </div>
  );
}
