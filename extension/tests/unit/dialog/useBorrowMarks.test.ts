import { describe, it, expect, vi, afterEach } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useBorrowMarks } from "@/dialog/useBorrowMarks";
import { BorrowStatus } from "@/api/client";
import type { ApiClient, ApiResponse, BorrowRequest } from "@/api/client";

/**
 * useBorrowMarks: the ids the server remembers, merged with the viewer's live borrow requests. The
 * hook sends nothing by itself; the family data provider calls `refreshBorrowedBooks` with its initial
 * load, which the family-shelf `borrowed` component suite proves. A failed read is silent and keeps
 * the previous ids: a server older than the route answers 404. Same cases in both apps:
 * extension/tests/unit/dialog/useBorrowMarks.test.ts and pwa/tests/unit/hooks/useBorrowMarks.test.ts.
 */

const VIEWER = "viewer";
const BOOK_1 = "210000000000001";
const BOOK_2 = "210000000000002";

type Reply = ApiResponse<string[]>;

function lentRequest(status = BorrowStatus.LENT): BorrowRequest {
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
  };
}

function setup(borrowRequests: BorrowRequest[] = []) {
  const get = vi.fn<(userId: string) => Promise<Reply>>();
  const apiClient = { borrowedBooks: { get } } as unknown as ApiClient;
  const mountedRef = { current: true };
  const view = renderHook(
    (props: { borrowRequests: BorrowRequest[] }) =>
      useBorrowMarks({ userId: VIEWER, apiClient, mountedRef, ...props }),
    { initialProps: { borrowRequests } },
  );
  return {
    ...view,
    get,
    mountedRef,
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
});
