import React, {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
  useRef,
  useMemo,
} from "react";
import { BoolFlag, BorrowStatus, type GetOptions } from "@/api/client";
import type {
  ApiClient,
  BorrowRequest,
  FamilyMember,
  FamilyBookshelf,
} from "@/api/client";
import type {
  BorrowLoadState,
  FamilyDataState,
  LoadState,
  MemberBooks,
} from "./familyDataTypes";
import {
  seenKey,
  chipsKey,
  readLocalJson,
  writeLocalJson,
} from "./updateTracking";
import {
  computeFreshBookIds,
  loadValidChipBookIds,
  buildSeenBaseline,
  type BookshelfSeenRecord,
  type BookshelfChipsRecord,
} from "moo-family-bookshelf-shared/familyShelf/updateTracking";
import { useFamilyShelfPrefs } from "./useFamilyShelfPrefs";
import { useBorrowMarks } from "./useBorrowMarks";
import { safeErrorText } from "moo-family-bookshelf-shared/api/safeErrorText";

export type { MemberBooks } from "./familyDataTypes";

const FamilyDataContext = createContext<FamilyDataState | null>(null);

export function useFamilyData(): FamilyDataState {
  const ctx = useContext(FamilyDataContext);
  if (!ctx) {
    throw new Error("useFamilyData must be used within FamilyDataProvider");
  }
  return ctx;
}

interface FamilyDataProviderProps {
  familyId: string;
  userId: string;
  apiClient: ApiClient;
  children: React.ReactNode;
}

