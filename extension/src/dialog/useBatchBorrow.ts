import { useCallback, useState } from "react";
import { BORROW_BATCH_UNSUPPORTED_TEXT } from "moo-family-bookshelf-shared/borrow/batchMessages";
import type {
  BorrowBatchResult,
  CreateBorrowPayload,
} from "moo-family-bookshelf-shared/borrow/types";
import type { ApiClient } from "../api/client";
import { ApiError } from "../api/types";
import { useIsMounted } from "../hooks/useIsMounted";
import { borrowFailureText } from "./useBorrowAction";
// Twin: pwa/src/hooks/useBatchBorrow.ts — keep behaviour in step (.claude/rules/frontend.md → Extension ↔ PWA twins).

export interface BatchBorrowError {
  text: string;
  /** The server has no batch route: trying again cannot help. */
  unsupported: boolean;
}

export type BatchBorrowOutcome =
  | { ok: true; result: BorrowBatchResult }
  | { ok: false; error: BatchBorrowError };

export interface BatchBorrow {
  sending: boolean;
  /** Never rejects. */
  send: (items: CreateBorrowPayload[]) => Promise<BatchBorrowOutcome>;
}

export interface UseBatchBorrowParams {
  apiClient: ApiClient;
  familyId: string;
  refreshBorrowRequests: () => Promise<void>;
}

/** A server older than the batch route answers `NOT_FOUND`; a missing family is `FAMILY_NOT_FOUND`. */
function toBatchBorrowError(error: unknown): BatchBorrowError {
  if (error instanceof ApiError && error.code === "NOT_FOUND") {
    return { text: BORROW_BATCH_UNSUPPORTED_TEXT, unsupported: true };
  }
  return { text: borrowFailureText(error), unsupported: false };
}

/**
 * Sends one batch of borrow requests. The borrow list is refreshed after every
 * outcome except `unsupported`, a failure included: the server may have stored
 * the requests and only the reply was lost. The refresh is not awaited, and its
 * own failure is not a borrow failure.
 */
export function useBatchBorrow({
  apiClient,
  familyId,
  refreshBorrowRequests,
}: UseBatchBorrowParams): BatchBorrow {
  const [sending, setSending] = useState(false);
  const isMounted = useIsMounted();

  const send = useCallback(
    async (items: CreateBorrowPayload[]): Promise<BatchBorrowOutcome> => {
      setSending(true);
      let outcome: BatchBorrowOutcome;
      try {
        const result = await apiClient.borrow.createBatch(familyId, items);
        outcome = { ok: true, result };
      } catch (err) {
        outcome = { ok: false, error: toBatchBorrowError(err) };
      }
      if (isMounted()) setSending(false);
      if (outcome.ok || !outcome.error.unsupported) {
        void refreshBorrowRequests().catch(() => undefined);
      }
      return outcome;
    },
    [apiClient, familyId, refreshBorrowRequests, isMounted],
  );

  return { sending, send };
}
