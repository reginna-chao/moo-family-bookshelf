import { describe, it, expect, vi, afterEach } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useBorrowMarks } from "@/dialog/useBorrowMarks";
import { BorrowStatus } from "@/api/client";
import type { ApiClient, ApiResponse, BorrowRequest } from "@/api/client";

/**
 * useBorrowMarks: the ids the server remembers, merged with the viewer's live borrow requests. The
 * hook sends nothing by itself; the family data provider calls `refreshBorrowedBooks` with its initial
 * load, which the family-shelf `borrowed` component suite proves. A failed read is silent and keeps
 * the previous ids: a server older than the route answers 404.
 *
 * Seen loans: the server keeps only the newest finished records, so a refresh of the live requests can
 * lose a record the shelf has already marked, while the remembered ids are still the ones read at load.
 * A loan seen once stays marked for as long as the hook is mounted with the same user and client.
 * `passes` holds the marks of EVERY render pass, discarded ones included: the identity cases use it to
 * prove no pass showed the previous account's marks, the render-count cases to prove there is no loop.
 *
 * Same cases in both apps:
 * extension/tests/unit/dialog/useBorrowMarks.test.ts and pwa/tests/unit/hooks/useBorrowMarks.test.ts.
 */

const VIEWER = "viewer";
const OTHER_VIEWER = "other-viewer";
const BOOK_1 = "210000000000001";
const BOOK_2 = "210000000000002";

type Reply = ApiResponse<string[]>;

