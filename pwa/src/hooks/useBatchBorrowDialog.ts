import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import {
  BATCH_ALL_PENDING_TEXT,
  borrowBatchAllRejectedText,
  borrowBatchSentText,
} from "moo-family-bookshelf-shared/borrow/batchMessages";
import type {
  BorrowBatchResult,
  CreateBorrowPayload,
} from "moo-family-bookshelf-shared/borrow/types";
import type {
  BatchBook,
  BatchBorrowPlan,
} from "moo-family-bookshelf-shared/familyShelf/batchActions";
import type { ApiClient } from "@/api/client";
import { useBatchBorrow, type BatchBorrowError } from "./useBatchBorrow";
// Twin: extension/src/dialog/useBatchBorrowDialog.ts — keep behaviour in step (.claude/rules/frontend.md → Extension ↔ PWA twins).

export interface BatchNoticeInput {
  tone: "success" | "warning";
  text: string;
}

export interface BatchBorrowDialogState<T extends BatchBook> {
  /** The lists frozen when the window opened; null = closed. */
  dialog: Pick<BatchBorrowPlan<T>, "toSend" | "skipped"> | null;
  dialogError: BatchBorrowError | null;
  sending: boolean;
  openDialog: () => void;
  closeDialog: () => void;
  confirmBorrow: () => Promise<void>;
}

export interface UseBatchBorrowDialogParams<T extends BatchBook> {
  apiClient: ApiClient;
  familyId: string;
  refreshBorrowRequests: () => Promise<void>;
  plan: BatchBorrowPlan<T>;
  /** Takes the focus after a close that also cleared the ticks. */
  toggleRef: RefObject<HTMLButtonElement | null>;
  /** Called on those closes: the caller unticks the on-screen books and shows the notice. Must be stable. */
  onDone: (notice: BatchNoticeInput) => void;
}

/** The owner's own copy is what they search their Readmoo shelf for: send it, not the merged card's. */
function toPayload({
  book,
  owner,
}: BatchBorrowPlan<BatchBook>["toSend"][number]): CreateBorrowPayload {
  return {
    bookId: book.bookId,
    bookTitle: owner.title,
    bookAuthor: owner.author,
    bookCoverUrl: owner.coverUrl,
    ownerId: owner.ownerId,
  };
}

/** The notice that closes the window, or null when nothing was created and the user must be told why. */
function closingNotice({
  created,
  rejected,
}: BorrowBatchResult): BatchNoticeInput | null {
  if (created.length > 0) {
    return {
      tone: rejected.length === 0 ? "success" : "warning",
      text: borrowBatchSentText(created.length, rejected.length),
    };
  }
  // Usually a retry after a lost reply: the first attempt did create them.
  const allPending =
    rejected.length > 0 &&
    rejected.every(({ code }) => code === "DUPLICATE_REQUEST");
  return allPending ? { tone: "warning", text: BATCH_ALL_PENDING_TEXT } : null;
}

/**
 * The confirm window of a batch borrow. It shows and sends the lists as they
 * were when it opened, so a borrow-list refresh cannot change what the user is
 * confirming. It closes once the requests are on the server, and stays open
 * with an error otherwise.
 */
export function useBatchBorrowDialog<T extends BatchBook>({
  apiClient,
  familyId,
  refreshBorrowRequests,
  plan,
  toggleRef,
  onDone,
}: UseBatchBorrowDialogParams<T>): BatchBorrowDialogState<T> {
  const { sending, send } = useBatchBorrow({
    apiClient,
    familyId,
    refreshBorrowRequests,
  });
  const [dialog, setDialog] =
    useState<BatchBorrowDialogState<T>["dialog"]>(null);
  const [dialogError, setDialogError] = useState<BatchBorrowError | null>(null);
  const focusToggleOnCloseRef = useRef(false);

  // With no ticks left the 「動作」 button is disabled and cannot take the focus back. This effect runs
  // after the closed window's cleanup, so it has the last word over useModalFocus.
  useEffect(() => {
    if (dialog !== null || !focusToggleOnCloseRef.current) return;
    focusToggleOnCloseRef.current = false;
    toggleRef.current?.focus({ preventScroll: true });
  }, [dialog, toggleRef]);

  const openDialog = useCallback(() => {
    if (plan.toSend.length === 0 || plan.overLimit) return;
    setDialog({ toSend: plan.toSend, skipped: plan.skipped });
    setDialogError(null);
  }, [plan]);

  const closeDialog = useCallback(() => {
    if (sending) return;
    setDialog(null);
    setDialogError(null);
  }, [sending]);

  const confirmBorrow = useCallback(async () => {
    if (dialog === null) return;
    const outcome = await send(dialog.toSend.map(toPayload));
    if (!outcome.ok) {
      setDialogError(outcome.error);
      return;
    }
    const notice = closingNotice(outcome.result);
    if (notice === null) {
      const codes = outcome.result.rejected.map(({ code }) => code);
      setDialogError({
        text: borrowBatchAllRejectedText(codes),
        unsupported: false,
      });
      return;
    }
    focusToggleOnCloseRef.current = true;
    setDialog(null);
    onDone(notice);
  }, [dialog, send, onDone]);

  return {
    dialog,
    dialogError,
    sending,
    openDialog,
    closeDialog,
    confirmBorrow,
  };
}
