import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { ApiTransport, type GetOptions } from "@/api/transport";

/**
 * ApiTransport (PWA): GET sharing and the `fresh` GET.
 *
 * Concurrent plain GETs to one URL share a single request. A `fresh` GET (`{ fresh: true }`: the
 * public-shelf list, the notification-tap refresh of the borrow list) never takes the answer of a GET
 * that started before it: when one is in flight it waits for that one to settle — its result, an error envelope or a
 * rejection all ignored — then sends its own and registers it, so a plain GET started after it
 * shares the new request. Two fresh GETs waiting on the same old request end up sharing one new
 * request (the second finds the first's registration). An entry is removed only by the request
 * that registered it: an older request finishing late (here: one that ran a 401 refresh, which
 * clears the map) must not drop a newer registration. Only `fresh === true` counts — an event
 * object passed by a careless `onClick={refresh}` is a plain GET.
 *
 * `fetch` is the only mock; each held response is settled by hand, and `flush()` (one macrotask)
 * lets every pending continuation run before the fetch count is read.
 */

const BASE = "https://api.example.com";
const PATH = "/api/family/fam-1/borrow";
const FULL_URL = `${BASE}${PATH}`;
const OLD_TOKEN = "1".repeat(64);
const NEW_TOKEN = "2".repeat(64);

const mockFetch = vi.fn();

function jsonResponse(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
  };
}

/** Holds the next fetch; `answer` settles it with a JSON body. */
function holdFetch() {
  const held: {
    answer: (body: unknown, status?: number) => void;
    fail: (err: Error) => void;
  } = { answer: () => {}, fail: () => {} };
  mockFetch.mockImplementationOnce(
    () =>
      new Promise((resolve, reject) => {
        held.answer = (body, status = 200) =>
          resolve(jsonResponse(body, status));
        held.fail = reject;
      }),
  );
  return held;
}

function flush(): Promise<void> {
  return new Promise((r) => setTimeout(r, 0));
}

function authHeader(call: number): string | undefined {
  const init = mockFetch.mock.calls[call][1] as {
    headers: Record<string, string>;
  };
  return init.headers["Authorization"];
}

let transport: ApiTransport;

function get(opts?: GetOptions) {
  return transport.request<string>(PATH, undefined, false, opts);
}

beforeEach(() => {
  vi.stubGlobal("fetch", mockFetch);
  transport = new ApiTransport(() => BASE);
  transport.setAuthToken(OLD_TOKEN);
});

afterEach(() => {
  mockFetch.mockReset();
  vi.unstubAllGlobals();
});

