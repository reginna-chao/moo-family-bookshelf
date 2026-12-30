import { useState } from "react";
import { Check, Copy, Eye, EyeOff } from "lucide-react";
import { formatAccessCode } from "moo-family-bookshelf-shared/publicShelf/accessCode";
import { useIsMounted } from "../hooks/useIsMounted";
import { useTimedFlag } from "../hooks/useTimedFlag";
import { PublicShareErrorNotice } from "./PublicShareNotices";

export interface PublicShareCodeValueProps {
  /** A readable code. */
  accessCode: string;
  /** A write is queued or on the wire: a reset would make the copied code wrong. */
  disabled: boolean;
}

/** A shelf's code, hidden until asked for, with a button that copies the code alone. */
export function PublicShareCodeValue({
  accessCode,
  disabled,
}: PublicShareCodeValueProps) {
  const [visible, setVisible] = useState(false);
  const [copied, markCopied] = useTimedFlag(2000);
  const [copyFailed, setCopyFailed] = useState(false);
  const isMounted = useIsMounted();
  const code = formatAccessCode(accessCode);

  const handleToggle = () => {
    setVisible(!visible);
    // The error points at the code on screen, so it goes when the code is hidden.
    setCopyFailed(false);
  };

  const handleCopy = async () => {
    setCopyFailed(false);
    try {
      await navigator.clipboard.writeText(code);
      if (isMounted()) markCopied();
    } catch {
      if (!isMounted()) return;
      setVisible(true);
      setCopyFailed(true);
    }
  };

  return (
    <div className="moo-public-share__group">
      <div className="moo-public-share__code-row">
        <p className="moo-public-share__code">
          密碼：
          {visible ? (
            code
          ) : (
            <>
              <span aria-hidden="true">••••-••••</span>
              <span className="moo-public-share__sr-only">已隱藏</span>
            </>
          )}
        </p>
        <div className="moo-public-share__row">
          <button
            type="button"
            onClick={handleToggle}
            className="moo-button moo-button--ghost moo-button--xs"
          >
            {visible ? (
              <EyeOff size={12} aria-hidden="true" />
            ) : (
              <Eye size={12} aria-hidden="true" />
            )}
            {visible ? "隱藏密碼" : "顯示密碼"}
          </button>
          <button
            type="button"
            onClick={() => void handleCopy()}
            disabled={disabled}
            className={
              copied
                ? "moo-button moo-button--outline-success moo-button--xs"
                : "moo-button moo-button--outline moo-button--xs"
            }
          >
            {copied ? (
              <Check size={12} aria-hidden="true" />
            ) : (
              <Copy size={12} aria-hidden="true" />
            )}
            {copied ? "已複製" : "複製密碼"}
          </button>
        </div>
      </div>
      {copyFailed && (
        <PublicShareErrorNotice message="複製失敗，請手動選取上面的密碼" />
      )}
    </div>
  );
}
