import { MemberDropdown, MemberFilterValue } from "./MemberDropdown";
import { SearchBar } from "./SearchBar";
import { CategoryFilter } from "./CategoryDropdown";
import { ViewModeToggle } from "./ViewModeToggle";
import { BookSortDropdown } from "./BookSortDropdown";
import type { BookSortMode } from "moo-family-bookshelf-shared/familyShelf/sortBooks";
import type { MemberBooks } from "./FamilyDataContext";
import type { FamilyShelfBook } from "./useFamilyShelfBooks";

type ViewMode = "grid" | "row";

export interface FamilyShelfToolbarProps {
  members: MemberBooks[];
  userId: string;
  filterMember: MemberFilterValue;
  onMemberFilterChange: (value: MemberFilterValue) => void;
  favoriteCount: number;
  borrowedCount: number;
  hiddenCount: number;
  hiddenRefs: ReadonlySet<string>;
  sort: BookSortMode;
  onSortChange: (sort: BookSortMode) => void;
  searchTerm: string;
  onSearchChange: (value: string) => void;
  searchTotalCount: number;
  searchFilteredCount: number;
  isFiltering: boolean;
  categoryBooks: FamilyShelfBook[];
  categoryFilter: string;
  onCategoryChange: (value: string) => void;
  categoryOpen: boolean;
  onCategoryToggle: () => void;
  viewMode: ViewMode;
  onViewModeChange: (mode: ViewMode) => void;
}

/** Family-shelf header + filter controls (Extension). */
export function FamilyShelfToolbar({
  members,
  userId,
  filterMember,
  onMemberFilterChange,
  favoriteCount,
  borrowedCount,
  hiddenCount,
  hiddenRefs,
  sort,
  onSortChange,
  searchTerm,
  onSearchChange,
  searchTotalCount,
  searchFilteredCount,
  isFiltering,
  categoryBooks,
  categoryFilter,
  onCategoryChange,
  categoryOpen,
  onCategoryToggle,
  viewMode,
  onViewModeChange,
}: FamilyShelfToolbarProps) {
  return (
    <>
      <h3 className="moo-toolbar__heading">家庭開放書櫃</h3>

      <div className="moo-toolbar__row">
        <div className="moo-toolbar__grow">
          <MemberDropdown
            members={members}
            userId={userId}
            value={filterMember}
            onChange={onMemberFilterChange}
            favoriteCount={favoriteCount}
            borrowedCount={borrowedCount}
            hiddenCount={hiddenCount}
            hiddenRefs={hiddenRefs}
          />
        </div>
        <BookSortDropdown value={sort} onChange={onSortChange} />
      </div>
      <div className="moo-toolbar__row">
        <div className="moo-toolbar__grow">
          <SearchBar
            value={searchTerm}
            onChange={onSearchChange}
            totalCount={searchTotalCount}
            filteredCount={searchFilteredCount}
            isFiltering={isFiltering}
          />
        </div>
        <CategoryFilter
          books={categoryBooks}
          value={categoryFilter}
          onChange={onCategoryChange}
          open={categoryOpen}
          onToggle={onCategoryToggle}
        />
        <ViewModeToggle mode={viewMode} onChange={onViewModeChange} />
      </div>
    </>
  );
}
