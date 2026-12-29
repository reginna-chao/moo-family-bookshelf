import { useEffect, useRef, type ReactNode } from "react";
import { TriangleAlert } from "lucide-react";
import type { PublicShelfEditor } from "moo-family-bookshelf-shared/publicShelf/editor";
import { OUTCOME_UNKNOWN_MESSAGE, UNSAVED_NOTICE } from "./publicShareMessages";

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
    <div role="alert" className="moo-public-share__error">
      <span>{message}</span>
      {children && (
        <span className="moo-public-share__error-actions">{children}</span>
      )}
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
                className="moo-button moo-button--ghost moo-button--xs"
              >
                重試儲存
              </button>
              <button
                type="button"
                onClick={editor.discard}
                disabled={busy}
                className="moo-button moo-button--ghost moo-button--xs"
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
    <div className="moo-public-share__warn">
      <TriangleAlert size={16} aria-hidden="true" />
      <div className="moo-public-share__warn-body">{children}</div>
    </div>
  );
}

/** Above the list: why it may still change, or should be looked at again. */
export function PublicShareListNotice({ children }: PublicShareWarningProps) {
  return (
    <div role="status" className="moo-public-share__list-notice">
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
    <div ref={boxRef} className="moo-public-share__confirm">
      <p>{message}</p>
      <div className="moo-public-share__confirm-row">
        <button
          type="button"
          onClick={onConfirm}
          className="moo-button moo-button--sm"
        >
          {confirmLabel}
        </button>
        <button
          type="button"
          onClick={onCancel}
          className="moo-button moo-button--ghost moo-button--sm"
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
      className={
        inList
          ? "moo-public-share__empty moo-public-share__empty--list"
          : "moo-public-share__empty"
      }
    >
      {icon}
      <p className="moo-public-share__empty-title">{title}</p>
      <p>{text}</p>
      {action}
    </div>
  );
}