export function FamilyDataProvider({
  familyId,
  userId,
  apiClient,
  children,
}: FamilyDataProviderProps) {
  // --- Members state ---
  const [members, setMembers] = useState<FamilyMember[]>([]);
  const [ownerId, setOwnerId] = useState("");
  const [membersState, setMembersState] = useState<LoadState>("loading");
  const [membersError, setMembersError] = useState("");
  const [familyEndpoint, setFamilyEndpoint] = useState<string>();

  // --- Bookshelf state ---
  const [bookshelfMembers, setBookshelfMembers] = useState<MemberBooks[]>([]);
  const [bookshelfState, setBookshelfState] = useState<LoadState>("loading");
  const [bookshelfError, setBookshelfError] = useState("");

  // --- Borrow requests state ---
  const [borrowRequests, setBorrowRequests] = useState<BorrowRequest[]>([]);
  const [borrowRequestsState, setBorrowRequestsState] =
    useState<BorrowLoadState>("idle");
  const [borrowRequestsError, setBorrowRequestsError] = useState<string | null>(
    null,
  );

  // --- Update tracking state ---
  const [freshUpdateBookIds, setFreshUpdateBookIds] = useState<Set<string>>(
    new Set(),
  );
  const [chipBookIds, setChipBookIds] = useState<Set<string>>(new Set());
  const freshUpdateBookIdsRef = useRef<Set<string>>(new Set());
  freshUpdateBookIdsRef.current = freshUpdateBookIds;
  const chipBookIdsRef = useRef<Set<string>>(new Set());
  chipBookIdsRef.current = chipBookIds;
  const rawMembersDataRef = useRef<{
    members: MemberBooks[];
    raw: FamilyBookshelf["members"];
  } | null>(null);

  const updatedBookIds = useMemo(() => {
    const combined = new Set(freshUpdateBookIds);
    for (const id of chipBookIds) combined.add(id);
    return combined;
  }, [freshUpdateBookIds, chipBookIds]);

  const hasBookshelfUpdates = freshUpdateBookIds.size > 0;

  // --- Viewer-private family-shelf prefs (hidden + favorites) (v1.5.0) ---
  const {
    hiddenRefs,
    isHidden,
    toggleHidden,
    favoriteRefs,
    isFavorite,
    toggleFavorite,
    syncFailed: prefsSyncFailed,
  } = useFamilyShelfPrefs(userId, apiClient);

  const mountedRef = useRef(true);
  const membersRef = useRef<FamilyMember[]>([]);
  membersRef.current = members;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const refreshMembers = useCallback(async () => {
    setMembersState((prev) => (prev === "ready" ? prev : "loading"));
    setMembersError("");
    try {
      const response = await apiClient.getFamilyMembers(familyId);
      if (!mountedRef.current) return;
      if (response.error) {
        setMembersError(
          safeErrorText(response.error.message, "載入失敗，請稍後再試"),
        );
        setMembersState("error");
        return;
      }
      if (response.data) {
        setMembers(response.data.members);
        membersRef.current = response.data.members;
        setOwnerId(response.data.ownerId);
        setFamilyEndpoint(response.data.apiEndpoint ?? undefined);
      }
      setMembersState("ready");
    } catch (err) {
      if (!mountedRef.current) return;
      setMembersError(err instanceof Error ? err.message : "載入失敗");
      setMembersState("error");
    }
  }, [familyId, apiClient]);

  const refreshBookshelf = useCallback(async () => {
    setBookshelfState((prev) => (prev === "ready" ? prev : "loading"));
    setBookshelfError("");
    try {
      const response = await apiClient.getFamilyBookshelf(familyId);
      if (!mountedRef.current) return;

      if (response.error) {
        setBookshelfError(
          safeErrorText(response.error.message, "載入失敗，請稍後再試"),
        );
        setBookshelfState("error");
        return;
      }

      const data: FamilyBookshelf | undefined = response.data;
      if (!data) {
        setBookshelfState("ready");
        return;
      }

      // Server returns decoded books per member directly
      const memberBooks: MemberBooks[] = data.members.map((member) => ({
        userId: member.userId,
        displayName: member.displayName || member.userId.slice(0, 8),
        books: (member.books ?? []).filter((b) => b.isShared === BoolFlag.TRUE),
      }));

      // --- Update tracking ---
      const seenData =
        readLocalJson<BookshelfSeenRecord>(seenKey(userId)) ?? {};
      const chipsData = readLocalJson<BookshelfChipsRecord>(chipsKey(userId));

      const freshIds = computeFreshBookIds(
        memberBooks,
        data.members,
        userId,
        seenData,
      );

      const allCurrentBookIds = new Set(
        memberBooks.flatMap((m) => m.books.map((b) => b.bookId)),
      );
      const chipIds = loadValidChipBookIds(chipsData, allCurrentBookIds);

      // First use: silently initialize baseline
      if (Object.keys(seenData).length === 0) {
        const baseline = buildSeenBaseline(memberBooks, data.members);
        writeLocalJson(seenKey(userId), baseline);
      }

      rawMembersDataRef.current = {
        members: memberBooks,
        raw: data.members,
      };

      if (!mountedRef.current) return;
      setBookshelfMembers(memberBooks);
      setFreshUpdateBookIds(freshIds);
      setChipBookIds(chipIds);
      setBookshelfState("ready");
    } catch (err) {
      if (!mountedRef.current) return;
      setBookshelfError(err instanceof Error ? err.message : "載入失敗");
      setBookshelfState("error");
    }
  }, [familyId, apiClient, userId]);

  const refreshBorrowRequests = useCallback(
    async (opts?: GetOptions) => {
      setBorrowRequestsState((prev) => (prev === "loaded" ? prev : "loading"));
      setBorrowRequestsError(null);
      try {
        const requests = await apiClient.listBorrowRequests(familyId, opts);
        if (!mountedRef.current) return;
        setBorrowRequests(requests);
        setBorrowRequestsState("loaded");
      } catch (err) {
        if (!mountedRef.current) return;
        setBorrowRequestsError(err instanceof Error ? err.message : "載入失敗");
        setBorrowRequestsState("error");
      }
    },
    [familyId, apiClient],
  );

  const applyBorrowStatus = useCallback(
    (requestId: string, status: BorrowStatus) => {
      setBorrowRequests((prev) =>
        prev.map((r) => (r.requestId === requestId ? { ...r, status } : r)),
      );
    },
    [],
  );

  const incomingPendingCount = useMemo(() => {
    let count = 0;
    for (const r of borrowRequests) {
      if (r.ownerId === userId && r.status === BorrowStatus.PENDING) count++;
    }
    return count;
  }, [borrowRequests, userId]);

  const { borrowMarks, refreshBorrowedBooks } = useBorrowMarks({
    userId,
    apiClient,
    borrowRequests,
    mountedRef,
  });

  const updateMemberDisplayName = useCallback(
    (targetUserId: string, displayName: string) => {
      setMembers((prev) =>
        prev.map((m) =>
          m.userId === targetUserId ? { ...m, displayName } : m,
        ),
      );
      setBookshelfMembers((prev) =>
        prev.map((m) =>
          m.userId === targetUserId ? { ...m, displayName } : m,
        ),
      );
    },
    [],
  );

  const markBookshelfSeen = useCallback(() => {
    if (freshUpdateBookIdsRef.current.size === 0) return;

    const raw = rawMembersDataRef.current;
    if (!raw) return;

    // Update baseline
    const baseline = buildSeenBaseline(raw.members, raw.raw);

    // Merge fresh IDs into chips with 24h expiry
    const mergedChips = new Set(chipBookIdsRef.current);
    for (const id of freshUpdateBookIdsRef.current) mergedChips.add(id);

    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

    writeLocalJson(seenKey(userId), baseline);
    writeLocalJson(chipsKey(userId), {
      bookIds: [...mergedChips],
      expiresAt,
    });

    setChipBookIds(mergedChips);
    setFreshUpdateBookIds(new Set());
  }, [userId]);

  // Fetch on mount: members first, then bookshelf + borrow requests + remembered borrows
  useEffect(() => {
    void (async () => {
      await refreshMembers();
      void refreshBookshelf();
      void refreshBorrowRequests();
      void refreshBorrowedBooks();
    })();
  }, [
    refreshMembers,
    refreshBookshelf,
    refreshBorrowRequests,
    refreshBorrowedBooks,
  ]);

  const value = useMemo<FamilyDataState>(
    () => ({
      familyId,
      userId,
      apiClient,
      members,
      ownerId,
      membersState,
      membersError,
      familyEndpoint,
      bookshelfMembers,
      bookshelfState,
      bookshelfError,
      borrowRequests,
      borrowRequestsState,
      borrowRequestsError,
      refreshBorrowRequests,
      applyBorrowStatus,
      incomingPendingCount,
      borrowMarks,
      refreshMembers,
      refreshBookshelf,
      updateMemberDisplayName,
      updatedBookIds,
      hasBookshelfUpdates,
      markBookshelfSeen,
      hiddenRefs,
      isHidden,
      toggleHidden,
      favoriteRefs,
      isFavorite,
      toggleFavorite,
      prefsSyncFailed,
    }),
    [
      familyId,
      userId,
      apiClient,
      members,
      ownerId,
      membersState,
      membersError,
      familyEndpoint,
      bookshelfMembers,
      bookshelfState,
      bookshelfError,
      borrowRequests,
      borrowRequestsState,
      borrowRequestsError,
      refreshBorrowRequests,
      applyBorrowStatus,
      incomingPendingCount,
      borrowMarks,
      refreshMembers,
      refreshBookshelf,
      updateMemberDisplayName,
      updatedBookIds,
      hasBookshelfUpdates,
      markBookshelfSeen,
      hiddenRefs,
      isHidden,
      toggleHidden,
      favoriteRefs,
      isFavorite,
      toggleFavorite,
      prefsSyncFailed,
    ],
  );

  return (
    <FamilyDataContext.Provider value={value}>
      {children}
    </FamilyDataContext.Provider>
  );
}
