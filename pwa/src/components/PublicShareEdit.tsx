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
import { PublicShareEditNotices } from "@/components/PublicShareNotices";
import { useIsMounted } from "@/hooks/useIsMounted";
import { usePublicShelfEditor } from "@/hooks/usePublicShelfEditor";
import { usePublicShelfLinkActions } from "@/hooks/usePublicShelfLinkActions";
import type { PublicShelfListControls } from "@/hooks/usePublicShelfList";
import { OUTCOME_UNKNOWN_MESSAGE } from "@/utils/publicShareMessages";

export interface PublicShareEditProps extends Pick<
  PublicShelfListControls,
  "update" | "resetToken" | "remove"
> {
  shelf: PublicShelf;
  /** A write to this shelf had an unknown outcome, and no reply has carried the shelf since. */
  inDoubt: boolean;
  books: BookEntry[];
  /** False = the server cannot store a book selection, so none is offered or sent. */
  canPick: boolean;
  link: string;
  /** `lostEdit` = the shelf turned out to be missing on the way out, and an edit with it. */
  onBack: (lostEdit: boolean) => void;
  onClose: () => void;
}

type PickerFailure = "none" | "picks" | "leave";

const ALL_SHARED = { selectionMode: "all-shared" } as const;

export function PublicShareEdit({
  shelf,
  inDoubt,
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
    superseded: !inDoubt || editor.syncing,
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
  /** Said beside the two buttons then, as the top of the form can be scrolled out of view there. */
  const linkInDoubt = inDoubt && linkActions.unanswered;

  /** Leave once everything is saved; a failure keeps this screen, with its message. */
  const leave = async (go: (lostEdit: boolean) => void) => {
    if (leaving.current) return false;
    leaving.current = true;
    const settled = await linkActions.settled();
    let lostEdit = false;
    const noteLoss = () => {
      lostEdit = true;
    };
    const saved = settled && isMounted() && (await editor.flush(noteLoss));
    leaving.current = false;
    if (saved && isMounted()) go(lostEdit);
    return saved;
  };

  const closePicker = () => {
    setPicking(false);
    // Refused picks are gone, so their message must not stay on the edit screen.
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
    const doubt = inDoubt ? OUTCOME_UNKNOWN_MESSAGE : "";
    const errors = {
      none: "",
      picks: editor.actionError || doubt,
      leave: editor.saveError || doubt,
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
      <PublicShareEditNotices
        editor={editor}
        inDoubt={inDoubt && !linkInDoubt}
        busy={busy}
      />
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
          errorMsg={
            linkInDoubt ? OUTCOME_UNKNOWN_MESSAGE : linkActions.errorMsg
          }
          onReset={linkActions.reset}
          onDelete={() => linkActions.remove(expired ? "刪除失敗" : "關閉失敗")}
        />
      </div>
    </>
  );
}
