import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import browser from "webextension-polyfill";
import { ApiTransport, type GetOptions } from "@/api/transport";
import {
  API_ENDPOINT_KEY,
  AUTH_TOKEN_KEY,
  FAMILY_ID_KEY,
  USER_ID_KEY,
} from "@/constants";
import {
  callsTo,
  drain,
  fakeNetwork,
  held,
  ok,
  refused,
  type Call,
  type Reply,
} from "../../helpers/fakeNetwork";

/**
 * ApiTransport (Extension): GET sharing and the `fresh` GET. PWA counterpart:
 * `pwa/tests/unit/api/transport.test.ts`.
 *
 * Concurrent plain GETs to one URL share a single request. A `fresh` GET (the public-shelf list) never
 * takes the answer of a GET that started before it: it waits for that one to settle, its result
 * ignored, then sends its own, which GETs started later may share.
 *
 * Only the Extension's client can change servers, which gives the fresh GET a case of its own: by the
 * time it may send, the client can be on another server. The URL it was called with belongs to a server
 * the client left, and the new one was never asked, so nothing is sent to either.
 *
 * `fetch` is faked and storage is the shared mock from `tests/setup.ts`; the refresh behind the 401 case
 * is the real one. `drain()` lets everything that is not held run before requests are counted.
 */

const SERVER = "https://old.example";
const NEW_SERVER = "https://new.example";
const USER = "1".repeat(64);
const PATH = `/api/user/${USER}/public-shelf`;
const REFRESH_PATH = "/api/auth/refresh";
const TOKEN = "a".repeat(64);
const NEW_TOKEN = "b".repeat(64);

describe("ApiTransport GET sharing", () => {
  const originalFetch = globalThis.fetch;
  let transport: ApiTransport;
  let calls: Call[];
  /** The answers to the GETs of `PATH`, in the order they are sent. */
  let answers: ReturnType<typeof held<Reply>>[];
  let refresh: ReturnType<typeof held<Reply>>;

  const get = (opts?: GetOptions) =>
    transport.request<string>(PATH, undefined, false, opts);
  const gets = () => calls.filter((c) => c.path === PATH);

  beforeEach(async () => {
    await browser.storage.local.clear();
    answers = [held(), held(), held()];
    refresh = held();
    let sent = 0;
    calls = fakeNetwork((call) =>
      call.path === REFRESH_PATH ? refresh.promise : answers[sent++]?.promise,
    );
    transport = new ApiTransport(SERVER, {
      onFamilyRemoved: () => null,
      onReauthRequired: () => null,
    });
    transport.setAuthToken(TOKEN);
  });

  afterEach(async () => {
    globalThis.fetch = originalFetch;
    await browser.storage.local.clear();
    vi.clearAllMocks();
  });

  it("shares one request between two plain GETs", async () => {
    const both = Promise.all([get(), get()]);
    await drain();
    answers[0].release(ok("one"));

    expect(await both).toEqual([{ data: "one" }, { data: "one" }]);
    expect(gets()).toHaveLength(1);
  });

  it("sends a fresh GET at once when nothing is in flight", async () => {
    answers[0].release(ok("new"));

    expect(await get({ fresh: true })).toEqual({ data: "new" });
    expect(gets()).toHaveLength(1);
  });

  it("has a fresh GET wait for the older one, then send its own, which a plain GET shares", async () => {
    const older = get();
    const fresh = get({ fresh: true });
    await drain();
    expect(gets()).toHaveLength(1);

    answers[0].release(ok("old"));
    expect(await older).toEqual({ data: "old" });
    await drain();
    expect(gets()).toHaveLength(2);
    const later = get();
    await drain();
    answers[1].release(ok("new"));

    expect(await fresh).toEqual({ data: "new" });
    expect(await later).toEqual({ data: "new" });
    expect(gets()).toHaveLength(2);
  });

  it("has two waiting fresh GETs share one new request", async () => {
    const older = get();
    const both = Promise.all([get({ fresh: true }), get({ fresh: true })]);
    answers[0].release(ok("old"));
    await older;
    await drain();
    expect(gets()).toHaveLength(2);

    answers[1].release(ok("new"));

    expect(await both).toEqual([{ data: "new" }, { data: "new" }]);
    expect(gets()).toHaveLength(2);
  });

  it("sends the fresh GET after the older one ended in an error", async () => {
    const older = get();
    const fresh = get({ fresh: true });
    answers[1].release(ok("new"));

    answers[0].release(refused(500, "INTERNAL_ERROR"));

    expect((await older).error?.code).toBe("INTERNAL_ERROR");
    expect(await fresh).toEqual({ data: "new" });
  });

  it("sends the fresh GET after the older one rejected", async () => {
    // A `headers` getter that throws makes the older request reject before its fetch.
    const throwingInit = {
      get headers(): HeadersInit {
        throw new Error("bad init");
      },
    } as RequestInit;
    answers[0].release(ok("new"));

    const older = transport.request<string>(PATH, throwingInit);
    const fresh = get({ fresh: true });

    await expect(older).rejects.toThrow("bad init");
    expect(await fresh).toEqual({ data: "new" });
    expect(gets()).toHaveLength(1);
  });

  it("keeps the newer request shared when one that ran into a 401 ends later", async () => {
    await browser.storage.local.set({
      [USER_ID_KEY]: USER,
      [FAMILY_ID_KEY]: "fam-1",
      [AUTH_TOKEN_KEY]: TOKEN,
      [API_ENDPOINT_KEY]: SERVER,
    });
    const older = get();
    answers[0].release(refused(401, "UNAUTHORIZED"));
    await drain();
    expect(calls.map((c) => c.path)).toEqual([PATH, REFRESH_PATH]);
    // The 401 made room, so this one does not wait for the refresh.
    const newer = get({ fresh: true });
    await drain();
    expect(gets()).toHaveLength(2);

    refresh.release(ok({ token: NEW_TOKEN, expiresAt: 9_999_999_999_999 }));
    answers[2].release(ok("retried"));
    expect(await older).toEqual({ data: "retried" });
    expect(gets()).toHaveLength(3);

    const later = get();
    await drain();
    expect(gets()).toHaveLength(3);
    answers[1].release(ok("new"));
    expect(await newer).toEqual({ data: "new" });
    expect(await later).toEqual({ data: "new" });
  });

  it("sends a waiting fresh GET to no server once the client moved, and the next call to the new one", async () => {
    const older = get();
    const waiting = Promise.all([get({ fresh: true }), get({ fresh: true })]);
    await drain();
    transport.setEndpoint(NEW_SERVER);
    transport.setAuthToken(NEW_TOKEN);

    answers[0].release(ok("old"));

    expect(await older).toEqual({ data: "old" });
    await drain();
    expect(calls).toHaveLength(1);
    expect(callsTo(calls, SERVER)).toHaveLength(1);
    for (const reply of await waiting) {
      expect(reply.data).toBeUndefined();
      expect(reply.error?.code).toBe("NETWORK_ERROR");
    }

    answers[1].release(ok("from the new server"));
    expect(await get({ fresh: true })).toEqual({ data: "from the new server" });
    expect(calls).toHaveLength(2);
    expect(callsTo(calls, NEW_SERVER)).toHaveLength(1);
    expect(callsTo(calls, NEW_SERVER)[0].token).toBe(NEW_TOKEN);
  });
});
