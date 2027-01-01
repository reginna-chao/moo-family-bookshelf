import { useEffect, useRef, type KeyboardEvent } from "react";
import { X } from "lucide-react";
import {
  BatchBorrowList,
  type BatchBorrowListProps,
} from "@/components/BatchBorrowList";
import { BUTTON_FOOTER, GHOST, PRIMARY } from "@/components/publicShareStyles";
import type { BatchBorrowError } from "@/hooks/useBatchBorrow";
import { useModalFocus } from "@/hooks/useModalFocus";
// Twin: extension/src/dialog/BatchBorrowDialog.tsx — keep behaviour in step (.claude/rules/frontend.md → Extension ↔ PWA twins).

export interface BatchBorrowDialogProps extends BatchBorrowListProps {
  sending: boolean;
  error: BatchBorrowError | null;
  onConfirm: () => void;
  onClose: () => void;
}

const noop = () => undefined;

/**
 * Confirm window of a batch borrow: lists what will be requested and what will
 * not. While sending, nothing in it can be pressed and it cannot be closed, so
 * the focus waits on the window itself; a failure hands it to 「送出申請」, or to
 * 「取消」 when the server cannot take a batch at all.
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
  const title = `申請借閱 ${toSend.length} 本`;
  const unsupported = error?.unsupported === true;
  const closeUnlessSending = sending ? noop : onClose;

  useModalFocus(containerRef, closeUnlessSending);

  // The error can arrive a render after `sending` ends, and an unsupported one then disables the
  // 「送出申請」 that has just taken the focus: that arrival moves the focus too.
  useEffect(() => {
    const settled = wasSendingRef.current && !sending;
    wasSendingRef.current = sending;
    if (sending || (!settled && !unsupported)) return;
    const target = unsupported ? cancelRef : confirmRef;
    target.current?.focus({ preventScroll: true });
  }, [sending, unsupported]);

  const handleConfirm = () => {
    // The pressed button is about to be disabled; keep the focus inside the window.
    containerRef.current?.focus({ preventScroll: true });
    onConfirm();
  };

  const handleKeyDown = (e: KeyboardEvent) => {
    // With every button disabled the focus trap has nothing to hold on to.
    if (sending && e.key === "Tab") e.preventDefault();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40"
      onClick={closeUnlessSending}
    >
      <div
        ref={containerRef}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={handleKeyDown}
        className="mx-4 flex max-h-[80vh] w-full max-w-[440px] flex-col rounded-xl bg-white shadow-xl outline-none"
      >
        <div className="flex items-center justify-between gap-2 px-4 pb-2 pt-4">
          <h3 className="text-base font-semibold text-gray-900">{title}</h3>
          <button
            type="button"
            aria-label="關閉"
            onClick={onClose}
            disabled={sending}
            className="p-1 text-gray-400 enabled:hover:text-gray-600 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-2">
          <BatchBorrowList toSend={toSend} skipped={skipped} />
        </div>

        <div className="border-t border-gray-200 px-4 py-3">
          {error !== null && (
            <p role="alert" className="mb-2 text-xs leading-snug text-red-700">
              {error.text}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <button
              ref={cancelRef}
              type="button"
              onClick={onClose}
              disabled={sending}
              className={`${BUTTON_FOOTER} ${GHOST}`}
            >
              取消
            </button>
            <button
              ref={confirmRef}
              type="button"
              onClick={handleConfirm}
              disabled={sending || unsupported}
              className={`${BUTTON_FOOTER} ${PRIMARY}`}
            >
              {sending ? "送出中..." : "送出申請"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