describe("ApiTransport GET sharing", () => {
  it("shares one fetch between two concurrent plain GETs", async () => {
    const first = holdFetch();

    const a = get();
    const b = get();
    await flush();
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(mockFetch.mock.calls[0][0]).toBe(FULL_URL);

    first.answer({ data: "one" });
    await expect(a).resolves.toEqual({ data: "one" });
    await expect(b).resolves.toEqual({ data: "one" });
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it("sends a single fetch for a fresh GET with nothing in flight", async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse({ data: "new" }));

    await expect(get({ fresh: true })).resolves.toEqual({ data: "new" });
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it("makes a fresh GET wait for the in-flight one, then answers it with a new fetch", async () => {
    const first = holdFetch();
    const second = holdFetch();

    const a = get();
    const fresh = get({ fresh: true });
    await flush();
    expect(mockFetch).toHaveBeenCalledTimes(1);

    first.answer({ data: "old" });
    await expect(a).resolves.toEqual({ data: "old" });
    await flush();
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(mockFetch.mock.calls[1][0]).toBe(FULL_URL);

    second.answer({ data: "new" });
    await expect(fresh).resolves.toEqual({ data: "new" });
  });

  it("lets a plain GET started after the fresh one share the fresh request", async () => {
    const first = holdFetch();
    const second = holdFetch();
    const a = get();
    const fresh = get({ fresh: true });
    first.answer({ data: "old" });
    await a;
    await flush();
    expect(mockFetch).toHaveBeenCalledTimes(2);

    const later = get();
    await flush();
    expect(mockFetch).toHaveBeenCalledTimes(2);

    second.answer({ data: "new" });
    await expect(fresh).resolves.toEqual({ data: "new" });
    await expect(later).resolves.toEqual({ data: "new" });
  });

  it("lets two fresh GETs waiting on the same request share one new fetch", async () => {
    const first = holdFetch();
    const second = holdFetch();
    const a = get();
    const freshOne = get({ fresh: true });
    const freshTwo = get({ fresh: true });

    first.answer({ data: "old" });
    await a;
    await flush();
    expect(mockFetch).toHaveBeenCalledTimes(2);

    second.answer({ data: "new" });
    await expect(freshOne).resolves.toEqual({ data: "new" });
    await expect(freshTwo).resolves.toEqual({ data: "new" });
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it("sends the fresh GET after the in-flight one ends in a network error", async () => {
    const first = holdFetch();
    mockFetch.mockResolvedValueOnce(jsonResponse({ data: "new" }));
    const a = get();
    const fresh = get({ fresh: true });

    first.fail(new TypeError("offline"));

    await expect(a).resolves.toEqual({
      error: { code: "NETWORK_ERROR", message: "offline" },
    });
    await expect(fresh).resolves.toEqual({ data: "new" });
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it("sends the fresh GET after the in-flight one rejects", async () => {
    // A `headers` getter that throws makes the in-flight request reject before its fetch.
    const throwingInit = {
      get headers(): HeadersInit {
        throw new Error("bad init");
      },
    } as RequestInit;
    mockFetch.mockResolvedValueOnce(jsonResponse({ data: "new" }));

    const a = transport.request<string>(PATH, throwingInit);
    const fresh = get({ fresh: true });

    await expect(a).rejects.toThrow("bad init");
    await expect(fresh).resolves.toEqual({ data: "new" });
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it("refreshes the token and retries once when the fresh request gets a 401", async () => {
    const refresher = vi.fn(() => Promise.resolve(NEW_TOKEN));
    transport.setTokenRefresher(refresher);
    const first = holdFetch();
    mockFetch
      .mockResolvedValueOnce(
        jsonResponse({ error: { code: "UNAUTHORIZED", message: "x" } }, 401),
      )
      .mockResolvedValueOnce(jsonResponse({ data: "new" }));
    const a = get();
    const fresh = get({ fresh: true });

    first.answer({ data: "old" });

    await expect(a).resolves.toEqual({ data: "old" });
    await expect(fresh).resolves.toEqual({ data: "new" });
    expect(refresher).toHaveBeenCalledTimes(1);
    expect(mockFetch).toHaveBeenCalledTimes(3);
    expect(authHeader(1)).toBe(`Bearer ${OLD_TOKEN}`);
    expect(authHeader(2)).toBe(`Bearer ${NEW_TOKEN}`);
  });

  it("never drops a newer registration when an older request finishes later", async () => {
    // The older GET's 401 clears the map while its refresh is held, so the fresh GET registers at once.
    let grant!: (token: string) => void;
    transport.setTokenRefresher(
      () => new Promise<string | null>((r) => (grant = r)),
    );
    mockFetch.mockResolvedValueOnce(
      jsonResponse({ error: { code: "UNAUTHORIZED", message: "x" } }, 401),
    );
    const older = get();
    await flush();
    const freshFetch = holdFetch();
    const fresh = get({ fresh: true });
    await flush();
    expect(mockFetch).toHaveBeenCalledTimes(2);

    mockFetch.mockResolvedValueOnce(jsonResponse({ data: "retried" }));
    grant(NEW_TOKEN);
    await expect(older).resolves.toEqual({ data: "retried" });
    expect(mockFetch).toHaveBeenCalledTimes(3);

    const later = get();
    await flush();
    expect(mockFetch).toHaveBeenCalledTimes(3);
    freshFetch.answer({ data: "new" });
    await expect(fresh).resolves.toEqual({ data: "new" });
    await expect(later).resolves.toEqual({ data: "new" });
  });

  it.each<[string, unknown]>([
    ["an event object", new Event("click")],
    ['{ fresh: "true" }', { fresh: "true" }],
    ["{ fresh: 1 }", { fresh: 1 }],
    ["{}", {}],
  ])(
    "treats %s as a plain GET that shares the in-flight one",
    async (_label, opts) => {
      const first = holdFetch();
      const a = get();
      const other = get(opts as GetOptions);
      await flush();

      first.answer({ data: "one" });
      await expect(a).resolves.toEqual({ data: "one" });
      await expect(other).resolves.toEqual({ data: "one" });
      expect(mockFetch).toHaveBeenCalledTimes(1);
    },
  );
});
