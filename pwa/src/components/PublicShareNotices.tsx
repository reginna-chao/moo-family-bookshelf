import { useEffect, useRef, type ReactNode } from "react";
import { TriangleAlert } from "lucide-react";
import type { PublicShelfEditor } from "moo-family-bookshelf-shared/publicShelf/editor";
import {
  BUTTON_SM,
  BUTTON_XS,
  GHOST,
  PRIMARY,
} from "@/components/publicShareStyles";
import {
  OUTCOME_UNKNOWN_MESSAGE,
  UNSAVED_NOTICE,
} from "@/utils/publicShareMessages";

export interface PublicShareErrorNoticeProps {
  message: string;
  /** Buttons that deal with the failure. */
  children?: ReactNode;
}

export function PublicShareErrorNotice({
  message,
  children,
}: PublicShareErrorNoticeProps) {
  return (
    <div
      role="alert"
      className="mb-3 flex flex-wrap items-center justify-between gap-x-2.5 gap-y-2 rounded-md bg-red-50 px-3 py-2 text-[13px] text-red-600"
    >
      <span>{message}</span>
      {children && <span className="ml-auto flex gap-2">{children}</span>}
    </div>
  );
}

export interface PublicShareEditNoticesProps {
  editor: PublicShelfEditor;
  /** As in `PublicShareEdit`, but false while the link section says it. */
  inDoubt: boolean;
  /** A write is queued or on the wire. */
  busy: boolean;
}

/** Above the edit form: what is in doubt, what was refused, and what is not saved. */
export function PublicShareEditNotices({
  editor,
  inDoubt,
  busy,
}: PublicShareEditNoticesProps) {
  const showsUnsaved = editor.saveError !== "" || editor.hasUnsavedChanges;
  const unsavedText =
    editor.saveError || (inDoubt ? OUTCOME_UNKNOWN_MESSAGE : UNSAVED_NOTICE);
  // The notice with the buttons already says it when nothing was refused.
  const showsDoubt = inDoubt && !(showsUnsaved && editor.saveError === "");
  return (
    <>
      {showsDoubt && (
        <PublicShareErrorNotice message={OUTCOME_UNKNOWN_MESSAGE} />
      )}
      {editor.actionError && (
        <PublicShareErrorNotice message={editor.actionError} />
      )}
      {/* A failed write leaves the field diverged from the server, so this stays until it is settled. */}
      {showsUnsaved && (
        <PublicShareErrorNotice message={unsavedText}>
          {editor.hasUnsavedChanges && (
            <>
              <button
                type="button"
                onClick={() => void editor.retrySave()}
                disabled={busy}
                className={`${BUTTON_XS} ${GHOST} bg-white`}
              >
                重試儲存
              </button>
              <button
                type="button"
                onClick={editor.discard}
                disabled={busy}
                className={`${BUTTON_XS} ${GHOST} bg-white`}
              >
                放棄修改
              </button>
            </>
          )}
        </PublicShareErrorNotice>
      )}
    </>
  );
}

export interface PublicShareWarningProps {
  children: ReactNode;
}

export function PublicShareWarning({ children }: PublicShareWarningProps) {
  return (
    <div className="flex gap-2 rounded-lg border border-amber-400 bg-amber-50 px-3 py-2.5 text-[13px] leading-[1.55] text-amber-800">
      <TriangleAlert size={16} aria-hidden="true" className="mt-0.5 shrink-0" />
      <div className="flex min-w-0 flex-1 flex-col gap-2.5">{children}</div>
    </div>
  );
}

/** Above the list: why it may still change, or should be looked at again. */
export function PublicShareListNotice({ children }: PublicShareWarningProps) {
  return (
    <div role="status" className="mb-3">
      <PublicShareWarning>
        <p>{children}</p>
      </PublicShareWarning>
    </div>
  );
}

export interface PublicShareConfirmProps {
  message: string;
  confirmLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
}

/** Asks before an action that takes effect on the shared link at once. */
export function PublicShareConfirm({
  message,
  confirmLabel,
  onConfirm,
  onCancel,
}: PublicShareConfirmProps) {
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // Can open below the fold of a scrolled dialog; jsdom has no scrollIntoView.
    boxRef.current?.scrollIntoView?.({ block: "nearest" });
  }, []);

  return (
    <div
      ref={boxRef}
      className="scroll-m-4 rounded-lg border border-amber-400 bg-amber-50 p-3 text-[13px] leading-[1.6] [overflow-wrap:anywhere]"
    >
      <p>{message}</p>
      <div className="mt-2 flex gap-2">
        <button
          type="button"
          onClick={onConfirm}
          className={`${BUTTON_SM} ${PRIMARY}`}
        >
          {confirmLabel}
        </button>
        <button
          type="button"
          onClick={onCancel}
          className={`${BUTTON_SM} ${GHOST}`}
        >
          取消
        </button>
      </div>
    </div>
  );
}

export interface PublicShareEmptyProps {
  icon: ReactNode;
  title: string;
  text: string;
  /** The one thing to do next. */
  action?: ReactNode;
  /** Fill the space a list would take. */
  inList?: boolean;
}

/** Centered "nothing here" block of a screen or of the picker's list. */
export function PublicShareEmpty({
  icon,
  title,
  text,
  action,
  inList = false,
}: PublicShareEmptyProps) {
  return (
    <div
      className={`flex flex-col items-center gap-2 px-3 pb-4 pt-5 text-center text-[13px] leading-[1.65] text-gray-600 [text-wrap:balance] [&>button]:mt-2 [&>svg]:text-gray-400 ${
        inList ? "flex-1 justify-center" : ""
      }`}
    >
      {icon}
      <p className="text-sm font-semibold text-gray-900 [overflow-wrap:anywhere]">
        {title}
      </p>
      <p>{text}</p>
      {action}
    </div>
  );
}
