import { useState } from "react";
import type { PublicShelfEditor } from "moo-family-bookshelf-shared/publicShelf/editor";
import type { BookEntry } from "@/api/client";
import { PublicShareBookPicker } from "@/components/PublicShareBookPicker";
import { useIsMounted } from "@/hooks/useIsMounted";
import { OUTCOME_UNKNOWN_MESSAGE } from "@/utils/publicShareMessages";

export interface PublicShareEditPickerProps {
  editor: PublicShelfEditor;
  books: BookEntry[];
  /** The shelf's stored picks. */
  initialIds: string[];
  /** A write to this shelf had an unknown outcome, and no reply has carried the shelf since. */
  inDoubt: boolean;
  /** A write is queued or on the wire. */
  busy: boolean;
  /** Save everything and close the dialog; `false` = something could not be saved, so it stays open. */
  onLeave: () => Promise<boolean>;
  /** Back to the edit screen, after a save or without one. */
  onDone: () => void;
  onClose: () => void;
}

type PickerFailure = "none" | "picks" | "leave";

/** The edit screen's book picker: saves the picks, and says why a save or the way out failed. */
export function PublicShareEditPicker({
  editor,
  books,
  initialIds,
  inDoubt,
  busy,
  onLeave,
  onDone,
  onClose,
}: PublicShareEditPickerProps) {
  /** Which of the picker's own buttons failed; it shows no other failure. */
  const [failure, setFailure] = useState<PickerFailure>("none");
  const isMounted = useIsMounted();

  const closePicker = () => {
    onDone();
    // Refused picks are gone, so their message must not stay on the edit screen.
    if (failure === "picks") editor.clearActionError();
  };

  const savePicks = async (bookIds: string[]) => {
    setFailure("none");
    const saved = await editor.saveAction({
      selectionMode: "explicit",
      bookIds,
    });
    if (!isMounted()) return;
    if (saved) onDone();
    else setFailure("picks");
  };

  const goToShelf = async () => {
    const left = await onLeave();
    if (isMounted()) setFailure(left ? "none" : "leave");
  };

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
      initialIds={initialIds}
      saving={busy}
      errorMsg={errors[failure]}
      onConfirm={(bookIds) => void savePicks(bookIds)}
      onCancel={closePicker}
      onClose={onClose}
      onGoToShelf={() => void goToShelf()}
    />
  );
}
