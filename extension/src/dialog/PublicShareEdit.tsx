import { useRef, useState } from "react";
import { isShelfExpired } from "moo-family-bookshelf-shared/publicShelf/shelfList";
import type { BookEntry, PublicShelf } from "../api/client";
import { useIsMounted } from "../hooks/useIsMounted";
import { PublicShareAccessCode } from "./PublicShareAccessCode";
import { PublicShareEditPicker } from "./PublicShareEditPicker";
import { PublicShareEditSource } from "./PublicShareEditSource";
import {
  PublicShareExpiryField,
  PublicShareReopen,
} from "./PublicShareExpiresSelect";
import { PublicShareHeader } from "./PublicShareHeader";
import { PublicShareLinkSection } from "./PublicShareLinkSection";
import { PublicShareEditNotices } from "./PublicShareNotices";
import { PublicShareTitleField } from "./PublicShareTitleField";
import { OUTCOME_UNKNOWN_MESSAGE } from "./publicShareMessages";
import { usePublicShelfEditor } from "./usePublicShelfEditor";
import { usePublicShelfLinkActions } from "./usePublicShelfLinkActions";
import type { PublicShelfListControls } from "./usePublicShelfList";
import { useShelfCode } from "./useShelfCode";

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
  /** False = the server does not check access codes, so the switch is not shown. */
  canProtect: boolean;
  link: string;
  /** `lostEdit` = the shelf turned out to be missing on the way out, and an edit with it. */
  onBack: (lostEdit: boolean) => void;
  onClose: () => void;
}

const ALL_SHARED = { selectionMode: "all-shared" } as const;

export function PublicShareEdit({
  shelf,
  inDoubt,
  books,
  canPick,
  canProtect,
  link,
  update,
  resetToken,
  remove,
  onBack,
  onClose,
}: PublicShareEditProps) {
  const { shelfId, expiresAt, accessCode } = shelf;
  const editor = usePublicShelfEditor({ shelf, update });
  const linkActions = usePublicShelfLinkActions({
    shelfId,
    superseded: !inDoubt || editor.syncing,
    resetToken,
    remove,
  });
  const code = useShelfCode(accessCode, editor.saveAction);
  const [picking, setPicking] = useState(false);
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

  if (picking) {
    return (
      <PublicShareEditPicker
        editor={editor}
        books={books}
        initialIds={shelf.bookIds ?? []}
        inDoubt={inDoubt}
        busy={busy}
        onLeave={() => leave(onClose)}
        onDone={() => setPicking(false)}
        onClose={onClose}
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
      <div className="moo-public-share__form">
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
          onPick={() => setPicking(true)}
          onShareAll={() => void editor.saveAction(ALL_SHARED)}
        />
        {!expired && (
          <PublicShareExpiryField
            expiresAt={expiresAt}
            value={editor.expiresDays}
            onChange={editor.setExpiresDays}
          />
        )}
        <PublicShareAccessCode
          accessCode={accessCode}
          expired={expired}
          canProtect={canProtect}
          lost={code.lost}
          disabled={busy}
          onChange={(enabled) => void code.change(enabled)}
        />
        <PublicShareLinkSection
          title={shelf.title}
          link={link}
          accessCode={accessCode}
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
