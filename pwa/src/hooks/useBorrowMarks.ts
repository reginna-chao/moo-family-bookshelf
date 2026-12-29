import { useCallback, useMemo, useState } from "react";
import type { ApiClient, BorrowRequest } from "@/api/client";
import {
  buildBorrowMarks,
  collectSeenLoanIds,
  type BorrowMark,
} from "moo-family-bookshelf-shared/borrow/marks";
import type { MountedRef } from "./familyDataTypes";
// Twin: extension/src/dialog/useBorrowMarks.ts — keep identical; parity-tested (.claude/rules/frontend.md → Extension ↔ PWA twins).

const NO_IDS: ReadonlySet<string> = new Set();

/**
 * The viewer's 借閱中 / 借閱過 marks: their live borrow requests merged with the
 * ids the server remembers. `refreshBorrowedBooks` reads those ids; the family
 * data provider calls it with its initial load, and loans confirmed while the
 * shelf stays open arrive through `borrowRequests`. A failed read is silent and
 * keeps the previous ids, so the marks fall back to the live requests. Every
 * loan seen in `borrowRequests` stays marked while the hook is mounted, even
 * after the server trims its record; a new `userId` or `apiClient` starts over.
 */
export function useBorrowMarks({
  userId,
  apiClient,
  borrowRequests,
  mountedRef,
}: {
  userId: string;
  apiClient: ApiClient;
  borrowRequests: BorrowRequest[];
  mountedRef: MountedRef;
}): {
  borrowMarks: ReadonlyMap<string, BorrowMark>;
  refreshBorrowedBooks: () => Promise<void>;
} {
  const [rememberedIds, setRememberedIds] = useState<readonly string[]>([]);
  const [seen, setSeen] = useState({ userId, apiClient, bookIds: NO_IDS });

  const isSameIdentity = seen.userId === userId && seen.apiClient === apiClient;
  const seenIds = collectSeenLoanIds(
    isSameIdentity ? seen.bookIds : NO_IDS,
    borrowRequests,
    userId,
  );
  // Adjusted during render, so no commit lacks a seen id. No loop: the re-render
  // has the same identity and gets the same set back from the helper.
  if (!isSameIdentity || seenIds !== seen.bookIds) {
    setSeen({ userId, apiClient, bookIds: seenIds });
  }

  const refreshBorrowedBooks = useCallback(async () => {
    // Unmounted: send nothing, the client may already point at another server (#464).
    if (!mountedRef.current) return;
    try {
      const { data } = await apiClient.borrowedBooks.get(userId);
      if (!mountedRef.current) return;
      if (data) setRememberedIds(data);
    } catch {
      // Marks are an extra: an older server or a network failure must not surface an error.
    }
  }, [userId, apiClient, mountedRef]);

  const borrowMarks = useMemo(
    () =>
      buildBorrowMarks(borrowRequests, [...rememberedIds, ...seenIds], userId),
    [borrowRequests, rememberedIds, seenIds, userId],
  );

  return { borrowMarks, refreshBorrowedBooks };
}
