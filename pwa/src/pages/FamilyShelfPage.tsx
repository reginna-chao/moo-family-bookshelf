import { useState, useMemo, useCallback } from "react";
import { useFamilyShelfListing } from "@/hooks/useFamilyShelfListing";
import { useFamilyData } from "@/hooks/useFamilyData";
import { filterByCategory } from "@/components/CategoryFilter";
import { useFamilyShelfViewMode } from "@/hooks/useFamilyShelfViewMode";
import { BorrowFailedNotice } from "@/components/BorrowFailedNotice";
import { FamilyShelfContent } from "@/components/FamilyShelfContent";
import { FamilyShelfToolbar } from "@/components/FamilyShelfToolbar";
import {
  FamilyShelfLoading,
  FamilyShelfError,
  FamilyShelfEmpty,
  PrefsSyncFailedNotice,
} from "@/components/FamilyShelfStatus";
import { useBookSort } from "@/hooks/useBookSort";
import { buildMemberCanLendMap } from "moo-family-bookshelf-shared/borrow/memberCanLend";
import {
  useFamilyShelfBooks,
  type MemberFilterValue,
} from "@/hooks/useFamilyShelfBooks";
import { useBorrowAction } from "@/hooks/useBorrowAction";

export interface FamilyShelfPageProps {
  userId: string;
  /** Items shown per page in the family shelf list. Injectable for tests; production uses the default. */
  pageSize?: number;
}

export function FamilyShelfPage({ userId, pageSize }: FamilyShelfPageProps) {
  const {
    bookshelfMembers: members,
    bookshelfState: state,
    bookshelfError: errorMessage,
    refreshBookshelf: loadBookshelf,
    updatedBookIds,
    members: familyMembers,
    borrowRequests,
    refreshBorrowRequests,
    borrowMarks,
    apiClient,
    familyId,
    hiddenRefs,
    isHidden,
    toggleHidden,
    favoriteRefs,
    isFavorite,
    toggleFavorite,
    prefsSyncFailed,
  } = useFamilyData();
  const [filterMember, setFilterMember] =
    useState<MemberFilterValue>("all-except-self");
  const [categoryFilter, setCategoryFilter] = useState("");
  const { viewMode, setViewMode } = useFamilyShelfViewMode(userId);
  const { sort, setSort } = useBookSort(userId, "family");

  const memberCanLendMap = useMemo(
    () => buildMemberCanLendMap(familyMembers ?? []),
    [familyMembers],
  );

  const viewerCanLend = memberCanLendMap.get(userId) ?? true;

  const {
    borrow,
    failureText: borrowFailureText,
    failureKey: borrowFailureKey,
    pendingBookIds,
  } = useBorrowAction({
    apiClient,
    familyId,
    userId,
    borrowRequests,
    refreshBorrowRequests,
  });

  const {
    memberFilteredBooks,
    totalBooks,
    favoriteCount,
    borrowedCount,
    hiddenCount,
  } = useFamilyShelfBooks({
    members,
    filterMember,
    userId,
    updatedBookIds,
    hiddenRefs,
    isHidden,
    favoriteRefs,
    isFavorite,
    borrowMarks,
  });

  const categoryFilteredBooks = useMemo(
    () => filterByCategory(memberFilteredBooks, categoryFilter),
    [memberFilteredBooks, categoryFilter],
  );

  const listing = useFamilyShelfListing({
    books: categoryFilteredBooks,
    narrowed: categoryFilter !== "",
    sort,
    pageSize,
  });
  const { reset: resetListing } = listing;

  const handleMemberFilterChange = useCallback(
    (value: MemberFilterValue) => {
      setFilterMember(value);
      setCategoryFilter("");
      resetListing();
    },
    [resetListing],
  );

  if (state === "loading") {
    return <FamilyShelfLoading />;
  }

  if (state === "error") {
    return (
      <FamilyShelfError
        message={errorMessage}
        onRetry={() => void loadBookshelf()}
      />
    );
  }

  if (totalBooks === 0) {
    return <FamilyShelfEmpty />;
  }

  const toolbar = (
    <FamilyShelfToolbar
      grouping={listing.grouping}
      onGroupingChange={listing.setGrouping}
      searchTerm={listing.searchTerm}
      onSearchChange={listing.setSearchTerm}
      categoryBooks={memberFilteredBooks}
      categoryFilter={categoryFilter}
      onCategoryChange={setCategoryFilter}
      viewMode={viewMode}
      onViewModeChange={setViewMode}
      filterMember={filterMember}
      onMemberFilterChange={handleMemberFilterChange}
      members={members}
      userId={userId}
      sort={sort}
      onSortChange={setSort}
      favoriteCount={favoriteCount}
      borrowedCount={borrowedCount}
      hiddenCount={hiddenCount}
      hiddenRefs={hiddenRefs}
    />
  );
  const notices = (
    <>
      {prefsSyncFailed && <PrefsSyncFailedNotice />}
      <BorrowFailedNotice text={borrowFailureText} attempt={borrowFailureKey} />
    </>
  );

  return (
    <div className="p-4">
      <FamilyShelfContent
        listing={listing}
        members={members}
        viewMode={viewMode}
        onViewModeChange={setViewMode}
        toolbar={toolbar}
        notices={notices}
        bookListProps={{
          userId,
          viewerCanLend,
          memberCanLendMap,
          pendingBookIds,
          canBorrow: !!apiClient && !!familyId,
          onBorrow: (bookId, owner) => void borrow(bookId, owner),
          onToggleHidden: toggleHidden,
          isHidden,
          isFavorite,
          onToggleFavorite: toggleFavorite,
        }}
      />
    </div>
  );
}
