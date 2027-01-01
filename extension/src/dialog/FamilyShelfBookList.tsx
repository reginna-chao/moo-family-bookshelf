import {
  borrowTarget,
  copiesToToggle,
  type BookOwner,
} from "moo-family-bookshelf-shared/familyShelf/mergeCopies";
import { BookCard } from "./BookCard";
import { FamilyBookRow } from "./FamilyBookRow";
import type { FamilyShelfBook } from "./useFamilyShelfBooks";
import { useIsMobile } from "../hooks/useIsMobile";

type ViewMode = "grid" | "row";

export interface FamilyShelfBookListProps {
  books: FamilyShelfBook[];
  /** Whether a search query is active; picks the empty-list message. */
  isFiltering: boolean;
  viewMode: ViewMode;
  userId: string;
  viewerCanLend: boolean;
  memberCanLendMap: Map<string, boolean>;
  pendingBookIds: Set<string>;
  onBorrow: (bookId: string, owner: BookOwner) => void;
  onToggleHidden: (ownerId: string, bookId: string) => void;
  /** Whether one owner's copy is currently hidden by the viewer. */
  isHidden: (ownerId: string, bookId: string) => boolean;
  /** Whether one owner's copy is favorited by the viewer. */
  isFavorite: (ownerId: string, bookId: string) => boolean;
  /** Toggle the favorite state of one owner's copy. */
  onToggleFavorite: (ownerId: string, bookId: string) => void;
  /** Set only in multi-select mode. */
  selection?: {
    isSelected: (bookId: string) => boolean;
    onToggle: (bookId: string) => void;
  };
}

/** Renders the family-shelf books in grid (BookCard) or row layout, or an empty message. */
export function FamilyShelfBookList({
  books,
  isFiltering,
  viewMode,
  userId,
  viewerCanLend,
  memberCanLendMap,
  pendingBookIds,
  onBorrow,
  onToggleHidden,
  isHidden,
  isFavorite,
  onToggleFavorite,
  selection,
}: FamilyShelfBookListProps) {
  const isMobile = useIsMobile();

  if (books.length === 0) {
    return (
      <p className="moo-shelf-status__no-books">
        {isFiltering ? "找不到符合的書籍" : "目前篩選條件下沒有書籍"}
      </p>
    );
  }

  const renderBook = (book: FamilyShelfBook) => {
    const { bookId, owners } = book;
    const isOwnerHidden = (ownerId: string) => isHidden(ownerId, bookId);
    const isOwnerFavorite = (ownerId: string) => isFavorite(ownerId, bookId);
    // A partly hidden book is still on screen, so its action stays "hide".
    const hidden = owners.every((owner) => isOwnerHidden(owner.ownerId));
    const favorited = owners.some((owner) => isOwnerFavorite(owner.ownerId));
    const lender = borrowTarget(
      owners,
      userId,
      viewerCanLend,
      memberCanLendMap,
    );
    const shared = {
      book,
      showBorrowButton: lender !== undefined,
      borrowRequestPending: pendingBookIds.has(bookId),
      onBorrowClick: () => {
        if (lender) onBorrow(bookId, lender);
      },
      onHideToggle: () =>
        copiesToToggle(owners, isOwnerHidden, !hidden).forEach((ownerId) =>
          onToggleHidden(ownerId, bookId),
        ),
      hideActionLabel: hidden ? "取消隱藏" : "隱藏書籍",
      isFavorite: favorited,
      onFavoriteToggle: () =>
        copiesToToggle(owners, isOwnerFavorite, !favorited).forEach((ownerId) =>
          onToggleFavorite(ownerId, bookId),
        ),
      selection: selection && {
        selected: selection.isSelected(bookId),
        onToggle: () => selection.onToggle(bookId),
      },
    };
    if (viewMode === "row") {
      return <FamilyBookRow key={bookId} {...shared} isMobile={isMobile} />;
    }
    return <BookCard key={bookId} {...shared} />;
  };

  return (
    <div className={viewMode === "grid" ? "moo-book-grid" : undefined}>
      {books.map(renderBook)}
    </div>
  );
}
