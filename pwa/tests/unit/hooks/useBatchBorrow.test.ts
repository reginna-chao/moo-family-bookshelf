import { describe, it, expect, vi, afterEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { BORROW_BATCH_UNSUPPORTED_TEXT } from "moo-family-bookshelf-shared/borrow/batchMessages";
import {
  BORROW_FAILURE_FALLBACK_TEXT,
  buildBorrowFailureText,
} from "moo-family-bookshelf-shared/borrow/messages";
import type {
  BorrowBatchResult,
  CreateBorrowPayload,
} from "moo-family-bookshelf-shared/borrow/types";
import {
  useBatchBorrow,
  type BatchBorrowOutcome,
} from "@/hooks/useBatchBorrow";
import {
  ApiClient,
  ApiError,
  BorrowStatus,
  type BorrowRequest,
} from "@/api/client";

/**
 * Sending one batch of borrow requests, and which outcomes re-read the borrow list.
 *
 * Refresh rule: the server may have stored the requests even when the reply was lost, so every
 * outcome re-reads the list except `NOT_FOUND` — a server without the batch route, which stored
 * nothing. The refresh is a side errand: `send` neither waits for it nor reports its failure.
 *
 * The failure sentences come from the shared builders; their literals are pinned in the Extension
 * suite (`extension/tests/unit/borrowMessages.test.ts` and its `batchMessages` namesake).
 *
 * The last block goes through the real `ApiClient` with a mocked `fetch`, because the URL, the token
 * and the check of the reply are decided there.
 *
 * Mirrors extension/tests/unit/dialog/useBatchBorrow.test.ts.
 */

const FAMILY_ID = "fam-1";
const ENDPOINT = "https://api.example.com";

const ITEMS: CreateBorrowPayload[] = ["b1", "b2"].map((bookId) => ({
  bookId,
  bookTitle: `書 ${bookId}`,
  bookAuthor: "作者",
  bookCoverUrl: "",
  ownerId: "user-alice",
}));

function borrowRequest(bookId: string): BorrowRequest {
  return {
    requestId: `req-${bookId}`,
    familyId: FAMILY_ID,
    borrowerId: "user-self",
    borrowerName: "我",
    ownerId: "user-alice",
    bookId,
    bookTitle: `書 ${bookId}`,
    bookAuthor: "作者",
    bookCoverUrl: "",
    status: BorrowStatus.PENDING,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

const ALL_CREATED: BorrowBatchResult = {
  created: [borrowRequest("b1"), borrowRequest("b2")],
  rejected: [],
};
const NONE_CREATED: BorrowBatchResult = {
  created: [],
  rejected: [
    { bookId: "b1", ownerId: "user-alice", code: "LENDING_DISABLED" },
    { bookId: "b2", ownerId: "user-alice", code: "DUPLICATE_REQUEST" },
  ],
};

function clientWith(createBatch: ReturnType<typeof vi.fn>): ApiClient {
  return { borrow: { createBatch } } as unknown as ApiClient;
}

function renderBatchBorrow(
  apiClient: ApiClient,
  refreshBorrowRequests = vi.fn().mockResolvedValue(undefined),
) {
  const { result } = renderHook(() =>
    useBatchBorrow({ apiClient, familyId: FAMILY_ID, refreshBorrowRequests }),
  );
  /** Resolves with the outcome; fails the test if `send` rejects. */
  const send = async (): Promise<BatchBorrowOutcome> => {
    let outcome: BatchBorrowOutcome | undefined;
    await act(async () => {
      outcome = await result.current.send(ITEMS);
    });
    if (!outcome) throw new Error("send did not settle");
    return outcome;
  };
  return { result, send, refreshBorrowRequests };
}

describe("useBatchBorrow", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each([
    { name: "every request was created", reply: ALL_CREATED },
    { name: "none was", reply: NONE_CREATED },
  ])(
    "hands the reply back and re-reads the borrow list when $name",
    async ({ reply }) => {
      const createBatch = vi.fn().mockResolvedValue(reply);
      const { send, refreshBorrowRequests } = renderBatchBorrow(
        clientWith(createBatch),
      );

      expect(await send()).toEqual({ ok: true, result: reply });
      expect(createBatch).toHaveBeenCalledTimes(1);
      expect(createBatch).toHaveBeenCalledWith(FAMILY_ID, ITEMS);
      expect(refreshBorrowRequests).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    {
      name: "a lost connection",
      error: new TypeError("Failed to fetch"),
      text: BORROW_FAILURE_FALLBACK_TEXT,
    },
    {
      name: "a NETWORK_ERROR",
      error: new ApiError("NETWORK_ERROR", "offline"),
      text: buildBorrowFailureText("NETWORK_ERROR"),
    },
    {
      name: "a RATE_LIMITED",
      error: new ApiError("RATE_LIMITED", "slow down"),
      text: buildBorrowFailureText("RATE_LIMITED"),
    },
    {
      // Not the missing route: the family itself is gone.
      name: "a FAMILY_NOT_FOUND",
      error: new ApiError("FAMILY_NOT_FOUND", "gone"),
      text: buildBorrowFailureText("FAMILY_NOT_FOUND"),
    },
  ])(
    "reports $name as worth another try, and still re-reads the borrow list",
    async ({ error, text }) => {
      const { send, refreshBorrowRequests } = renderBatchBorrow(
        clientWith(vi.fn().mockRejectedValue(error)),
      );

      expect(await send()).toEqual({
        ok: false,
        error: { text, unsupported: false },
      });
      expect(refreshBorrowRequests).toHaveBeenCalledTimes(1);
    },
  );

  it("reports a server without the batch route as unsupported, and reads nothing", async () => {
    const { send, refreshBorrowRequests } = renderBatchBorrow(
      clientWith(
        vi.fn().mockRejectedValue(new ApiError("NOT_FOUND", "no such route")),
      ),
    );

    expect(await send()).toEqual({
      ok: false,
      error: { text: BORROW_BATCH_UNSUPPORTED_TEXT, unsupported: true },
    });
    expect(refreshBorrowRequests).not.toHaveBeenCalled();
  });

  it("does not turn a failed refresh into a borrow failure", async () => {
    const { send, refreshBorrowRequests } = renderBatchBorrow(
      clientWith(vi.fn().mockResolvedValue(ALL_CREATED)),
      vi.fn().mockRejectedValue(new Error("list fetch failed")),
    );

    expect(await send()).toEqual({ ok: true, result: ALL_CREATED });
    expect(refreshBorrowRequests).toHaveBeenCalledTimes(1);
  });

  it("settles, and is ready for another send, while the refresh is still running", async () => {
    const { result, send } = renderBatchBorrow(
      clientWith(vi.fn().mockResolvedValue(ALL_CREATED)),
      vi.fn(() => new Promise<undefined>(() => {})),
    );

    expect(await send()).toEqual({ ok: true, result: ALL_CREATED });
    expect(result.current.sending).toBe(false);
  });

  it.each([
    { name: "succeeds", fails: false },
    { name: "fails", fails: true },
  ])("is sending until the request $name", async ({ fails }) => {
    let settle: () => void = () => {};
    const createBatch = vi.fn(
      () =>
        new Promise<BorrowBatchResult>((resolve, reject) => {
          settle = () =>
            fails ? reject(new Error("boom")) : resolve(ALL_CREATED);
        }),
    );
    const { result } = renderBatchBorrow(clientWith(createBatch));
    expect(result.current.sending).toBe(false);

    act(() => void result.current.send(ITEMS));
    expect(result.current.sending).toBe(true);

    await act(async () => settle());
    expect(result.current.sending).toBe(false);
  });

  describe("through the real ApiClient", () => {
    function stubFetch(status: number, body: unknown) {
      const fetchMock = vi.fn().mockResolvedValue({
        ok: status < 300,
        status,
        json: () => Promise.resolve(body),
      });
      vi.stubGlobal("fetch", fetchMock);
      const client = new ApiClient(ENDPOINT);
      client.setAuthToken("test-token");
      return { fetchMock, client };
    }

    it("posts every book in one request to the batch route", async () => {
      const { fetchMock, client } = stubFetch(200, { data: ALL_CREATED });
      const { send } = renderBatchBorrow(client);

      expect(await send()).toEqual({ ok: true, result: ALL_CREATED });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe(`${ENDPOINT}/api/family/${FAMILY_ID}/borrow/batch`);
      expect(init.method).toBe("POST");
      expect(init.headers["Authorization"]).toBe("Bearer test-token");
      expect(JSON.parse(init.body)).toEqual({ items: ITEMS });
    });

    it("takes the 404 of a server without the route as unsupported", async () => {
      const { client } = stubFetch(404, {
        error: { code: "NOT_FOUND", message: "Not found" },
      });
      const { send } = renderBatchBorrow(client);

      expect(await send()).toMatchObject({
        ok: false,
        error: { unsupported: true },
      });
    });

    it("keeps only the usable entries of a malformed reply", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const { client } = stubFetch(200, {
        data: {
          created: [borrowRequest("b1"), "junk"],
          rejected: [{ bookId: "b2", ownerId: 7, code: "RATE_LIMITED" }, null],
        },
      });
      const { send } = renderBatchBorrow(client);

      expect(await send()).toEqual({
        ok: true,
        result: {
          created: [borrowRequest("b1")],
          rejected: [{ bookId: "b2", ownerId: "", code: "RATE_LIMITED" }],
        },
      });
      expect(warn).toHaveBeenCalled();
    });
  });
});
