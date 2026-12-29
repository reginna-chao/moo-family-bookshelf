import { useState } from "react";
import type { CreatePublicShelfBody } from "moo-family-bookshelf-shared/api/types";
import { ApiError, type PublicShelf } from "../api/client";
import { useIsMounted } from "../hooks/useIsMounted";
import { PublicShareCreate } from "./PublicShareCreate";
import { PublicShareEdit } from "./PublicShareEdit";
import { PublicShareHeader } from "./PublicShareHeader";
import { PublicShareList } from "./PublicShareList";
import { PublicShareErrorNotice } from "./PublicShareNotices";
import type { PublicShelfListControls } from "./usePublicShelfList";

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
  const { status, shelves, books, canPick } = list;

  const handleCreate = async (body: CreatePublicShelfBody) => {
    const { shelfId } = await list.create(body);
    // The create screen cannot be left while it saves, so this replaces no other screen.
    if (isMounted()) setScreen({ ...BACK_TO_LIST, freshShelfId: shelfId });
  };

  const handleReopen = async (shelf: PublicShelf) => {
    const { shelfId, expiresDays } = shelf;
    const updated = await list.update(shelfId, { expiresDays });
    if (!updated) throw new ApiError("SHELF_NOT_FOUND", "deleted meanwhile");
  };

  if (screen.name === "create") {
    return (
      <PublicShareCreate
        defaultTitle={
          shelves.length === 0 ? `${defaultDisplayName} 的公開書櫃` : ""
        }
        books={books}
        canPick={canPick}
        onCreate={handleCreate}
        onBack={() => setScreen(BACK_TO_LIST)}
        onClose={onClose}
      />
    );
  }

  const edited =
    screen.name === "edit" &&
    shelves.find((shelf) => shelf.shelfId === screen.shelfId);
  if (edited) {
    return (
      <PublicShareEdit
        key={edited.shelfId}
        shelf={edited}
        books={books}
        canPick={canPick}
        link={linkFor(edited.shareToken)}
        update={list.update}
        resetToken={list.resetToken}
        remove={list.remove}
        onBack={() => setScreen(BACK_TO_LIST)}
        onClose={onClose}
      />
    );
  }

  // Also where a shelf deleted on its edit screen leads.
  const listScreen = screen.name === "list" ? screen : BACK_TO_LIST;
  return (
    <>
      <PublicShareHeader
        title="公開書櫃分享"
        autoFocus={listScreen.returned}
        onClose={onClose}
      />
      {status === "loading" && (
        <p className="moo-public-share__muted">載入中...</p>
      )}
      {status === "error" && (
        <PublicShareErrorNotice message={list.errorMsg}>
          <button
            type="button"
            onClick={onRetry}
            className="moo-button moo-button--ghost moo-button--xs"
          >
            重試
          </button>
        </PublicShareErrorNotice>
      )}
      {status === "ready" && (
        <PublicShareList
          shelves={shelves}
          books={books}
          maxShelves={list.maxShelves}
          canPick={canPick}
          freshShelfId={listScreen.freshShelfId}
          linkFor={linkFor}
          onCreate={() => setScreen({ name: "create" })}
          onEdit={(shelfId) => setScreen({ name: "edit", shelfId })}
          onReopen={handleReopen}
        />
      )}
    </>
  );
}
