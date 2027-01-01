import {
  borrowTarget,
  copiesToToggle,
  type BookOwner,
} from "moo-family-bookshelf-shared/familyShelf/mergeCopies";
import { FamilyBookRow } from "@/components/FamilyBookRow";
import { FamilyBookCard } from "@/components/FamilyBookCard";
import type { BookWithMember } from "@/hooks/useFamilyShelfBooks";

type ViewMode = "grid" | "row";

export interface FamilyBookListProps {
  books: BookWithMember[];
  viewMode: ViewMode;
  userId: string;
  viewerCanLend: boolean;
  isFiltering: boolean;
  hasMore: boolean;
  totalFilteredCount: number;
  memberCanLendMap: Map<string, boolean>;
  pendingBookIds: Set<string>;
  canBorrow: boolean;
  onBorrow: (bookId: string, owner: BookOwner) => void;
  onToggleHidden: (ownerId: string, bookId: string) => void;
  /** Whether one owner's copy is currently hidden by the viewer. */
  isHidden: (ownerId: string, bookId: string) => boolean;
  /** Whether one owner's copy is favorited by the viewer. */
  isFavorite: (ownerId: string, bookId: string) => boolean;
  /** Toggle the favorite state of one owner's copy. */
  onToggleFavorite: (ownerId: string, bookId: string) => void;
  onLoadMore: () => void;
  /** Multi-select is on: every card shows a checkbox. */
  selection?: {
    isSelected: (bookId: string) => boolean;
    onToggle: (bookId: string) => void;
  };
}

/** Family-shelf book list (PWA): grid/row layout, empty message, load-more. */
export function FamilyBookList({
  books,
  viewMode,
  userId,
  viewerCanLend,
  isFiltering,
  hasMore,
  totalFilteredCount,
  memberCanLendMap,
  pendingBookIds,
  canBorrow,
  onBorrow,
  onToggleHidden,
  isHidden,
  isFavorite,
  onToggleFavorite,
  onLoadMore,
  selection,
}: FamilyBookListProps) {
  if (books.length === 0) {
    return (
      <p className="text-gray-400 text-sm text-center mt-4">
        {isFiltering ? "找不到符合的書籍" : "目前篩選條件下沒有書籍"}
      </p>
    );
  }

  const renderBook = (book: BookWithMember) => {
    const { bookId, owners } = book;
    const isOwnerHidden = (ownerId: string) => isHidden(ownerId, bookId);
    const isOwnerFavorite = (ownerId: string) => isFavorite(ownerId, bookId);
    // A partly hidden book is still on screen, so its action stays "hide".
    const hidden = owners.every((owner) => isOwnerHidden(owner.ownerId));
    const favorited = owners.some((owner) => isOwnerFavorite(owner.ownerId));
    const lender = canBorrow
      ? borrowTarget(owners, userId, viewerCanLend, memberCanLendMap)
      : undefined;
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
      return <FamilyBookRow key={bookId} {...shared} />;
    }
    return <FamilyBookCard key={bookId} {...shared} />;
  };

  return (
    <>
      <div className={viewMode === "grid" ? "grid grid-cols-2 gap-3" : ""}>
        {books.map(renderBook)}
      </div>

      {hasMore && (
        <button
          onClick={onLoadMore}
          className="w-full py-2.5 mt-3 text-sm font-medium text-blue-600 border border-blue-600 rounded-lg"
        >
          載入更多（已顯示 {books.length} / 共 {totalFilteredCount} 本）
        </button>
      )}
    </>
  );
}
