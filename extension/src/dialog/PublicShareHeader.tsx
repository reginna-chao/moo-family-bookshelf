import { useEffect, useRef } from "react";
import { ArrowLeft, X } from "lucide-react";

export interface PublicShareHeaderProps {
  title: string;
  onBack?: () => void;
  /** Accessible name of the back button: where it leads. */
  backLabel?: string;
  /** Pressing 返回 does nothing for now; the button keeps its place and its focus. */
  backDisabled?: boolean;
  /** A write is queued or on the wire. */
  saving?: boolean;
  /** Move focus to the title on mount, i.e. when this screen replaces another one. */
  autoFocus?: boolean;
  onClose: () => void;
}

/** Title bar of one public-share screen. */
export function PublicShareHeader({
  title,
  onBack,
  backLabel,
  backDisabled = false,
  saving = false,
  autoFocus = true,
  onClose,
}: PublicShareHeaderProps) {
  const titleRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (autoFocus) titleRef.current?.focus();
  }, [autoFocus]);

  return (
    <div className="moo-public-share__header">
      {onBack && (
        <button
          type="button"
          aria-label={backLabel}
          aria-disabled={backDisabled || undefined}
          onClick={backDisabled ? undefined : onBack}
          className="moo-button moo-button--link moo-public-share__back"
        >
          <ArrowLeft size={16} aria-hidden="true" />
          返回
        </button>
      )}
      <h3 ref={titleRef} tabIndex={-1} className="moo-public-share__title">
        {title}
      </h3>
      <span role="status" className="moo-public-share__saving">
        {saving ? "儲存中…" : ""}
      </span>
      <button
        type="button"
        aria-label="關閉"
        onClick={onClose}
        className="moo-button moo-button--ghost-icon moo-public-share__icon-btn"
      >
        <X size={16} />
      </button>
    </div>
  );
}
