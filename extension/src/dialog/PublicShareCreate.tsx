import { useState } from "react";
import type { CreatePublicShelfBody } from "moo-family-bookshelf-shared/api/types";
import { BoolFlag, type BookEntry, type SelectionMode } from "../api/client";
import { useIsMounted } from "../hooks/useIsMounted";
import { PublicShareCodeOption } from "./PublicShareAccessCode";
import { PublicShareBookPicker } from "./PublicShareBookPicker";
import { PublicShareExpiresSelect } from "./PublicShareExpiresSelect";
import { PublicShareHeader } from "./PublicShareHeader";
import { PublicShareErrorNotice } from "./PublicShareNotices";
import {
  PublicSharePicksRow,
  PublicShareSourceField,
} from "./PublicShareSourceField";
import { PublicShareTitleField } from "./PublicShareTitleField";
import {
  OUTCOME_UNKNOWN_MESSAGE,
  publicShelfRefusalMessage,
} from "./publicShareMessages";

/** Expiry preselected for a new shelf. */
const DEFAULT_EXPIRES_DAYS = 30;

export interface PublicShareCreateProps {
  defaultTitle: string;
  books: BookEntry[];
  /** False = the server cannot store a book selection, so none is offered or sent. */
  canPick: boolean;
  /** False = the server does not check access codes, so none is offered or asked for. */
  canProtect: boolean;
  /** An earlier press may have created the shelf; only the list, read again, can tell. */
  inDoubt: boolean;
  onCreate: (body: CreatePublicShelfBody) => Promise<void>;
  onBack: () => void;
  onClose: () => void;
}

export function PublicShareCreate({
  defaultTitle,
  books,
  canPick,
  canProtect,
  inDoubt,
  onCreate,
  onBack,
  onClose,
}: PublicShareCreateProps) {
  const [title, setTitle] = useState(defaultTitle);
  const [expiresDays, setExpiresDays] = useState<number | null>(
    DEFAULT_EXPIRES_DAYS,
  );
  const [source, setSource] = useState<SelectionMode>("all-shared");
  const [picks, setPicks] = useState<string[]>([]);
  const [picking, setPicking] = useState(false);
  const [withCode, setWithCode] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");
  const isMounted = useIsMounted();

  const pickedIds = new Set(picks);
  const needsPicks = source === "explicit" && picks.length === 0;

  const handleCreate = async () => {
    setErrorMsg("");
    setSaving(true);
    const base = {
      title,
      expiresDays,
      ...(canProtect && withCode && { accessCodeEnabled: BoolFlag.TRUE }),
    };
    let failure = "";
    try {
      // No selection fields = every shared book, the one form an older server also understands.
      await onCreate(
        source === "explicit"
          ? { ...base, selectionMode: "explicit", bookIds: picks }
          : base,
      );
    } catch (e) {
      failure = publicShelfRefusalMessage(e, "建立失敗");
    }
    if (!isMounted()) return;
    setErrorMsg(failure);
    setSaving(false);
  };

  if (picking) {
    return (
      <PublicShareBookPicker
        books={books}
        initialIds={picks}
        saving={false}
        errorMsg=""
        onConfirm={(bookIds) => {
          setPicks(bookIds);
          setPicking(false);
        }}
        onCancel={() => setPicking(false)}
        onClose={onClose}
        onGoToShelf={onClose}
      />
    );
  }

  return (
    <>
      <PublicShareHeader
        title="建立書單"
        onBack={onBack}
        backLabel="返回書單列表"
        // Leaving now would hide a failure, and that the shelf is still being created.
        backDisabled={saving}
        saving={saving}
        onClose={onClose}
      />
      {inDoubt && <PublicShareErrorNotice message={OUTCOME_UNKNOWN_MESSAGE} />}
      {errorMsg && <PublicShareErrorNotice message={errorMsg} />}
      <div className="moo-public-share__form">
        <PublicShareTitleField value={title} onChange={setTitle} />
        {canPick && (
          <div className="moo-public-share__group">
            <PublicShareSourceField
              value={source}
              sharedCount={
                books.filter((b) => b.isShared === BoolFlag.TRUE).length
              }
              disabled={saving}
              onChange={setSource}
            />
            {source === "explicit" && (
              <PublicSharePicksRow
                books={books.filter((b) => pickedIds.has(b.bookId))}
                disabled={saving}
                onPick={() => setPicking(true)}
              />
            )}
          </div>
        )}
        <PublicShareExpiresSelect
          label="過期時間"
          value={expiresDays}
          onChange={setExpiresDays}
        />
        {canProtect && (
          <PublicShareCodeOption
            checked={withCode}
            disabled={saving}
            onChange={setWithCode}
          />
        )}
        <div className="moo-public-share__group">
          <button
            type="button"
            onClick={() => void handleCreate()}
            disabled={saving || needsPicks || !title.trim()}
            className="moo-button moo-button--block"
          >
            {saving ? "建立中…" : "建立書單"}
          </button>
          {needsPicks && (
            <p className="moo-public-share__hint moo-public-share__hint--center">
              先挑至少 1 本書，才能建立。
            </p>
          )}
        </div>
      </div>
    </>
  );
}
