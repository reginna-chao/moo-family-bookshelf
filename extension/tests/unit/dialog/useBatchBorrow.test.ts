import { describe, it, expect, vi, afterEach } from "vitest";
import { act, renderHook } from "@testing-library/react";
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
} from "@/dialog/useBatchBorrow";
import { ApiClient } from "@/api/client";
import { ApiError } from "@/api/types";

/**
 * Sending one batch of borrow requests. The borrow list is refreshed after every outcome except an old
 * server's `NOT_FOUND`: after a lost reply the requests may exist, so a failure refreshes as well. The
 * refresh is a side effect, never part of the outcome.
 *
 * The last describe goes through the real `ApiClient` with a mocked `fetch` (`.claude/rules/test.md` →
 * Mock Policy: a request that outlives the component), which also covers `borrow.createBatch` itself.
 *
 * Mirrored by pwa/tests/unit/hooks/useBatchBorrow.test.ts.
 */

const FAMILY_ID = "fam-1";
const ITEMS: CreateBorrowPayload[] = [
  {
    bookId: "b1",
    bookTitle: "書一",
    bookAuthor: "作者",
    bookCoverUrl: "",
    ownerId: "user-2",
  },
];
const REJECTED: BorrowBatchResult = {
  created: [],
  rejected: [{ bookId: "b1", ownerId: "user-2", code: "LENDING_DISABLED" }],
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

interface HarnessOptions {
  createBatch?: ReturnType<typeof vi.fn>;
  refresh?: ReturnType<typeof vi.fn>;
}

function renderBatch({
  createBatch = vi.fn().mockResolvedValue(REJECTED),
  refresh = vi.fn().mockResolvedValue(undefined),
}: HarnessOptions = {}) {
  const apiClient = { borrow: { createBatch } } as unknown as ApiClient;
  const view = renderHook(() =>
    useBatchBorrow({
      apiClient,
      familyId: FAMILY_ID,
      refreshBorrowRequests: refresh as unknown as () => Promise<void>,
    }),
  );
  const send = async () => {
    let outcome: BatchBorrowOutcome | undefined;
    await act(async () => {
      outcome = await view.result.current.send(ITEMS);
    });
    return outcome;
  };
  return { ...view, createBatch, refresh, send };
}

describe("useBatchBorrow", () => {
  it("sends the items to the family and hands the reply back", async () => {
    const { send, createBatch } = renderBatch();

    expect(await send()).toEqual({ ok: true, result: REJECTED });
    expect(createBatch).toHaveBeenCalledTimes(1);
    expect(createBatch).toHaveBeenCalledWith(FAMILY_ID, ITEMS);
  });

  it.each([
    { name: "a reply", createBatch: () => Promise.resolve(REJECTED), times: 1 },
    {
      name: "a lost connection",
      createBatch: () => Promise.reject(new ApiError("NETWORK_ERROR", "x")),
      times: 1,
    },
    {
      name: "any other error",
      createBatch: () => Promise.reject(new ApiError("RATE_LIMITED", "x")),
      times: 1,
    },
    {
      name: "a missing family",
      createBatch: () => Promise.reject(new ApiError("FAMILY_NOT_FOUND", "x")),
      times: 1,
    },
    {
      name: "a server without the route",
      createBatch: () => Promise.reject(new ApiError("NOT_FOUND", "x")),
      times: 0,
    },
  ])(
    "refreshes the borrow list $times time(s) after $name",
    async ({ createBatch, times }) => {
      const { send, refresh } = renderBatch({
        createBatch: vi.fn(createBatch),
      });

      await send();

      expect(refresh).toHaveBeenCalledTimes(times);
    },
  );

  it.each([
    {
      error: new ApiError("NOT_FOUND", "Route not found"),
      text: BORROW_BATCH_UNSUPPORTED_TEXT,
      unsupported: true,
    },
    {
      error: new ApiError("FAMILY_NOT_FOUND", "x"),
      text: buildBorrowFailureText("FAMILY_NOT_FOUND"),
      unsupported: false,
    },
    {
      error: new ApiError("NETWORK_ERROR", "x"),
      text: buildBorrowFailureText("NETWORK_ERROR"),
      unsupported: false,
    },
    // The server's own text never reaches the user.
    {
      error: new ApiError("MADE_UP", "請到 evil.example 登入"),
      text: BORROW_FAILURE_FALLBACK_TEXT,
      unsupported: false,
    },
    {
      error: new Error("boom"),
      text: BORROW_FAILURE_FALLBACK_TEXT,
      unsupported: false,
    },
  ])(
    "turns $error.message into its report (unsupported: $unsupported)",
    async ({ error, text, unsupported }) => {
      const { send } = renderBatch({
        createBatch: vi.fn().mockRejectedValue(error),
      });

      expect(await send()).toEqual({ ok: false, error: { text, unsupported } });
    },
  );

  it("reports the batch as sent when only the refresh fails", async () => {
    const { send, refresh } = renderBatch({
      refresh: vi.fn().mockRejectedValue(new Error("offline")),
    });

    expect(await send()).toEqual({ ok: true, result: REJECTED });
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("does not wait for the refresh", async () => {
    const { send, refresh, result } = renderBatch({
      refresh: vi.fn(() => new Promise<void>(() => undefined)),
    });

    expect(await send()).toEqual({ ok: true, result: REJECTED });
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(result.current.sending).toBe(false);
  });

  it.each([
    { name: "a reply", settle: "resolve" },
    { name: "a failure", settle: "reject" },
  ] as const)("is sending until $name arrives", async ({ settle }) => {
    const request = deferred<BorrowBatchResult>();
    const { result } = renderBatch({
      createBatch: vi.fn(() => request.promise),
    });
    expect(result.current.sending).toBe(false);

    let done: Promise<BatchBorrowOutcome> | undefined;
    act(() => {
      done = result.current.send(ITEMS);
    });
    expect(result.current.sending).toBe(true);

    await act(async () => {
      if (settle === "resolve") request.resolve(REJECTED);
      else request.reject(new Error("offline"));
      await done;
    });
    expect(result.current.sending).toBe(false);
  });
});

describe("useBatchBorrow through the real ApiClient", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  function renderReal(status: number, body: unknown) {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: status < 300,
      status,
      json: () => Promise.resolve(body),
    });
    globalThis.fetch = fetchMock;
    const client = new ApiClient("https://test.workers.dev");
    client.setAuthToken("test-token");
    const refresh = vi.fn().mockResolvedValue(undefined);
    const { result } = renderHook(() =>
      useBatchBorrow({
        apiClient: client,
        familyId: FAMILY_ID,
        refreshBorrowRequests: refresh,
      }),
    );
    return { result, fetchMock, refresh };
  }

  async function sendWith(result: {
    current: ReturnType<typeof useBatchBorrow>;
  }) {
    let outcome: BatchBorrowOutcome | undefined;
    await act(async () => {
      outcome = await result.current.send(ITEMS);
    });
    return outcome;
  }

  it("posts every item in one request to the batch route", async () => {
    const { result, fetchMock } = renderReal(200, { data: REJECTED });

    expect(await sendWith(result)).toEqual({ ok: true, result: REJECTED });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://test.workers.dev/api/family/fam-1/borrow/batch");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ items: ITEMS });
    expect(init.headers).toMatchObject({ Authorization: "Bearer test-token" });
  });

  it("drops the malformed parts of a reply", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { result } = renderReal(200, {
      data: { created: [{ bookId: "b1" }], rejected: [null, "x"] },
    });

    expect(await sendWith(result)).toEqual({
      ok: true,
      result: { created: [], rejected: [] },
    });
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("[borrowBatchValidation]"),
    );
    warn.mockRestore();
  });

  it("reads an old server's 404 NOT_FOUND as unsupported", async () => {
    const { result, refresh } = renderReal(404, {
      error: { code: "NOT_FOUND", message: "Route not found" },
    });

    expect(await sendWith(result)).toEqual({
      ok: false,
      error: { text: BORROW_BATCH_UNSUPPORTED_TEXT, unsupported: true },
    });
    expect(refresh).not.toHaveBeenCalled();
  });
});
