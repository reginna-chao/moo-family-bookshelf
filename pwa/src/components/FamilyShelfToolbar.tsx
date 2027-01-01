import { CategoryFilter } from "@/components/CategoryFilter";
import { ViewModeToggle } from "@/components/ViewModeToggle";
import { BookSortDropdown } from "@/components/BookSortDropdown";
import { MemberDropdown } from "@/components/MemberDropdown";
import { ShelfGroupingToggle } from "@/components/ShelfGroupingToggle";
import { ShelfSelectToggle } from "@/components/ShelfSelectToggle";
import type { ShelfGrouping } from "moo-family-bookshelf-shared/familyShelf/series";
import type { BookSortMode } from "moo-family-bookshelf-shared/familyShelf/sortBooks";
import type { MemberBooks } from "@/hooks/useFamilyData";
import {
  type BookWithMember,
  type MemberFilterValue,
} from "@/hooks/useFamilyShelfBooks";
import { useShelfSelectControl } from "@/hooks/ShelfSelectContext";

type ViewMode = "grid" | "row";

export interface FamilyShelfToolbarProps {
  grouping: ShelfGrouping;
  onGroupingChange: (grouping: ShelfGrouping) => void;
  searchTerm: string;
  onSearchChange: (value: string) => void;
  categoryBooks: BookWithMember[];
  categoryFilter: string;
  onCategoryChange: (value: string) => void;
  viewMode: ViewMode;
  onViewModeChange: (mode: ViewMode) => void;
  filterMember: MemberFilterValue;
  onMemberFilterChange: (value: MemberFilterValue) => void;
  members: MemberBooks[];
  userId: string;
  sort: BookSortMode;
  onSortChange: (sort: BookSortMode) => void;
  favoriteCount: number;
  borrowedCount: number;
  hiddenCount: number;
  hiddenRefs: ReadonlySet<string>;
}

/** Family-shelf header + filter controls (PWA). */
export function FamilyShelfToolbar({
  grouping,
  onGroupingChange,
  searchTerm,
  onSearchChange,
  categoryBooks,
  categoryFilter,
  onCategoryChange,
  viewMode,
  onViewModeChange,
  filterMember,
  onMemberFilterChange,
  members,
  userId,
  sort,
  onSortChange,
  favoriteCount,
  borrowedCount,
  hiddenCount,
  hiddenRefs,
}: FamilyShelfToolbarProps) {
  const select = useShelfSelectControl();
  return (
    <>
      <div className="flex items-center justify-between gap-2 mb-3">
        <h2 className="text-xl font-bold text-gray-900">家庭開放書櫃</h2>
        <div className="flex flex-shrink-0 items-center gap-2">
          {select?.canSelect && (
            <ShelfSelectToggle
              selecting={select.selecting}
              onToggle={select.onSelectingToggle}
              buttonRef={select.toggleRef}
            />
          )}
          <ShelfGroupingToggle
            grouping={grouping}
            onChange={onGroupingChange}
            disabled={select?.selecting === true}
          />
        </div>
      </div>

      <div className="flex gap-2 mb-3">
        <input
          type="text"
          value={searchTerm}
          onChange={(e) => onSearchChange(e.target.value)}
          placeholder="搜尋書名或作者"
          aria-label="搜尋書名或作者"
          className="flex-1 rounded-lg border border-gray-300 px-3 py-2.5 text-sm focus:border-blue-500 focus:ring-1 focus:ring-blue-500 outline-none"
        />
        <CategoryFilter
          books={categoryBooks}
          value={categoryFilter}
          onChange={onCategoryChange}
        />
        {/* Series only come as cards, so there is no layout to switch. */}
        {grouping !== "series" && (
          <ViewModeToggle mode={viewMode} onChange={onViewModeChange} />
        )}
      </div>

      <div className="flex gap-2 mb-4">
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
        <BookSortDropdown value={sort} onChange={onSortChange} />
      </div>
    </>
  );
}