function lentRequest(
  status = BorrowStatus.LENT,
  overrides: Partial<BorrowRequest> = {},
): BorrowRequest {
  return {
    requestId: "req-1",
    familyId: "fam-1",
    borrowerId: VIEWER,
    borrowerName: "我",
    ownerId: "lender",
    bookId: BOOK_1,
    bookTitle: "書一",
    bookAuthor: "",
    bookCoverUrl: "",
    status,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

function fakeClient() {
  const get = vi.fn<(userId: string) => Promise<Reply>>();
  const apiClient = { borrowedBooks: { get } } as unknown as ApiClient;
  return { get, apiClient };
}

/** Rerender props; the user and the client fall back to the ones `setup` started with. */
interface HookProps {
  borrowRequests: BorrowRequest[];
  userId?: string;
  apiClient?: ApiClient;
}

function setup(borrowRequests: BorrowRequest[] = []) {
  const { get, apiClient } = fakeClient();
  const mountedRef = { current: true };
  const passes: Array<Array<[string, string]>> = [];
  const initialProps: HookProps = { borrowRequests };
  const view = renderHook(
    (props: HookProps) => {
      const hook = useBorrowMarks({
        userId: VIEWER,
        apiClient,
        mountedRef,
        ...props,
      });
      passes.push([...hook.borrowMarks]);
      return hook;
    },
    { initialProps },
  );
  return {
    ...view,
    get,
    mountedRef,
    passes,
    marks: () => [...view.result.current.borrowMarks],
    // Awaited here, never handed to `.resolves`: act's thenable returns nothing from `then`.
    refresh: async () => {
      await act(() => view.result.current.refreshBorrowedBooks());
    },
  };
}

describe("useBorrowMarks", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("sends nothing and marks nothing until the first refresh", () => {
    const { get, marks } = setup();
    expect(get).not.toHaveBeenCalled();
    expect(marks()).toEqual([]);
  });

  it("marks the ids the server remembers for the viewer as borrowed", async () => {
    const { get, marks, refresh } = setup();
    get.mockResolvedValue({ data: [BOOK_1] });

    await refresh();

    expect(get.mock.calls).toEqual([[VIEWER]]);
    expect(marks()).toEqual([[BOOK_1, "borrowed"]]);
  });

  it("picks up a new id on a later refresh", async () => {
    const { get, marks, refresh } = setup();
    get.mockResolvedValueOnce({ data: [BOOK_1] });
    await refresh();
    get.mockResolvedValueOnce({ data: [BOOK_1, BOOK_2] });
    await refresh();

    expect(marks()).toEqual([
      [BOOK_1, "borrowed"],
      [BOOK_2, "borrowed"],
    ]);
  });

  it("drops the ids an empty reply no longer carries", async () => {
    const { get, marks, refresh } = setup();
    get.mockResolvedValueOnce({ data: [BOOK_1] });
    await refresh();
    expect(marks()).toEqual([[BOOK_1, "borrowed"]]);
    get.mockResolvedValueOnce({ data: [] });
    await refresh();

    expect(marks()).toEqual([]);
  });

  it.each<{ name: string; fail: () => Promise<Reply> }>([
    {
      name: "a 404 from an older server",
      fail: () =>
        Promise.resolve({ error: { code: "NOT_FOUND", message: "Not Found" } }),
    },
    {
      name: "a network failure",
      fail: () => Promise.reject(new TypeError("Failed to fetch")),
    },
  ])("keeps the previous ids and stays silent on $name", async ({ fail }) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { get, marks, refresh } = setup();
    get.mockResolvedValueOnce({ data: [BOOK_1] });
    await refresh();

    get.mockImplementationOnce(fail);
    await refresh();

    expect(get).toHaveBeenCalledTimes(2);
    expect(marks()).toEqual([[BOOK_1, "borrowed"]]);
    expect(warn).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });

  it("still marks the live requests when the very first read fails", async () => {
    const { get, marks, refresh } = setup([lentRequest()]);
    get.mockRejectedValue(new TypeError("Failed to fetch"));

    await refresh();

    expect(marks()).toEqual([[BOOK_1, "borrowing"]]);
  });

  it("follows a live loan from 借閱中 to 借閱過 without another read", async () => {
    const { get, marks, refresh, rerender } = setup([lentRequest()]);
    get.mockResolvedValue({ data: [BOOK_1] });
    await refresh();
    expect(marks()).toEqual([[BOOK_1, "borrowing"]]);

    rerender({ borrowRequests: [lentRequest(BorrowStatus.RETURNED)] });

    expect(marks()).toEqual([[BOOK_1, "borrowed"]]);
    expect(get).toHaveBeenCalledTimes(1);
  });

  it("returns the same map while its inputs are unchanged", async () => {
    const borrowRequests = [lentRequest()];
    const { result, rerender } = setup(borrowRequests);
    const first = result.current.borrowMarks;

    rerender({ borrowRequests });

    expect(result.current.borrowMarks).toBe(first);
  });

  it("sends nothing once the provider has unmounted", async () => {
    const { get, mountedRef, refresh } = setup();
    get.mockResolvedValue({ data: [BOOK_1] });
    mountedRef.current = false;

    await refresh();
    expect(get).not.toHaveBeenCalled();

    // Positive companion: the same call does send while mounted.
    mountedRef.current = true;
    await refresh();
    expect(get).toHaveBeenCalledTimes(1);
  });

  it("ignores a reply that lands after the provider has unmounted", async () => {
    let answer!: (reply: Reply) => void;
    const { get, marks, mountedRef, result } = setup();
    get.mockReturnValue(
      new Promise<Reply>((resolve) => {
        answer = resolve;
      }),
    );

    await act(async () => {
      const pending = result.current.refreshBorrowedBooks();
      mountedRef.current = false;
      answer({ data: [BOOK_1] });
      await pending;
    });

    expect(get).toHaveBeenCalledTimes(1);
    expect(marks()).toEqual([]);
  });

  describe("a loan whose record the server has trimmed", () => {
    const { LENT, RETURNED } = BorrowStatus;

    it.each([
      { name: "a returned loan", statuses: [RETURNED] },
      { name: "an active loan", statuses: [LENT] },
      { name: "a loan returned meanwhile", statuses: [LENT, RETURNED] },
    ])("stays 借閱過 after $name leaves the list", async ({ statuses }) => {
      const { get, marks, refresh, rerender } = setup();
      get.mockResolvedValue({ data: [] });
      await refresh();
      for (const status of statuses) {
        rerender({ borrowRequests: [lentRequest(status)] });
        expect(marks()).toEqual([
          [BOOK_1, status === LENT ? "borrowing" : "borrowed"],
        ]);
      }

      rerender({ borrowRequests: [] });

      expect(marks()).toEqual([[BOOK_1, "borrowed"]]);
      expect(get).toHaveBeenCalledTimes(1);
    });

    it.each<{ name: string; reply: () => Promise<Reply> }>([
      {
        name: "answers without it",
        reply: () => Promise.resolve({ data: [] }),
      },
      {
        name: "fails",
        reply: () => Promise.reject(new TypeError("Failed to fetch")),
      },
    ])(
      "stays 借閱過 when a later read of the remembered ids $name",
      async ({ reply }) => {
        const { get, marks, refresh, rerender } = setup([
          lentRequest(RETURNED),
        ]);
        rerender({ borrowRequests: [] });
        get.mockImplementation(reply);

        await refresh();

        expect(get).toHaveBeenCalledTimes(1);
        expect(marks()).toEqual([[BOOK_1, "borrowed"]]);
      },
    );

    it("goes back to 借閱中 when the viewer borrows the book again", () => {
      const { marks, rerender } = setup([lentRequest(RETURNED)]);
      rerender({ borrowRequests: [] });

      rerender({
        borrowRequests: [lentRequest(LENT, { requestId: "req-2" })],
      });

      expect(marks()).toEqual([[BOOK_1, "borrowing"]]);
    });

    it("keeps adding loans to the ones already seen", () => {
      const { marks, rerender } = setup([lentRequest(RETURNED)]);
      rerender({ borrowRequests: [lentRequest(LENT, { bookId: BOOK_2 })] });
      rerender({ borrowRequests: [] });

      expect(marks()).toEqual([
        [BOOK_1, "borrowed"],
        [BOOK_2, "borrowed"],
      ]);
    });

    it("never marks a book only another member borrowed", () => {
      const { marks, rerender } = setup([
        lentRequest(LENT, { borrowerId: OTHER_VIEWER, ownerId: VIEWER }),
        lentRequest(RETURNED, { borrowerId: OTHER_VIEWER, bookId: BOOK_2 }),
      ]);
      expect(marks()).toEqual([]);

      rerender({ borrowRequests: [] });

      expect(marks()).toEqual([]);
    });
  });

  describe("another account or server", () => {
    it.each<{ name: string; identity: () => Partial<HookProps> }>([
      { name: "user", identity: () => ({ userId: OTHER_VIEWER }) },
      {
        name: "API client",
        identity: () => ({ apiClient: fakeClient().apiClient }),
      },
    ])(
      "starts without any seen loan from the first render with a different $name, and after switching back",
      ({ identity }) => {
        const { marks, passes, rerender } = setup([lentRequest()]);
        rerender({ borrowRequests: [] });
        expect(marks()).toEqual([[BOOK_1, "borrowed"]]);

        passes.length = 0;
        rerender({ borrowRequests: [], ...identity() });
        rerender({ borrowRequests: [] });

        expect(passes.length).toBeGreaterThanOrEqual(2);
        expect(passes.flat()).toEqual([]);
        expect(marks()).toEqual([]);
      },
    );

    it("marks only the new user's loans while the list still holds the previous user's", () => {
      const previous = lentRequest();
      const own = lentRequest(BorrowStatus.RETURNED, {
        borrowerId: OTHER_VIEWER,
        bookId: BOOK_2,
      });
      const { marks, rerender } = setup([previous]);

      rerender({ userId: OTHER_VIEWER, borrowRequests: [previous, own] });
      expect(marks()).toEqual([[BOOK_2, "borrowed"]]);
      rerender({ userId: OTHER_VIEWER, borrowRequests: [] });

      expect(marks()).toEqual([[BOOK_2, "borrowed"]]);
    });
  });

  describe("render count", () => {
    it("adds one pass for a new loan and none for a new list of the same loans", () => {
      const { marks, passes, rerender } = setup();
      expect(passes).toHaveLength(1);

      passes.length = 0;
      rerender({ borrowRequests: [lentRequest()] });
      expect(passes).toHaveLength(2);

      passes.length = 0;
      rerender({ borrowRequests: [lentRequest()] });
      rerender({ borrowRequests: [lentRequest()] });
      expect(passes).toHaveLength(2);
      expect(marks()).toEqual([[BOOK_1, "borrowing"]]);
    });

    it("returns the same map while only seen loans are left and nothing changes", () => {
      const { result, rerender } = setup([lentRequest()]);
      const borrowRequests: BorrowRequest[] = [];
      rerender({ borrowRequests });
      const first = result.current.borrowMarks;
      expect([...first]).toEqual([[BOOK_1, "borrowed"]]);

      rerender({ borrowRequests });

      expect(result.current.borrowMarks).toBe(first);
    });
  });
});
