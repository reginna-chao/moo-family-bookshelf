import { useState } from "react";
import {
  hiddenPickCount,
  visibleShelfBooks,
} from "moo-family-bookshelf-shared/publicShelf/shelfList";
import { BoolFlag, type BookEntry, type PublicShelf } from "../api/client";
import { PublicShareConfirm, PublicShareWarning } from "./PublicShareNotices";
import {
  PublicSharePicksRow,
  PublicShareSourceField,
} from "./PublicShareSourceField";

export interface PublicShareEditSourceProps {
  shelf: PublicShelf;
  books: BookEntry[];
  /** False = the server cannot store a book selection, so there is no choice to show. */
  canPick: boolean;
  disabled: boolean;
  onPick: () => void;
  /** Called only once the user confirmed sharing every shared book. */
  onShareAll: () => void;
}

/** Which books a saved shelf shows, and the ways to change that. */
export function PublicShareEditSource({
  shelf,
  books,
  canPick,
  disabled,
  onPick,
  onShareAll,
}: PublicShareEditSourceProps) {
  const [confirmingAll, setConfirmingAll] = useState(false);
  const sharedCount = books.filter((b) => b.isShared === BoolFlag.TRUE).length;

  if (!canPick) {
    return (
      <div className="moo-public-share__field">
        <span>要分享哪些書</span>
        <div className="moo-public-share__picks">
          <span className="moo-public-share__picks-count">
            所有已開放的書，共 {sharedCount} 本
          </span>
        </div>
        <p className="moo-public-share__hint">
          之後開放或取消開放書籍，這份書單會自動更新。
        </p>
      </div>
    );
  }

  const isExplicit = shelf.selectionMode === "explicit";
  const pickedIds = new Set(shelf.bookIds);
  const picked = books.filter((b) => pickedIds.has(b.bookId));
  const hidden = hiddenPickCount(shelf, books);
  const shown = visibleShelfBooks(shelf, books).length;

  return (
    <div className="moo-public-share__group">
      {isExplicit && shown === 0 && (
        <PublicShareWarning>
          <p>
            {hidden > 0
              ? `你選的 ${hidden} 本書都已取消開放，朋友打開連結會看不到任何書。請到「個人書櫃」把書設回「開放」，或按「更換書籍」改選其他書。`
              : "你選的書都不在個人書櫃裡了，請重新挑選。"}
          </p>
        </PublicShareWarning>
      )}
      <PublicShareSourceField
        value={isExplicit && !confirmingAll ? "explicit" : "all-shared"}
        sharedCount={sharedCount}
        disabled={disabled}
        onChange={(mode) => {
          if (mode === "all-shared") setConfirmingAll(isExplicit);
          else if (isExplicit) setConfirmingAll(false);
          else onPick();
        }}
      />
      {isExplicit && confirmingAll && !disabled && (
        <PublicShareConfirm
          message={`確定改成分享所有已開放的書？這個連結會顯示目前開放的 ${sharedCount} 本書，之後新開放的也會自動加入。`}
          confirmLabel="確定"
          onConfirm={() => {
            setConfirmingAll(false);
            onShareAll();
          }}
          onCancel={() => setConfirmingAll(false)}
        />
      )}
      {isExplicit && !confirmingAll && (
        <PublicSharePicksRow
          books={picked}
          disabled={disabled}
          onPick={onPick}
        />
      )}
      {isExplicit && !confirmingAll && hidden > 0 && shown > 0 && (
        <p className="moo-public-share__hint moo-public-share__hint--warn">
          其中 {hidden} 本已取消開放，公開頁只會顯示 {shown} 本。
        </p>
      )}
    </div>
  );
}
