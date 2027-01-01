import { MemberDropdown, MemberFilterValue } from "./MemberDropdown";
import { SearchBar } from "./SearchBar";
import { CategoryFilter } from "./CategoryDropdown";
import { ViewModeToggle } from "./ViewModeToggle";
import { BookSortDropdown } from "./BookSortDropdown";
import { ShelfGroupingToggle } from "./ShelfGroupingToggle";
import { useShelfSelectControl } from "./ShelfSelectContext";
import { ShelfSelectToggle } from "./ShelfSelectToggle";
import type { ShelfGrouping } from "moo-family-bookshelf-shared/familyShelf/series";
import type { BookSortMode } from "moo-family-bookshelf-shared/familyShelf/sortBooks";
import type { MemberBooks } from "./FamilyDataContext";
import type { FamilyShelfBook } from "./useFamilyShelfBooks";

type ViewMode = "grid" | "row";

export interface FamilyShelfToolbarProps {
  grouping: ShelfGrouping;
  onGroupingChange: (grouping: ShelfGrouping) => void;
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
  grouping,
  onGroupingChange,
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
  const bySeries = grouping === "series";
  const select = useShelfSelectControl();
  return (
    <>
      <div className="moo-toolbar__heading-row">
        <h3 className="moo-toolbar__heading">家庭開放書櫃</h3>
        <div className="moo-shelf-select-group">
          {select?.canSelect && (
            <ShelfSelectToggle
              selecting={select.selecting}
              onSelectingToggle={select.onSelectingToggle}
              toggleRef={select.toggleRef}
            />
          )}
          <ShelfGroupingToggle
            grouping={grouping}
            onChange={onGroupingChange}
            disabled={select?.selecting === true}
          />
        </div>
      </div>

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
            unit={bySeries ? "個系列" : undefined}
          />
        </div>
        <CategoryFilter
          books={categoryBooks}
          value={categoryFilter}
          onChange={onCategoryChange}
          open={categoryOpen}
          onToggle={onCategoryToggle}
        />
        {/* Series only come as cards, so there is no layout to switch. */}
        {!bySeries && (
          <ViewModeToggle mode={viewMode} onChange={onViewModeChange} />
        )}
      </div>
    </>
  );
}
