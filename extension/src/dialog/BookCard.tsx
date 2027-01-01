import React from "react";
import { BookEntry, BoolFlag } from "../api/client";
import { BorrowControl } from "./BookCardBorrowControl";
import { FavoriteButton } from "./FavoriteButton";
import { LazyCover } from "./LazyCover";
import { OverflowMenu, type OverflowMenuItem } from "./OverflowMenu";
import {
  ownerNames,
  type BookOwner,
} from "moo-family-bookshelf-shared/familyShelf/mergeCopies";
import { safeBookUrl } from "moo-family-bookshelf-shared/safeUrl/safeBookUrl";
import { safeCoverUrl } from "moo-family-bookshelf-shared/safeUrl/safeCoverUrl";
import {
  BORROW_MARK_LABEL,
  type BorrowMark,
} from "moo-family-bookshelf-shared/borrow/marks";

const BORROW_RIBBON_CLASS: Record<BorrowMark, string> = {
  borrowing:
    "moo-book-card__borrow-ribbon moo-book-card__borrow-ribbon--borrowing",
  borrowed:
    "moo-book-card__borrow-ribbon moo-book-card__borrow-ribbon--borrowed",
};

/** A family-shelf book as the card and the row draw it: one entry per book, whoever owns it. */
export interface BookWithMember extends BookEntry {
  /** Every listed member who shares the book, at least one. */
  owners: BookOwner[];
  isUpdated: BoolFlag;
  /** The viewer's borrow mark on this book; absent = never borrowed. */
  borrowMark?: BorrowMark;
  /** Extra text a search finds the book by: its series name, the other copy's title. */
  searchAlias?: string;
}

export interface BookCardProps {
  book: BookWithMember;
  /** Show the "申請借閱" action button (FamilyShelf context only). */
  showBorrowButton?: boolean;
  /** Triggered when user clicks the borrow button. */
  onBorrowClick?: () => void;
  /** Disables the borrow button (e.g. an existing PENDING request). */
  borrowRequestPending?: boolean;
  /** Toggle hide/unhide for every copy on this card. */
  onHideToggle?: () => void;
  /** Label for the hide/unhide menu item, e.g. "隱藏書籍" / "取消隱藏". */
  hideActionLabel?: string;
  /** Whether the viewer has favorited any copy on this card. */
  isFavorite?: boolean;
  /** Toggle favorite/unfavorite for every copy on this card. */
  onFavoriteToggle?: () => void;
  /** Multi-select mode: a click anywhere ticks the book, and its own controls are out of reach. */
  selection?: { selected: boolean; onToggle: () => void };
}

export function FilterButton({
  label,
  active,
  onClick,
}: {
  label: string;
  active: boolean;
  onClick: () => void;
}) {
  const className = active
    ? "moo-button moo-button--ghost-icon moo-button--pill moo-filter-btn moo-filter-btn--active"
    : "moo-button moo-button--ghost-icon moo-button--pill moo-filter-btn";
  return (
    <button onClick={onClick} className={className}>
      {label}
    </button>
  );
}

export function BookCard({
  book,
  showBorrowButton = false,
  onBorrowClick,
  borrowRequestPending = false,
  onHideToggle,
  hideActionLabel,
  isFavorite = false,
  onFavoriteToggle,
  selection,
}: BookCardProps) {
  const menuItems: OverflowMenuItem[] = [];
  if (onHideToggle && hideActionLabel) {
    menuItems.push({ label: hideActionLabel, onSelect: onHideToggle });
  }
  const showMenu = menuItems.length > 0 && !selection;
  const showFavorite = Boolean(onFavoriteToggle);

  const href = safeBookUrl(book.readmooUrl) || undefined;
  const className = [
    "moo-book-card",
    selection ? "moo-shelf-select-card" : "",
    selection?.selected ? "moo-shelf-select-card--selected" : "",
  ]
    .filter(Boolean)
    .join(" ");
  // Capture phase: the buttons inside act and stop the click before the card would see it.
  const handleActionsClick = (e: React.MouseEvent) => {
    if (!selection) return;
    e.stopPropagation();
    selection.onToggle();
  };

  return (
    <div className={className} onClick={selection?.onToggle}>
      <a
        href={selection ? undefined : href}
        target="_blank"
        rel="noopener noreferrer"
        className="moo-book-card__link"
      >
        <div className="moo-book-card__cover-wrap">
          {/* width/height are only an intrinsic-ratio hint (CLS placeholder); actual
              responsive sizing lives in the .moo-book-card__cover class. */}
          <LazyCover
            src={safeCoverUrl(book.coverUrl)}
            alt={book.title}
            width={120}
            height={180}
            className="moo-book-card__cover"
            fallback={<div className="moo-book-card__cover-fallback" />}
          />
          {book.isUpdated === BoolFlag.TRUE && (
            <span
              aria-label="新分享書籍"
              className="moo-book-card__updated-badge"
            >
              更新
            </span>
          )}
        </div>
        {/* Outside the cover wrap, which clips; after it, so it paints on top. */}
        {book.borrowMark && (
          <span className={BORROW_RIBBON_CLASS[book.borrowMark]}>
            {BORROW_MARK_LABEL[book.borrowMark]}
          </span>
        )}
        <div className="moo-book-card__info">
          <span className="moo-book-card__title">{book.title}</span>
          {book.author && (
            <span className="moo-book-card__author">{book.author}</span>
          )}
          <span className="moo-book-card__member">
            {ownerNames(book.owners)}
          </span>
        </div>
      </a>
      {selection && (
        <span className="moo-shelf-select-box moo-shelf-select-box--card">
          <input
            type="checkbox"
            aria-label={`選取 ${book.title}`}
            checked={selection.selected}
            onChange={selection.onToggle}
            onClick={(e) => e.stopPropagation()}
            className="moo-shelf-select-checkbox"
          />
        </span>
      )}
      <div
        className={
          selection
            ? "moo-book-card__actions moo-shelf-select-inert"
            : "moo-book-card__actions"
        }
        inert={selection !== undefined}
        onClickCapture={handleActionsClick}
      >
        <BorrowControl
          showBorrowButton={showBorrowButton}
          borrowRequestPending={borrowRequestPending}
          onBorrowClick={onBorrowClick}
        />
        <div className="moo-book-card__actions-end">
          {showFavorite && onFavoriteToggle && (
            <FavoriteButton
              isFavorite={isFavorite}
              onFavoriteToggle={onFavoriteToggle}
            />
          )}
          {showMenu && <OverflowMenu items={menuItems} tone="plain" />}
        </div>
      </div>
    </div>
  );
}
