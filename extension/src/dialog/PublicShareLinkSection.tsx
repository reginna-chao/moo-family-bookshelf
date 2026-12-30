import { useId, useState } from "react";
import { Check, Copy, RefreshCw, Trash2 } from "lucide-react";
import { shelfShareText } from "moo-family-bookshelf-shared/publicShelf/accessCode";
import { useIsMounted } from "../hooks/useIsMounted";
import { useTimedFlag } from "../hooks/useTimedFlag";
import {
  PublicShareConfirm,
  PublicShareErrorNotice,
} from "./PublicShareNotices";

export interface PublicShareLinkSectionProps {
  /** As saved, not the draft in the title field: it goes into the copied text. */
  title: string;
  link: string;
  /** As on the shelf: `undefined` = no code, `""` = there is one but it cannot be read. */
  accessCode: string | undefined;
  expired: boolean;
  /** A write is queued or on the wire. */
  disabled: boolean;
  /** Why the last reset or deletion was refused, or that its outcome is unknown. */
  errorMsg: string;
  onReset: () => void;
  onDelete: () => void;
}

/** A shelf's link, with the two actions that end it. */
export function PublicShareLinkSection({
  title,
  link,
  accessCode,
  expired,
  disabled,
  errorMsg,
  onReset,
  onDelete,
}: PublicShareLinkSectionProps) {
  const linkId = useId();
  const [copied, markCopied] = useTimedFlag(2000);
  const [copyFailed, setCopyFailed] = useState(false);
  const [confirming, setConfirming] = useState<"reset" | "delete" | null>(null);
  const isMounted = useIsMounted();

  const handleCopy = async () => {
    setCopyFailed(false);
    try {
      await navigator.clipboard.writeText(
        shelfShareText({ title, link, accessCode }),
      );
      if (isMounted()) markCopied();
    } catch {
      if (isMounted()) setCopyFailed(true);
    }
  };

  /** Dismiss the confirm box first, then run the action it was guarding. */
  const runConfirmed = (action: () => void) => {
    setConfirming(null);
    action();
  };

  // Not a truthiness check: a reset replaces an unreadable code (`""`) too.
  const resetEffect =
    accessCode === undefined
      ? "舊連結會馬上失效，要把新連結重新傳給朋友。"
      : "舊連結會馬上失效，密碼也會換新，要把新的連結和密碼重新傳給朋友。";

  return (
    <>
      <div className="moo-public-share__field">
        <label htmlFor={linkId}>公開連結</label>
        <div className="moo-public-share__row">
          <input
            id={linkId}
            value={link}
            readOnly
            className="moo-form-input moo-public-share__input moo-public-share__input--link"
          />
          <button
            type="button"
            onClick={() => void handleCopy()}
            disabled={disabled || expired}
            className={
              copied
                ? "moo-button moo-button--outline-success moo-button--sm"
                : "moo-button moo-button--outline moo-button--sm"
            }
          >
            {copied ? (
              <Check size={14} aria-hidden="true" />
            ) : (
              <Copy size={14} aria-hidden="true" />
            )}
            {copied ? "已複製" : "複製"}
          </button>
        </div>
        {expired && (
          <p className="moo-public-share__hint">重新開放前，這個連結打不開。</p>
        )}
      </div>
      {copyFailed && (
        <PublicShareErrorNotice
          message={
            accessCode
              ? "複製失敗，請先按「顯示密碼」，再手動選取上面的連結和密碼"
              : "複製失敗，請手動選取上面的連結"
          }
        />
      )}
      {errorMsg && <PublicShareErrorNotice message={errorMsg} />}
      <div className="moo-public-share__actions">
        {!expired && (
          <button
            type="button"
            onClick={() => setConfirming("reset")}
            disabled={disabled}
            className="moo-button moo-button--ghost moo-button--xs"
          >
            <RefreshCw size={12} aria-hidden="true" /> 重設網址
          </button>
        )}
        <button
          type="button"
          onClick={() => setConfirming("delete")}
          disabled={disabled}
          className="moo-button moo-button--outline-danger moo-button--xs"
        >
          <Trash2 size={12} aria-hidden="true" />{" "}
          {expired ? "刪除書單" : "關閉公開分享"}
        </button>
      </div>
      {!disabled && confirming === "reset" && (
        <PublicShareConfirm
          message={`確定重設「${title}」的網址？${resetEffect}`}
          confirmLabel="確定重設"
          onConfirm={() => runConfirmed(onReset)}
          onCancel={() => setConfirming(null)}
        />
      )}
      {!disabled && confirming === "delete" && (
        <PublicShareConfirm
          message={
            expired
              ? `確定刪除「${title}」？刪除後就不能再重新開放。`
              : `確定關閉「${title}」？連結會馬上失效，這份書單也會刪除。其他書單不受影響。`
          }
          confirmLabel={expired ? "確定刪除" : "確定關閉"}
          onConfirm={() => runConfirmed(onDelete)}
          onCancel={() => setConfirming(null)}
        />
      )}
    </>
  );
}
