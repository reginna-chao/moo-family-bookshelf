import { useState } from "react";
import {
  hiddenPickCount,
  visibleShelfBooks,
} from "moo-family-bookshelf-shared/publicShelf/shelfList";
import { BoolFlag, type BookEntry, type PublicShelf } from "@/api/client";
import {
  PublicShareConfirm,
  PublicShareWarning,
} from "@/components/PublicShareNotices";
import {
  PublicSharePicksRow,
  PublicShareSourceField,
} from "@/components/PublicShareSourceField";
import { FIELD, HINT } from "@/components/publicShareStyles";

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
      <div className={FIELD}>
        <span>要分享哪些書</span>
        <div className="flex min-h-[50px] items-center rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 font-normal">
          所有已開放的書，共 {sharedCount} 本
        </div>
        <p className={HINT}>之後開放或取消開放書籍，這份書單會自動更新。</p>
      </div>
    );
  }

  const isExplicit = shelf.selectionMode === "explicit";
  const pickedIds = new Set(shelf.bookIds);
  const picked = books.filter((b) => pickedIds.has(b.bookId));
  const hidden = hiddenPickCount(shelf, books);
  const shown = visibleShelfBooks(shelf, books).length;

  return (
    <div className="flex min-w-0 flex-col gap-2">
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
        <p className="mt-1 text-xs text-amber-800">
          其中 {hidden} 本已取消開放，公開頁只會顯示 {shown} 本。
        </p>
      )}
    </div>
  );
}
