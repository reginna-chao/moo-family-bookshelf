import { useEffect, useRef, type KeyboardEvent } from "react";
import { X } from "lucide-react";
import { BatchBorrowList, type BatchBorrowListProps } from "./BatchBorrowList";
import type { BatchBorrowError } from "./useBatchBorrow";
import { useModalFocus } from "./useModalFocus";
// Twin: pwa/src/components/BatchBorrowDialog.tsx — keep behaviour in step (.claude/rules/frontend.md → Extension ↔ PWA twins).

export interface BatchBorrowDialogProps extends BatchBorrowListProps {
  sending: boolean;
  error: BatchBorrowError | null;
  onConfirm: () => void;
  onClose: () => void;
}

const noop = () => undefined;

/**
 * Confirm window of a batch borrow. It draws the lists it is given and works
 * nothing out itself. While sending, every control is disabled and the focus
 * waits on the window; after a failure it goes to the button to press next.
 */
export function BatchBorrowDialog({
  toSend,
  skipped,
  sending,
  error,
  onConfirm,
  onClose,
}: BatchBorrowDialogProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const wasSendingRef = useRef(false);
  const unsupported = error?.unsupported === true;
  const title = `申請借閱 ${toSend.length} 本`;

  useModalFocus(containerRef, sending ? noop : onClose);

  // The error can land a render after `sending` ends; `unsupported` then disables the focused 「送出申請」.
  useEffect(() => {
    const settled = wasSendingRef.current && !sending;
    wasSendingRef.current = sending;
    if (sending || (!settled && error?.unsupported !== true)) return;
    const target = error?.unsupported ? cancelRef : confirmRef;
    target.current?.focus({ preventScroll: true });
  }, [sending, error]);

  const handleConfirm = () => {
    // The pressed button is about to be disabled; keep the focus inside the window.
    containerRef.current?.focus({ preventScroll: true });
    onConfirm();
  };

  // With every control disabled the focus trap has nothing to hold on to.
  const handleKeyDown = (e: KeyboardEvent) => {
    if (sending && e.key === "Tab") e.preventDefault();
  };

  return (
    <div className="moo-modal-overlay" onClick={sending ? undefined : onClose}>
      <div
        ref={containerRef}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        className="moo-batch-borrow"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={handleKeyDown}
      >
        <div className="moo-batch-borrow__header">
          <h3 className="moo-modal__title">{title}</h3>
          <button
            type="button"
            aria-label="關閉"
            onClick={onClose}
            disabled={sending}
            className="moo-button moo-button--ghost-icon moo-modal__close"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>
        <BatchBorrowList toSend={toSend} skipped={skipped} />
        <div className="moo-batch-borrow__footer">
          {error && (
            <p role="alert" className="moo-batch-borrow__error">
              {error.text}
            </p>
          )}
          <button
            ref={cancelRef}
            type="button"
            onClick={onClose}
            disabled={sending}
            className="moo-button moo-button--ghost moo-button--sm moo-modal__cancel"
          >
            取消
          </button>
          <button
            ref={confirmRef}
            type="button"
            onClick={handleConfirm}
            disabled={sending || unsupported}
            className="moo-button moo-button--sm"
          >
            {sending ? "送出中..." : "送出申請"}
          </button>
        </div>
      </div>
    </div>
  );
}
