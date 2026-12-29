import { useCallback, useMemo, useRef, useState } from "react";
import { BookOpen } from "lucide-react";
import { MAX_BOOK_ID_LENGTH } from "moo-family-bookshelf-shared/api/bookId";
import {
  MAX_SHELF_BOOK_IDS,
  picksToSave,
} from "moo-family-bookshelf-shared/publicShelf/shelfList";
import { BoolFlag, type BookEntry } from "../api/client";
import { PublicShareHeader } from "./PublicShareHeader";
import { PublicShareEmpty, PublicShareErrorNotice } from "./PublicShareNotices";
import { PublicSharePickerRows } from "./PublicSharePickerRows";
import {
  PublicSharePickerSearch,
  PublicSharePickerTools,
} from "./PublicSharePickerTools";
import { useSearch } from "./useSearch";

export interface PublicShareBookPickerProps {
  /** The whole personal shelf; only shared books are offered. */
  books: BookEntry[];
  /** Picks to start from; those not shared now are kept when saving. */
  initialIds: readonly string[];
  saving: boolean;
  errorMsg: string;
  onConfirm: (bookIds: string[]) => void;
  onCancel: () => void;
  onClose: () => void;
  onGoToShelf: () => void;
}

/** An older record may hold an id too long for a shelf; offering it would fail the whole save. */
function isOffered(book: BookEntry): boolean {
  return (
    book.isShared === BoolFlag.TRUE && book.bookId.length <= MAX_BOOK_ID_LENGTH
  );
}

/** Picks books for one shelf. Holds the selection only; the parent saves it. */
export function PublicShareBookPicker(props: PublicShareBookPickerProps) {
  const { books, initialIds, saving, errorMsg } = props;
  const offered = useMemo(() => books.filter(isOffered), [books]);
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => {
    const offeredIds = new Set(offered.map((b) => b.bookId));
    return new Set(initialIds.filter((id) => offeredIds.has(id)));
  });
  /** What 只看已選 lists: the picks when it was turned on, so an unchecked book stays in reach. */
  const [pickedView, setPickedView] = useState<ReadonlySet<string> | null>(
    null,
  );
  const search = useSearch(offered);
  const shown = search.filteredItems.filter(
    (b) => pickedView === null || pickedView.has(b.bookId),
  );
  const searchRef = useRef<HTMLInputElement>(null);

  const toSave = picksToSave(selected, initialIds, books);
  const overBy = toSave.length - MAX_SHELF_BOOK_IDS;
  const hiddenKept = toSave.length - selected.size;
  const allShownSelected =
    shown.length > 0 && shown.every((b) => selected.has(b.bookId));

  const toggle = useCallback((bookId: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (!next.delete(bookId)) next.add(bookId);
      return next;
    });
  }, []);

  const toggleAllShown = () => {
    const next = new Set(selected);
    for (const { bookId } of shown) {
      if (allShownSelected) next.delete(bookId);
      else next.add(bookId);
    }
    setSelected(next);
  };

  const changeSearch = (term: string) => {
    search.setSearchTerm(term);
    if (pickedView !== null) setPickedView(selected);
  };

  const clearSearch = () => {
    search.resetSearch();
    if (pickedView !== null) setPickedView(selected);
    // The pressed button goes away with the empty result, and focus with it.
    searchRef.current?.focus();
  };

  const header = (
    <>
      <PublicShareHeader
        title="挑選書籍"
        onBack={props.onCancel}
        backLabel="返回上一頁"
        saving={saving}
        onClose={props.onClose}
      />
      {errorMsg && <PublicShareErrorNotice message={errorMsg} />}
    </>
  );

  if (offered.length === 0) {
    return (
      <>
        {header}
        <PublicShareEmpty
          icon={<BookOpen size={32} aria-hidden="true" />}
          title="你還沒有開放任何書"
          text="自選書單只能放已開放的書。請先到「個人書櫃」把想分享的書設為「開放」並儲存，再回來挑書。"
          action={
            <button
              type="button"
              onClick={props.onGoToShelf}
              disabled={saving}
              className="moo-button moo-button--sm"
            >
              前往個人書櫃
            </button>
          }
        />
      </>
    );
  }

  return (
    <div className="moo-public-share__picker">
      {header}
      <PublicSharePickerSearch
        inputRef={searchRef}
        value={search.searchTerm}
        onChange={changeSearch}
        hint={
          search.isFiltering
            ? `顯示 ${shown.length} / ${offered.length} 本`
            : ""
        }
      />
      <PublicSharePickerTools
        selectedCount={selected.size}
        pickedOnly={pickedView !== null}
        onTogglePickedOnly={() => setPickedView(pickedView ? null : selected)}
        allSelected={allShownSelected}
        listEmpty={shown.length === 0}
        onToggleAll={toggleAllShown}
        disabled={saving}
      />
      <PublicSharePickerRows
        books={shown}
        selected={selected}
        searchTerm={search.isFiltering ? search.searchTerm : null}
        disabled={saving}
        onToggle={toggle}
        onClearSearch={clearSearch}
      />
      {overBy > 0 && (
        <p
          role="alert"
          className="moo-public-share__hint moo-public-share__hint--warn"
        >
          一份書單最多放 {MAX_SHELF_BOOK_IDS} 本，請再取消勾選 {overBy} 本。
          {hiddenKept > 0 &&
            `之前選的書有 ${hiddenKept} 本已取消開放，也算在內。`}
        </p>
      )}
      <div className="moo-public-share__footer">
        <button
          type="button"
          onClick={props.onCancel}
          disabled={saving}
          className="moo-button moo-button--ghost moo-button--sm"
        >
          取消
        </button>
        <button
          type="button"
          onClick={() => props.onConfirm(toSave)}
          disabled={saving || selected.size === 0 || overBy > 0}
          className="moo-button moo-button--sm moo-public-share__confirm-picks"
        >
          {saving ? "儲存中…" : `確定（${selected.size} 本）`}
        </button>
      </div>
    </div>
  );
}
