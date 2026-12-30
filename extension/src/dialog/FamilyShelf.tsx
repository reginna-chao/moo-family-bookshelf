import { useState, useCallback, useMemo } from "react";
import { type MemberFilterValue } from "./MemberDropdown";
import { useFamilyShelfListing } from "./useFamilyShelfListing";
import { useFamilyData } from "./FamilyDataContext";
import { filterByCategory } from "./CategoryDropdown";
import { LoadingState } from "./LoadingState";
import { useFamilyShelfViewMode } from "./useFamilyShelfViewMode";
import { useBookSort } from "./useBookSort";
import { buildMemberCanLendMap } from "moo-family-bookshelf-shared/borrow/memberCanLend";
import { useFamilyShelfBooks } from "./useFamilyShelfBooks";
import { useBorrowAction } from "./useBorrowAction";
import { BorrowFailedNotice } from "./BorrowFailedNotice";
import { FamilyShelfContent } from "./FamilyShelfContent";
import {
  FamilyShelfError,
  FamilyShelfEmpty,
  PrefsSyncFailedNotice,
} from "./FamilyShelfStatus";
import { FamilyShelfToolbar } from "./FamilyShelfToolbar";

export interface FamilyShelfProps {
  userId: string;
  /** Items shown per page in the family shelf list. Injectable for tests; production uses the default. */
  pageSize?: number;
}

export function FamilyShelf({ userId, pageSize }: FamilyShelfProps) {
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
  const [categoryOpen, setCategoryOpen] = useState(false);
  const { viewMode, setViewMode } = useFamilyShelfViewMode();
  const { sort, setSort } = useBookSort("family");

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
      setCategoryOpen(false);
      resetListing();
    },
    [resetListing],
  );

  const memberCanLendMap = useMemo(
    () => buildMemberCanLendMap(familyMembers),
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

  if (state === "loading") {
    return <LoadingState message="載入家庭書櫃中..." />;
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

  const bySeries = listing.grouping === "series";
  const toolbar = (
    <FamilyShelfToolbar
      grouping={listing.grouping}
      onGroupingChange={listing.setGrouping}
      members={members}
      userId={userId}
      filterMember={filterMember}
      onMemberFilterChange={handleMemberFilterChange}
      favoriteCount={favoriteCount}
      borrowedCount={borrowedCount}
      hiddenCount={hiddenCount}
      hiddenRefs={hiddenRefs}
      sort={sort}
      onSortChange={setSort}
      searchTerm={listing.searchTerm}
      onSearchChange={listing.setSearchTerm}
      searchTotalCount={
        bySeries ? listing.totalSeriesCount : categoryFilteredBooks.length
      }
      searchFilteredCount={
        bySeries ? listing.seriesCount : listing.visibleBooks.length
      }
      isFiltering={listing.isFiltering}
      categoryBooks={memberFilteredBooks}
      categoryFilter={categoryFilter}
      onCategoryChange={setCategoryFilter}
      categoryOpen={categoryOpen}
      onCategoryToggle={() => setCategoryOpen((prev) => !prev)}
      viewMode={viewMode}
      onViewModeChange={setViewMode}
    />
  );
  const notices = (
    <>
      {prefsSyncFailed && <PrefsSyncFailedNotice />}
      <BorrowFailedNotice text={borrowFailureText} attempt={borrowFailureKey} />
    </>
  );

  return (
    <div>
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
