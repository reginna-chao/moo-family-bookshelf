import { useState } from "react";
import { Check, Copy, Pencil, RefreshCw } from "lucide-react";
import {
  hiddenPickCount,
  isShelfExpired,
  visibleShelfBooks,
} from "moo-family-bookshelf-shared/publicShelf/shelfList";
import type { BookEntry, PublicShelf } from "@/api/client";
import {
  PublicShareErrorNotice,
  PublicShareWarning,
} from "@/components/PublicShareNotices";
import {
  BUTTON_XS,
  GHOST,
  OUTLINE,
  PRIMARY,
  SUCCESS,
} from "@/components/publicShareStyles";
import { useIsMounted } from "@/hooks/useIsMounted";
import { useTimedFlag } from "@/hooks/useTimedFlag";
import { publicShelfErrorMessage } from "@/utils/publicShareMessages";

export interface PublicShareCardProps {
  shelf: PublicShelf;
  books: BookEntry[];
  link: string;
  /** Just created: marked until the user leaves the list. */
  fresh: boolean;
  onEdit: () => void;
  onReopen: () => Promise<void>;
}

const CHIP = "rounded px-1.5 text-xs font-medium leading-normal";
/** Card buttons drop their icons on a phone, where the row is too narrow for them. */
const ICON = "hidden md:block";

/** Why the public page shows no book at all; asked only when it shows none. */
function emptyShelfNotice(shelf: PublicShelf, books: BookEntry[]): string {
  if (shelf.selectionMode !== "explicit") {
    return "目前沒有已開放的書，朋友打開連結會看不到任何書。";
  }
  const hidden = hiddenPickCount(shelf, books);
  if (hidden === 0) {
    return "你選的書都不在個人書櫃裡了，請按「編輯」重新挑選。";
  }
  return `你選的 ${hidden} 本書都已取消開放，朋友打開連結會看不到任何書。`;
}

function expiryText(shelf: PublicShelf, expired: boolean): string {
  if (shelf.expiresAt === null) return "永久有效";
  const date = new Date(shelf.expiresAt).toLocaleDateString("zh-TW");
  return `${date} ${expired ? "過期" : "到期"}`;
}

export function PublicShareCard({
  shelf,
  books,
  link,
  fresh,
  onEdit,
  onReopen,
}: PublicShareCardProps) {
  const [copied, markCopied] = useTimedFlag(2000);
  const [reopening, setReopening] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");
  const isMounted = useIsMounted();

  const { title } = shelf;
  const expired = isShelfExpired(shelf, Date.now());
  const bookCount = visibleShelfBooks(shelf, books).length;

  const handleCopy = async () => {
    setErrorMsg("");
    try {
      await navigator.clipboard.writeText(link);
      if (isMounted()) markCopied();
    } catch {
      if (isMounted()) {
        setErrorMsg("複製失敗，請按「編輯」，手動選取裡面的連結");
      }
    }
  };

  const handleReopen = async () => {
    setErrorMsg("");
    setReopening(true);
    let failure = "";
    try {
      await onReopen();
    } catch (e) {
      failure = publicShelfErrorMessage(e, "重新開放失敗");
    }
    if (!isMounted()) return;
    setErrorMsg(failure);
    setReopening(false);
  };

  return (
    <li
      className={`min-w-0 rounded-lg border bg-gray-50 p-3 ${
        fresh ? "border-green-600" : "border-gray-200"
      }`}
    >
      <div className="flex gap-1.5">
        {shelf.selectionMode === "explicit" ? (
          <span className={`${CHIP} bg-gray-200 text-gray-700`}>自選書籍</span>
        ) : (
          <span className={`${CHIP} bg-blue-100 text-blue-700`}>
            所有已開放的書
          </span>
        )}
        {expired && (
          <span className={`${CHIP} bg-red-100 text-red-800`}>已過期</span>
        )}
      </div>
      <p className="mb-2 mt-1.5 line-clamp-2 text-sm font-semibold leading-[1.45] [overflow-wrap:anywhere]">
        {title}
      </p>
      {expired && (
        <p className="-mt-1 mb-2 text-xs leading-[1.55] text-gray-600">
          連結現在打不開。重新開放後，同一個連結可以再用 {shelf.expiresDays}{" "}
          天。
        </p>
      )}
      {bookCount === 0 && (
        <div className="mb-2.5">
          <PublicShareWarning>
            <p>{emptyShelfNotice(shelf, books)}</p>
          </PublicShareWarning>
        </div>
      )}
      {errorMsg && <PublicShareErrorNotice message={errorMsg} />}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <span className="text-xs tabular-nums text-gray-500">
          {bookCount} 本 ・ {expiryText(shelf, expired)}
        </span>
        <span className="ml-auto flex gap-2">
          {expired && (
            <button
              type="button"
              aria-label={`重新開放「${title}」`}
              onClick={() => void handleReopen()}
              disabled={reopening}
              className={`${BUTTON_XS} ${PRIMARY}`}
            >
              <RefreshCw size={14} aria-hidden="true" className={ICON} />
              {reopening ? "重新開放中…" : "重新開放"}
            </button>
          )}
          {!expired && (
            <button
              type="button"
              aria-label={copied ? undefined : `複製「${title}」的連結`}
              onClick={() => void handleCopy()}
              className={`${BUTTON_XS} ${copied ? SUCCESS : OUTLINE}`}
            >
              {copied ? (
                <Check size={14} aria-hidden="true" className={ICON} />
              ) : (
                <Copy size={14} aria-hidden="true" className={ICON} />
              )}
              {copied ? "已複製" : "複製連結"}
            </button>
          )}
          <button
            type="button"
            aria-label={`編輯「${title}」`}
            onClick={onEdit}
            disabled={reopening}
            className={`${BUTTON_XS} ${GHOST}`}
          >
            <Pencil size={14} aria-hidden="true" className={ICON} />
            編輯
          </button>
        </span>
      </div>
    </li>
  );
}
