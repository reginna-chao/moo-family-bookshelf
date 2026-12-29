import { useCallback, useMemo, useState } from "react";
import type { ApiClient, BorrowRequest } from "@/api/client";
import {
  buildBorrowMarks,
  type BorrowMark,
} from "moo-family-bookshelf-shared/borrow/marks";
import type { MountedRef } from "./familyDataTypes";
// Twin: extension/src/dialog/useBorrowMarks.ts — keep identical; parity-tested (.claude/rules/frontend.md → Extension ↔ PWA twins).

/**
 * The viewer's 借閱中 / 借閱過 marks: their live borrow requests merged with the
 * ids the server remembers. `refreshBorrowedBooks` reads those ids; the family
 * data provider calls it with its initial load, and loans confirmed while the
 * shelf stays open arrive through `borrowRequests`. A failed read is silent and
 * keeps the previous ids, so the marks fall back to the live requests.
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
    () => buildBorrowMarks(borrowRequests, rememberedIds, userId),
    [borrowRequests, rememberedIds, userId],
  );

  return { borrowMarks, refreshBorrowedBooks };
}
