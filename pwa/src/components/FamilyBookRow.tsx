import React from "react";
import { BookOpen } from "lucide-react";
import { BoolFlag } from "@/api/client";
import { FavoriteButton } from "@/components/FavoriteButton";
import { LazyCover } from "@/components/LazyCover";
import { OverflowMenu, type OverflowMenuItem } from "@/components/OverflowMenu";
import type { BookWithMember } from "@/hooks/useFamilyShelfBooks";
import { ownerNames } from "moo-family-bookshelf-shared/familyShelf/mergeCopies";
import { safeBookUrl } from "moo-family-bookshelf-shared/safeUrl/safeBookUrl";
import { safeCoverUrl } from "moo-family-bookshelf-shared/safeUrl/safeCoverUrl";
import {
  BORROW_MARK_LABEL,
  type BorrowMark,
} from "moo-family-bookshelf-shared/borrow/marks";

const BORROW_PILL_COLOR: Record<BorrowMark, string> = {
  borrowing: "bg-amber-100 text-amber-800",
  borrowed: "bg-gray-200 text-gray-700",
};

const ROW_CLASS =
  "flex items-center gap-3 py-3 border-b border-gray-100 no-underline text-inherit";

export interface FamilyBookRowProps {
  book: BookWithMember;
  showBorrowButton?: boolean;
  borrowRequestPending?: boolean;
  onBorrowClick?: () => void;
  /** Toggle hide/unhide for every copy on this card. */
  onHideToggle?: () => void;
  /** Label for the hide/unhide menu item, e.g. "隱藏書籍" / "取消隱藏". */
  hideActionLabel?: string;
  /** Whether the viewer has favorited any copy on this card. */
  isFavorite?: boolean;
  /** Toggle favorite/unfavorite for every copy on this card. */
  onFavoriteToggle?: () => void;
  /** Multi-select is on: a press anywhere ticks the book instead of opening or acting on it. */
  selection?: { selected: boolean; onToggle: () => void };
}

export function FamilyBookRow({
  book,
  showBorrowButton = false,
  borrowRequestPending = false,
  onBorrowClick,
  onHideToggle,
  hideActionLabel,
  isFavorite = false,
  onFavoriteToggle,
  selection,
}: FamilyBookRowProps) {
  const handleBorrow = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!borrowRequestPending && onBorrowClick) onBorrowClick();
  };

  const menuItems: OverflowMenuItem[] = [];
  if (onHideToggle && hideActionLabel) {
    menuItems.push({ label: hideActionLabel, onSelect: onHideToggle });
  }

  const details = (
    <>
      <div className="relative flex-shrink-0">
        {/* Another member's cover comes from the server; filter it before it
            becomes an `<img src>` — LazyCover renders the fallback on "". */}
        <LazyCover
          src={safeCoverUrl(book.coverUrl)}
          alt={book.title}
          className="w-10 h-[54px] rounded object-cover"
          fallback={
            <div className="w-10 h-[54px] rounded bg-gray-100 flex items-center justify-center">
              <BookOpen
                size={18}
                className="text-gray-300"
                aria-hidden="true"
              />
            </div>
          }
        />
        {book.isUpdated === BoolFlag.TRUE && (
          <span
            aria-label="新分享書籍"
            className="absolute -bottom-1 -left-1 bg-green-100 text-green-600 text-[10px] font-semibold px-1 rounded leading-3"
          >
            更新
          </span>
        )}
      </div>
      {/* On a phone the names go under the author: beside it they would leave the title no room. */}
      <div className="flex-1 min-w-0 flex flex-col items-start md:flex-row md:items-center md:gap-3">
        <div className="w-full min-w-0 md:w-auto md:flex-1">
          <p className="text-[13px] md:text-sm font-medium text-gray-900 truncate">
            {book.title}
          </p>
          <p className="text-xs text-gray-500 truncate">{book.author}</p>
          {book.borrowMark && (
            <p
              className={`w-fit mt-0.5 text-xs font-semibold px-1.5 rounded-full leading-4 ${BORROW_PILL_COLOR[book.borrowMark]}`}
            >
              {BORROW_MARK_LABEL[book.borrowMark]}
            </p>
          )}
        </div>
        <span className="text-xs text-blue-500 bg-blue-50 px-1.5 py-0.5 mt-0.5 max-w-full md:mt-0 md:max-w-[40%] break-words rounded-xl">
          {ownerNames(book.owners)}
        </span>
      </div>
    </>
  );
  const actions = (
    <>
      {showBorrowButton && (
        <button
          type="button"
          onClick={handleBorrow}
          disabled={borrowRequestPending}
          className={`inline-flex items-center text-[11px] font-semibold rounded-full px-2.5 py-1 flex-shrink-0 ${
            borrowRequestPending
              ? "text-gray-400 border border-gray-200 cursor-not-allowed"
              : "text-blue-600 border border-blue-600 hover:bg-blue-50"
          }`}
        >
          {borrowRequestPending ? "申請中" : "申請借閱"}
        </button>
      )}
      {onFavoriteToggle && (
        <span className="flex-shrink-0 inline-flex">
          <FavoriteButton
            isFavorite={isFavorite}
            onFavoriteToggle={onFavoriteToggle}
          />
        </span>
      )}
    </>
  );

  if (selection) {
    // The buttons send or toggle on click, and not every environment honours `inert`: catch the
    // press before it reaches them, so it ticks the book once and does nothing else.
    const handleActionsCapture = (e: React.MouseEvent) => {
      e.stopPropagation();
      selection.onToggle();
    };
    return (
      <div
        onClick={selection.onToggle}
        className={`${ROW_CLASS} cursor-pointer px-2 ${selection.selected ? "rounded-lg ring-2 ring-inset ring-blue-600" : ""}`}
      >
        <input
          type="checkbox"
          aria-label={`選取 ${book.title}`}
          checked={selection.selected}
          onChange={selection.onToggle}
          onClick={(e) => e.stopPropagation()}
          className="h-6 w-6 flex-shrink-0 cursor-pointer rounded bg-white accent-blue-600"
        />
        {details}
        <div
          inert
          onClickCapture={handleActionsCapture}
          className="flex flex-shrink-0 items-center gap-3 opacity-40"
        >
          {actions}
        </div>
      </div>
    );
  }

  return (
    <a
      href={safeBookUrl(book.readmooUrl) || undefined}
      target="_blank"
      rel="noopener noreferrer"
      className={ROW_CLASS}
    >
      {details}
      {actions}
      {menuItems.length > 0 && (
        <span className="flex-shrink-0">
          <OverflowMenu items={menuItems} />
        </span>
      )}
    </a>
  );
}
