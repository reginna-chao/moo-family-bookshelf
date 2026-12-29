import React from "react";
import { BookOpen, Search } from "lucide-react";
import { BoolFlag, type BookEntry } from "@/api/client";
import { LazyCover } from "@/components/LazyCover";
import { PublicShareEmpty } from "@/components/PublicShareNotices";
import { BUTTON_SM, OUTLINE } from "@/components/publicShareStyles";
import { useLoadMore } from "@/hooks/useLoadMore";

interface PickerRowProps {
  book: BookEntry;
  checked: boolean;
  onToggle: (bookId: string) => void;
}

const COVER = "block h-[60px] w-10 shrink-0 rounded bg-gray-100 object-cover";

/** One book in the picker; the whole row toggles it. */
const PickerRow = React.memo(function PickerRow({
  book,
  checked,
  onToggle,
}: PickerRowProps) {
  return (
    <label
      className={`flex min-w-0 shrink-0 cursor-pointer items-center gap-2.5 rounded-lg p-2 hover:shadow-md has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-blue-600 ${
        checked ? "bg-blue-50" : "bg-gray-50"
      }`}
    >
      <input
        type="checkbox"
        checked={checked}
        onChange={() => onToggle(book.bookId)}
        className="h-4 w-4 shrink-0 accent-blue-600 outline-none"
      />
      <LazyCover
        src={book.coverUrl}
        alt=""
        className={COVER}
        fallback={<span className={COVER} />}
      />
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1">
          <span className="min-w-0 truncate text-[13px] font-medium md:text-sm">
            {book.title}
          </span>
          {book.isArchived === BoolFlag.TRUE && (
            <span className="shrink-0 rounded bg-amber-100 px-[5px] py-px text-xs font-medium leading-normal text-amber-800">
              封存
            </span>
          )}
        </span>
        <span className="block truncate text-xs leading-normal text-gray-500">
          {book.author}
        </span>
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
            className={`${BUTTON_SM} ${OUTLINE}`}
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
      className="-mx-4 flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-4 pb-3 pt-1 md:-mx-5 md:px-5"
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
          className={`${BUTTON_SM} ${OUTLINE} mt-1 w-full`}
        >
          載入更多（已顯示 {visibleItems.length} / 共 {books.length} 本）
        </button>
      )}
    </div>
  );
}
