import type React from "react";
import { BookOpen } from "lucide-react";
import { BoolFlag } from "@/api/client";
import { FavoriteButton } from "@/components/FavoriteButton";
import { LazyCover } from "@/components/LazyCover";
import { OverflowMenu } from "@/components/OverflowMenu";
import type { BookWithMember } from "@/hooks/useFamilyShelfBooks";
import { ownerNames } from "moo-family-bookshelf-shared/familyShelf/mergeCopies";
import { safeBookUrl } from "moo-family-bookshelf-shared/safeUrl/safeBookUrl";
import { safeCoverUrl } from "moo-family-bookshelf-shared/safeUrl/safeCoverUrl";
import {
  BORROW_MARK_LABEL,
  type BorrowMark,
} from "moo-family-bookshelf-shared/borrow/marks";

/** Side-fold ribbon, 3px past the card's outer left edge. No z-index: it must
 *  stay under the sticky notice and the bottom nav. */
const RIBBON_CLASS =
  "absolute top-2 -left-1 px-2 py-px rounded-r text-xs font-semibold leading-4 whitespace-nowrap pointer-events-none shadow-[0_1px_3px_rgba(0,0,0,0.2)]";

/** The fold: a darker 5px triangle. It covers the card's border and overlaps the
 *  cover by 1px, so no gap shows at fractional display scaling. */
const RIBBON_FOLD_CLASS =
  "before:content-[''] before:absolute before:top-full before:left-0 before:border-t-[5px] before:border-l-[5px] before:border-l-transparent";

const RIBBON_COLOR: Record<BorrowMark, string> = {
  borrowing: "bg-amber-400 text-amber-950 before:border-t-amber-700",
  borrowed: "bg-gray-300 text-gray-800 before:border-t-gray-500",
};

export interface FamilyBookCardProps {
  book: BookWithMember;
  showBorrowButton: boolean;
  borrowRequestPending: boolean;
  hideActionLabel: string;
  /** Whether the viewer has favorited any copy on this card. */
  isFavorite: boolean;
  onBorrowClick: () => void;
  onHideToggle: () => void;
  /** Toggle favorite/unfavorite for every copy on this card. */
  onFavoriteToggle: () => void;
  /** Multi-select is on: a press anywhere ticks the book instead of opening or acting on it. */
  selection?: { selected: boolean; onToggle: () => void };
}

function BorrowControl({
  showBorrowButton,
  borrowRequestPending,
  onBorrowClick,
}: Pick<
  FamilyBookCardProps,
  "showBorrowButton" | "borrowRequestPending" | "onBorrowClick"
>) {
  if (!showBorrowButton) return null;
  return (
    <button
      type="button"
      onClick={onBorrowClick}
      disabled={borrowRequestPending}
      className={`inline-flex items-center text-[11px] font-semibold rounded-full px-2.5 py-1 ${
        borrowRequestPending
          ? "text-gray-400 border border-gray-200 cursor-not-allowed"
          : "text-blue-600 border border-blue-600 hover:bg-blue-50 transition-colors"
      }`}
    >
      {borrowRequestPending ? "申請中" : "申請借閱"}
    </button>
  );
}

/** Grid-layout family-shelf book card (PWA). */
export function FamilyBookCard({
  book,
  showBorrowButton,
  borrowRequestPending,
  hideActionLabel,
  isFavorite,
  onBorrowClick,
  onHideToggle,
  onFavoriteToggle,
  selection,
}: FamilyBookCardProps) {
  const selectionClasses = selection
    ? `cursor-pointer ${selection.selected ? "ring-2 ring-blue-600" : ""}`
    : "";
  // The buttons send or toggle on click, and not every environment honours `inert`: catch the
  // press before it reaches them, so it ticks the book once and does nothing else.
  const handleActionsCapture = (e: React.MouseEvent) => {
    if (!selection) return;
    e.stopPropagation();
    selection.onToggle();
  };

  return (
    <div
      onClick={selection?.onToggle}
      className={`relative block rounded-lg bg-white shadow-sm border border-gray-100 hover:shadow-md transition-shadow ${selectionClasses}`}
    >
      <a
        href={selection ? undefined : safeBookUrl(book.readmooUrl) || undefined}
        target="_blank"
        rel="noopener noreferrer"
        className="block rounded-t-[7px]"
      >
        {/* The cover clips itself (7px = the card's radius inside its border):
            the card must not, or the borrow ribbon would be cut off. */}
        <div className="relative overflow-hidden rounded-t-[7px]">
          {/* Another member's cover comes from the server; filter it before it
              becomes an `<img src>` — LazyCover renders the fallback on "". */}
          <LazyCover
            src={safeCoverUrl(book.coverUrl)}
            alt={book.title}
            className="w-full aspect-[3/4] object-cover"
            fallback={
              <div className="w-full aspect-[3/4] bg-gray-100 flex items-center justify-center">
                <BookOpen
                  size={32}
                  className="text-gray-300"
                  aria-hidden="true"
                />
              </div>
            }
          />
          {book.isUpdated === BoolFlag.TRUE && (
            <span
              aria-label="新分享書籍"
              className="absolute bottom-1 left-1 bg-green-100 text-green-600 text-xs font-semibold px-1.5 rounded-full leading-4"
            >
              更新
            </span>
          )}
        </div>
        {/* Outside the cover wrapper, which clips; after it, so it paints on top. */}
        {book.borrowMark && (
          <span
            className={`${RIBBON_CLASS} ${RIBBON_FOLD_CLASS} ${RIBBON_COLOR[book.borrowMark]}`}
          >
            {BORROW_MARK_LABEL[book.borrowMark]}
          </span>
        )}
        <div className="p-2">
          <p className="text-sm font-medium text-gray-900 truncate">
            {book.title}
          </p>
          <p className="text-xs text-gray-500 truncate">{book.author}</p>
          <p className="text-xs text-blue-500 mt-1 break-words">
            {ownerNames(book.owners)}
          </p>
        </div>
      </a>
      {selection && (
        <input
          type="checkbox"
          aria-label={`選取 ${book.title}`}
          checked={selection.selected}
          onChange={selection.onToggle}
          onClick={(e) => e.stopPropagation()}
          className="absolute right-2 top-2 h-6 w-6 cursor-pointer rounded bg-white accent-blue-600"
        />
      )}
      <div
        inert={selection !== undefined}
        onClickCapture={handleActionsCapture}
        className={`flex items-center gap-2 px-2 pb-2 ${selection ? "opacity-40" : ""}`}
      >
        <BorrowControl
          showBorrowButton={showBorrowButton}
          borrowRequestPending={borrowRequestPending}
          onBorrowClick={onBorrowClick}
        />
        <div className="ml-auto flex items-center gap-1">
          <FavoriteButton
            isFavorite={isFavorite}
            onFavoriteToggle={onFavoriteToggle}
          />
          {!selection && (
            <OverflowMenu
              items={[{ label: hideActionLabel, onSelect: onHideToggle }]}
            />
          )}
        </div>
      </div>
    </div>
  );
}
