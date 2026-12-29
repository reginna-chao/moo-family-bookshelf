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
    <div className="mb-4 flex items-center gap-3">
      {onBack && (
        <button
          type="button"
          aria-label={backLabel}
          aria-disabled={backDisabled || undefined}
          onClick={backDisabled ? undefined : onBack}
          className="-my-1 inline-flex shrink-0 items-center gap-1 rounded py-1 text-[13px] font-semibold leading-[1.4] text-blue-600 hover:underline aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
        >
          <ArrowLeft size={16} aria-hidden="true" />
          返回
        </button>
      )}
      <h3
        ref={titleRef}
        tabIndex={-1}
        className={
          onBack
            ? "border-l border-gray-200 pl-3 text-[15px] font-semibold outline-none"
            : "text-[15px] font-semibold outline-none"
        }
      >
        {title}
      </h3>
      <span role="status" className="flex-1 text-xs text-gray-500">
        {saving ? "儲存中…" : ""}
      </span>
      <button
        type="button"
        aria-label="關閉"
        onClick={onClose}
        className="rounded-lg border border-transparent p-1 text-gray-500 hover:text-gray-700"
      >
        <X size={16} />
      </button>
    </div>
  );
}
