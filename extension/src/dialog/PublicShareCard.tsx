import { useState } from "react";
import { Check, Copy, Pencil, RefreshCw } from "lucide-react";
import {
  hiddenPickCount,
  isShelfExpired,
  visibleShelfBooks,
} from "moo-family-bookshelf-shared/publicShelf/shelfList";
import type { BookEntry, PublicShelf } from "../api/client";
import { useIsMounted } from "../hooks/useIsMounted";
import { useTimedFlag } from "../hooks/useTimedFlag";
import {
  PublicShareErrorNotice,
  PublicShareWarning,
} from "./PublicShareNotices";
import { publicShelfErrorMessage } from "./publicShareMessages";

export interface PublicShareCardProps {
  shelf: PublicShelf;
  books: BookEntry[];
  link: string;
  /** Just created: marked until the user leaves the list. */
  fresh: boolean;
  onEdit: () => void;
  onReopen: () => Promise<void>;
}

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
      className={
        fresh
          ? "moo-public-share__card moo-public-share__card--fresh"
          : "moo-public-share__card"
      }
    >
      <div className="moo-public-share__chips">
        {shelf.selectionMode === "explicit" ? (
          <span className="moo-public-share__chip">自選書籍</span>
        ) : (
          <span className="moo-public-share__chip moo-public-share__chip--all">
            所有已開放的書
          </span>
        )}
        {expired && (
          <span className="moo-public-share__chip moo-public-share__chip--expired">
            已過期
          </span>
        )}
      </div>
      <p className="moo-public-share__card-name">{title}</p>
      {expired && (
        <p className="moo-public-share__card-line">
          連結現在打不開。重新開放後，同一個連結可以再用 {shelf.expiresDays}{" "}
          天。
        </p>
      )}
      {bookCount === 0 && (
        <PublicShareWarning>
          <p>{emptyShelfNotice(shelf, books)}</p>
        </PublicShareWarning>
      )}
      {errorMsg && <PublicShareErrorNotice message={errorMsg} />}
      <div className="moo-public-share__card-foot">
        <span className="moo-public-share__card-meta">
          {bookCount} 本 ・ {expiryText(shelf, expired)}
        </span>
        <span className="moo-public-share__card-actions">
          {expired && (
            <button
              type="button"
              aria-label={`重新開放「${title}」`}
              onClick={() => void handleReopen()}
              disabled={reopening}
              className="moo-button moo-button--xs"
            >
              <RefreshCw size={14} aria-hidden="true" />
              {reopening ? "重新開放中…" : "重新開放"}
            </button>
          )}
          {!expired && (
            <button
              type="button"
              aria-label={copied ? undefined : `複製「${title}」的連結`}
              onClick={() => void handleCopy()}
              className={
                copied
                  ? "moo-button moo-button--outline-success moo-button--xs"
                  : "moo-button moo-button--outline moo-button--xs"
              }
            >
              {copied ? (
                <Check size={14} aria-hidden="true" />
              ) : (
                <Copy size={14} aria-hidden="true" />
              )}
              {copied ? "已複製" : "複製連結"}
            </button>
          )}
          <button
            type="button"
            aria-label={`編輯「${title}」`}
            onClick={onEdit}
            disabled={reopening}
            className="moo-button moo-button--ghost moo-button--xs"
          >
            <Pencil size={14} aria-hidden="true" />
            編輯
          </button>
        </span>
      </div>
    </li>
  );
}
