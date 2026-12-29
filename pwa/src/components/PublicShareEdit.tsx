import { useRef, useState } from "react";
import { isShelfExpired } from "moo-family-bookshelf-shared/publicShelf/shelfList";
import type { BookEntry, PublicShelf } from "@/api/client";
import { PublicShareBookPicker } from "@/components/PublicShareBookPicker";
import { PublicShareTitleField } from "@/components/PublicShareCreate";
import { PublicShareEditSource } from "@/components/PublicShareEditSource";
import {
  PublicShareExpiryField,
  PublicShareReopen,
} from "@/components/PublicShareExpiresSelect";
import { PublicShareHeader } from "@/components/PublicShareHeader";
import { PublicShareLinkSection } from "@/components/PublicShareLinkSection";
import { PublicShareErrorNotice } from "@/components/PublicShareNotices";
import { BUTTON_XS, GHOST } from "@/components/publicShareStyles";
import { useIsMounted } from "@/hooks/useIsMounted";
import { usePublicShelfEditor } from "@/hooks/usePublicShelfEditor";
import { usePublicShelfLinkActions } from "@/hooks/usePublicShelfLinkActions";
import type { PublicShelfListControls } from "@/hooks/usePublicShelfList";
import { UNSAVED_NOTICE } from "@/utils/publicShareMessages";

export interface PublicShareEditProps extends Pick<
  PublicShelfListControls,
  "update" | "resetToken" | "remove"
> {
  shelf: PublicShelf;
  books: BookEntry[];
  /** False = the server cannot store a book selection, so none is offered or sent. */
  canPick: boolean;
  link: string;
  onBack: () => void;
  onClose: () => void;
}

type PickerFailure = "none" | "picks" | "leave";

const ALL_SHARED = { selectionMode: "all-shared" } as const;

export function PublicShareEdit({
  shelf,
  books,
  canPick,
  link,
  update,
  resetToken,
  remove,
  onBack,
  onClose,
}: PublicShareEditProps) {
  const { shelfId, expiresAt } = shelf;
  const editor = usePublicShelfEditor({ shelf, update });
  const linkActions = usePublicShelfLinkActions({
    shelfId,
    resetToken,
    remove,
  });
  const [picking, setPicking] = useState(false);
  /** Which of the picker's own buttons failed; it shows no other failure. */
  const [pickerFailure, setPickerFailure] = useState<PickerFailure>("none");
  const leaving = useRef(false);
  const isMounted = useIsMounted();

  const expired = isShelfExpired(shelf, Date.now());
  const busy = editor.syncing || linkActions.busy;

  /** Leave once everything is saved; a failure keeps this screen, with its message. */
  const leave = async (go: () => void) => {
    if (leaving.current) return false;
    leaving.current = true;
    const settled = await linkActions.settled();
    const saved = settled && isMounted() && (await editor.flush());
    leaving.current = false;
    if (saved && isMounted()) go();
    return saved;
  };

  const closePicker = () => {
    setPicking(false);
    // The refused picks are gone, so their message must not stay on the edit screen.
    if (pickerFailure === "picks") editor.clearActionError();
  };

  const savePicks = async (bookIds: string[]) => {
    setPickerFailure("none");
    const selection = { selectionMode: "explicit", bookIds } as const;
    const saved = await editor.saveSelection(selection);
    if (!isMounted()) return;
    if (saved) setPicking(false);
    else setPickerFailure("picks");
  };

  const goToShelfFromPicker = async () => {
    const left = await leave(onClose);
    if (isMounted()) setPickerFailure(left ? "none" : "leave");
  };

  if (picking) {
    // The picker opens only with no write pending, so all that can block leaving it is a save.
    const errors = {
      none: "",
      picks: editor.actionError,
      leave: editor.saveError,
    };
    return (
      <PublicShareBookPicker
        books={books}
        initialIds={shelf.bookIds ?? []}
        saving={busy}
        errorMsg={errors[pickerFailure]}
        onConfirm={(bookIds) => void savePicks(bookIds)}
        onCancel={closePicker}
        onClose={onClose}
        onGoToShelf={() => void goToShelfFromPicker()}
      />
    );
  }

  return (
    <>
      <PublicShareHeader
        title="編輯書單"
        onBack={() => void leave(onBack)}
        backLabel="返回書單列表"
        saving={busy}
        onClose={onClose}
      />
      {editor.actionError && (
        <PublicShareErrorNotice message={editor.actionError} />
      )}
      {/* A failed write leaves the field diverged from the server, so this stays until it is settled. */}
      {(editor.saveError || editor.hasUnsavedChanges) && (
        <PublicShareErrorNotice message={editor.saveError || UNSAVED_NOTICE}>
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
      <div className="flex flex-col gap-4">
        {expired && (
          <PublicShareReopen
            expiresAt={expiresAt}
            value={editor.expiresDays}
            onChange={editor.setExpiresDays}
            disabled={busy}
            onReopen={() => void editor.reopen()}
          />
        )}
        <PublicShareTitleField
          value={editor.title}
          onChange={editor.setTitle}
        />
        <PublicShareEditSource
          shelf={shelf}
          books={books}
          canPick={canPick}
          disabled={busy}
          onPick={() => {
            setPickerFailure("none");
            setPicking(true);
          }}
          onShareAll={() => void editor.saveSelection(ALL_SHARED)}
        />
        {!expired && (
          <PublicShareExpiryField
            expiresAt={expiresAt}
            value={editor.expiresDays}
            onChange={editor.setExpiresDays}
          />
        )}
        <PublicShareLinkSection
          title={shelf.title}
          link={link}
          expired={expired}
          disabled={busy}
          errorMsg={linkActions.errorMsg}
          onReset={linkActions.reset}
          onDelete={() => linkActions.remove(expired ? "刪除失敗" : "關閉失敗")}
        />
      </div>
    </>
  );
}
