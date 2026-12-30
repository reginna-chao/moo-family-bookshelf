import { useEffect, useState } from "react";
import type { CreatePublicShelfBody } from "moo-family-bookshelf-shared/api/types";
import { PublicShareCreate } from "@/components/PublicShareCreate";
import { PublicShareEdit } from "@/components/PublicShareEdit";
import { PublicShareHeader } from "@/components/PublicShareHeader";
import { PublicShareList } from "@/components/PublicShareList";
import {
  PublicShareErrorNotice,
  PublicShareListNotice,
} from "@/components/PublicShareNotices";
import { BUTTON_XS, GHOST } from "@/components/publicShareStyles";
import { useIsMounted } from "@/hooks/useIsMounted";
import type { PublicShelfListControls } from "@/hooks/usePublicShelfList";
import {
  EARLIER_WRITES_NOTICE,
  LIST_REREAD_NOTICE,
  lostEditNotice,
  shelfMissingNotice,
} from "@/utils/publicShareMessages";

interface ListScreen {
  name: "list";
  /** The shelf just created; forgotten as soon as the list is left. */
  freshShelfId: string | null;
  /** Came back from another screen, so the list takes the focus. */
  returned: boolean;
}

type Screen =
  ListScreen | { name: "create" } | { name: "edit"; shelfId: string };

const BACK_TO_LIST: ListScreen = {
  name: "list",
  freshShelfId: null,
  returned: true,
};

export interface PublicShareScreensProps {
  list: PublicShelfListControls;
  defaultDisplayName: string;
  linkFor: (shareToken: string) => string;
  onRetry: () => void;
  onClose: () => void;
}

/** Which screen the public-share dialog shows. */
export function PublicShareScreens({
  list,
  defaultDisplayName,
  linkFor,
  onRetry,
  onClose,
}: PublicShareScreensProps) {
  const [screen, setScreen] = useState<Screen>({
    ...BACK_TO_LIST,
    returned: false,
  });
  const isMounted = useIsMounted();
  const { status, shelves, books, canPick, canProtect, reload } = list;

  // Not while the shelf may be stale: a new client reloads the list with this screen still open.
  const edited =
    screen.name === "edit" &&
    !list.savingEarlier &&
    shelves.find((shelf) => shelf.shelfId === screen.shelfId);
  const onList = screen.name !== "create" && !edited;
  /** Outdated cards are never shown as they are, only read again; 重試 is what follows a failed read. */
  const mustReread = onList && status === "ready" && list.outdated;
  useEffect(() => {
    if (!mustReread) return;
    // Left on the edit screen of a deleted shelf, a lagging read could open that screen again.
    setScreen((prev) => (prev.name === "list" ? prev : BACK_TO_LIST));
    reload();
  }, [mustReread, reload]);

  const handleCreate = async (body: CreatePublicShelfBody) => {
    const { shelfId } = await list.create(body);
    // The create screen cannot be left while it saves, so this replaces no other screen.
    if (isMounted()) setScreen({ ...BACK_TO_LIST, freshShelfId: shelfId });
  };

  if (screen.name === "create") {
    return (
      <PublicShareCreate
        defaultTitle={
          shelves.length === 0 ? `${defaultDisplayName} 的公開書櫃` : ""
        }
        books={books}
        canPick={canPick}
        canProtect={canProtect}
        inDoubt={list.inDoubt.includes(null)}
        onCreate={handleCreate}
        onBack={() => setScreen(BACK_TO_LIST)}
        onClose={onClose}
      />
    );
  }

  if (edited) {
    return (
      <PublicShareEdit
        key={edited.shelfId}
        shelf={edited}
        inDoubt={list.inDoubt.includes(edited.shelfId)}
        books={books}
        canPick={canPick}
        canProtect={canProtect}
        link={linkFor(edited.shareToken)}
        update={list.update}
        resetToken={list.resetToken}
        remove={list.remove}
        onBack={(lostEdit) => {
          if (lostEdit) list.noteLostEdit(edited);
          setScreen(BACK_TO_LIST);
        }}
        onClose={onClose}
      />
    );
  }

  // Also where a shelf deleted on its edit screen leads.
  const listScreen = screen.name === "list" ? screen : BACK_TO_LIST;
  const leaveFor = (next: Screen) => {
    list.dismissIssues();
    setScreen(next);
  };
  return (
    <>
      <PublicShareHeader
        title="公開書櫃分享"
        autoFocus={listScreen.returned}
        onClose={onClose}
      />
      {(status === "loading" || mustReread) && (
        <p className="py-4 text-center text-gray-400">載入中...</p>
      )}
      {status === "error" && (
        <PublicShareErrorNotice message={list.errorMsg}>
          <button
            type="button"
            onClick={onRetry}
            className={`${BUTTON_XS} ${GHOST} bg-white`}
          >
            重試
          </button>
        </PublicShareErrorNotice>
      )}
      {status === "ready" && !mustReread && (
        <>
          {list.savingEarlier && (
            <PublicShareListNotice>
              {EARLIER_WRITES_NOTICE}
            </PublicShareListNotice>
          )}
          {list.inDoubt.length > 0 && (
            <PublicShareListNotice>{LIST_REREAD_NOTICE}</PublicShareListNotice>
          )}
          {list.lostEditOf !== null && (
            <PublicShareListNotice>
              {lostEditNotice(list.lostEditOf)}
            </PublicShareListNotice>
          )}
          {list.refusedReopens
            .filter((r) => !shelves.some((s) => s.shelfId === r.shelfId))
            .map(({ shelfId, title }) => (
              <PublicShareListNotice key={shelfId}>
                {shelfMissingNotice(title)}
              </PublicShareListNotice>
            ))}
          <PublicShareList
            shelves={shelves}
            books={books}
            maxShelves={list.maxShelves}
            canPick={canPick}
            locked={list.savingEarlier}
            freshShelfId={listScreen.freshShelfId}
            reopening={list.reopening}
            refusedReopens={list.refusedReopens}
            linkFor={linkFor}
            onCreate={() => leaveFor({ name: "create" })}
            onEdit={(shelfId) => leaveFor({ name: "edit", shelfId })}
            onReopen={list.reopen}
          />
        </>
      )}
    </>
  );
}
