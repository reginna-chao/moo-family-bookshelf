import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { ApiClient, ApiError } from "@/api/client";
import { namespacedKey, USER_ID_KEY } from "@/hooks/authStorage";
import { disableDevicePush } from "@/hooks/disableDevicePush";
import { useBorrowNotifications } from "@/hooks/useBorrowNotifications";
import { usePushResync } from "@/hooks/usePushResync";
import { ENABLE_FAILED } from "@/utils/borrowNotificationMessages";
import { hasPushRegistrations } from "@/utils/pendingPushRegistration";
import { hasPushRemoval } from "@/utils/pendingPushRemoval";
import {
  clearPushMarker,
  readPushMarker,
  writePushMarker,
} from "@/utils/pushMarker";
import {
  installFakePush,
  makeSubscription,
  makeVapidKey,
  type FakePush,
} from "../../helpers/fakePush";

/**
 * Push registrations of one tab (PWA) go out one after another: what the SERVER finally holds.
 *
 * The server keeps the login of the last `push.register` it applied for an endpoint and delivers
 * only while that login is valid. So a resync (`usePushResync`) waits, at most 10 s, for this
 * user's registrations still running in this tab — an earlier login's resync, or the 借閱通知
 * switch's enable — and then re-checks, before sending its own.
 *
 * The server here holds one subscription with the login of the PUT it applied last. A PUT carries
 * the login current when it was SENT and stays unanswered until the case answers it (applied) or
 * fails it (not applied); a removal empties the server. `sent` lists every request in order. Both
 * hooks share one client whose token changes under them, as in the app.
 *
 * - Login A's PUT running when the login becomes B: B's goes out only once A's settled, either way,
 *   exactly once; server and marker end on B. The "newest first" cases answer whatever is running in
 *   reverse order, so without the wait they go red on what the server holds, not on a call count.
 * - Enable's PUT running with a resync waiting: a success turns the switch on, then the resync adds
 *   the current login (its own failure costs nothing: on, still marked, no login tag). A failure
 *   leaves nothing on the device, in the marker or on the server, and the resync sends nothing —
 *   even when the browser never answers the `unsubscribe()`, which nothing waits for.
 * - The 10 s limit: no PUT and the marker untouched; the next session start registers.
 * - Each check after the wait blocks the PUT by itself. The control is the A → B case.
 * - A disable while an enable's PUT runs (the settings page was left and reopened) sends its
 *   removal only after that PUT. The disable / resync pairs are in
 *   disableDevicePush.resyncOrder.test.ts; a resync with nothing running is in
 *   usePushResync.test.ts.
 *
 * Fake timers throughout (no RTL waiters). `afterEach` settles whatever a case left unanswered,
 * then proves no registration, removal or timer is left for the next one.
 */

const USER = "a".repeat(64);
const OTHER = "b".repeat(64);
const KEY = makeVapidKey(1);
const ENDPOINT = "https://push.example/current";
const HOST_B = "https://api-b.example.com";
const LOGIN_A = "a1".repeat(32);
const LOGIN_B = "b2".repeat(32);
const LOGIN_C = "c3".repeat(32);
const TAG_B = LOGIN_B.slice(0, 16);
const WAIT_MS = 10_000;
const MARKER_KEY = namespacedKey(USER, "pushEndpoint");
const PUT_A = `PUT ${LOGIN_A}`;
const PUT_B = `PUT ${LOGIN_B}`;
const PUT_C = `PUT ${LOGIN_C}`;
const REMOVE = "REMOVE";

/** A PUT waiting for the server; once one of the two has run, neither does anything. */
interface HeldPut {
  answer: () => void;
  fail: () => void;
}

/** The login on the client right now; a PUT carries it. */
let login = LOGIN_A;
let sent: string[] = [];
let puts: HeldPut[] = [];
/** What the server holds: the endpoint, and the login of the PUT applied last. */
let held: { endpoint: string; login: string } | null = null;
let fake: FakePush | null = null;
const settlers: (() => void)[] = [];
const hooks: { unmount: () => void }[] = [];

const remove = vi.fn();
const apiClient = {
  push: {
    getConfig: async () => ({ vapidPublicKey: KEY }),
    register: (_u: string, { endpoint }: { endpoint: string }) => {
      const carried = login;
      sent.push(`PUT ${carried}`);
      return new Promise<void>((resolve, reject) => {
        let settled = false;
        /** Runs `step` for the first answer only, so a PUT is never applied twice. */
        const once = (step: () => void) => () => {
          if (!settled) step();
          settled = true;
        };
        puts.push({
          answer: once(() => {
            held = { endpoint, login: carried };
            resolve();
          }),
          fail: once(() => reject(new ApiError("INTERNAL_ERROR", "boom"))),
        });
      });
    },
    remove,
  },
  // No apiHost is stored, so the session is on the default server (`sessionMatches`).
  getEndpoint: () => new ApiClient().getEndpoint(),
} as unknown as ApiClient;
const SERVER = apiClient.getEndpoint();

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  localStorage.setItem(USER_ID_KEY, USER);
  login = LOGIN_A;
  sent = [];
  puts = [];
  held = null;
  remove.mockReset().mockImplementation(async () => {
    sent.push(REMOVE);
    held = null;
  });
});

afterEach(async () => {
  for (const hook of hooks.splice(0)) hook.unmount();
  // By index: settling one may let another go out. The held removal starts only after the PUTs.
  for (let i = 0; i < puts.length; i++) await settle(puts[i], "fail");
  for (const release of settlers.splice(0)) release();
  await flush();
  const left = {
    registrations: hasPushRegistrations(USER),
    removal: hasPushRemoval(USER),
    timers: await timersLeft(),
  };
  vi.useRealTimers();
  fake?.uninstall();
  fake = null;
  localStorage.clear();
  vi.restoreAllMocks();
  expect(left).toEqual({ registrations: false, removal: false, timers: 0 });
});

async function flush(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 100; i++) await Promise.resolve();
  });
}

async function advance(ms: number): Promise<void> {
  await act(() => vi.advanceTimersByTimeAsync(ms));
  await flush();
}

/** Timers still armed once jsdom's storage-event timers ran (0 ms, but 1 ms when armed mid-tick). */
async function timersLeft(): Promise<number> {
  await advance(1);
  return vi.getTimerCount();
}

/** Settle one PUT, then let everything waiting on it run. */
async function settle(put: HeldPut, how: keyof HeldPut): Promise<void> {
  put[how]();
  await flush();
}

/** Answer every PUT sent after the first, newest first, leaving the first one running. */
async function answerNewerPuts(): Promise<void> {
  for (const put of puts.slice(1).reverse()) await settle(put, "answer");
}

const marker = () => readPushMarker(USER, SERVER);
const storedMarker = () => localStorage.getItem(MARKER_KEY);

async function renderResync() {
  const hook = renderHook(
    ({ token }) => usePushResync(apiClient, USER, token),
    { initialProps: { token: login } },
  );
  hooks.push(hook);
  await flush();
  return {
    unmount: hook.unmount,
    /** The client gets the new token first, then the hooks see it (`useSessionApiClient`). */
    changeLogin: async (next: string) => {
      login = next;
      hook.rerender({ token: next });
      await flush();
    },
  };
}

async function renderSwitch() {
  const hook = renderHook(() => useBorrowNotifications(apiClient, USER));
  hooks.push(hook);
  await flush();
  return hook;
}

/** A device whose stale mark login A's resync is registering when the login becomes B. */
async function loginChangedDuringPut() {
  const sub = makeSubscription(ENDPOINT, KEY);
  fake = installFakePush({ subscription: sub });
  writePushMarker(USER, SERVER, ENDPOINT, 1);
  const resync = await renderResync();
  expect(sent).toEqual([PUT_A]);
  const before = storedMarker();
  await resync.changeLogin(LOGIN_B);
  return { sub, resync, before, putA: puts[0] };
}

/** Login A's enable is registering when the login becomes B, so B's resync finds it running. */
async function enablingWhenLoginChanged() {
  fake = installFakePush();
  const resync = await renderResync();
  const { result } = await renderSwitch();
  expect(result.current.status).toBe("off");
  act(() => result.current.enable());
  await flush();
  expect(sent).toEqual([PUT_A]);
  const before = storedMarker();
  await resync.changeLogin(LOGIN_B);
  return { result, before, sub: fake.created[0], enablePut: puts[0] };
}

describe("a resync while an earlier login's registration runs", () => {
  it.each<[string, keyof HeldPut]>([
    ["succeeds", "answer"],
    ["fails", "fail"],
  ])(
    "sends nothing until login A's %s, then registers login B once",
    async (_l, how) => {
      const { putA, before } = await loginChangedDuringPut();
      expect(sent).toEqual([PUT_A]);
      expect(storedMarker()).toBe(before);

      await settle(putA, how);
      expect(sent).toEqual([PUT_A, PUT_B]);
      await settle(puts[1], "answer");

      expect(sent).toEqual([PUT_A, PUT_B]);
      expect(held).toEqual({ endpoint: ENDPOINT, login: LOGIN_B });
      expect(marker()).toMatchObject({ endpoint: ENDPOINT, tokenTag: TAG_B });
      expect(hasPushRegistrations(USER)).toBe(false);
    },
  );

  it("leaves the server on login B even when it answers the newest registration first", async () => {
    const { putA } = await loginChangedDuringPut();

    await answerNewerPuts();
    await settle(putA, "answer");
    await answerNewerPuts();

    expect(held).toEqual({ endpoint: ENDPOINT, login: LOGIN_B });
    expect(marker()?.tokenTag).toBe(TAG_B);
  });

  it("registers only the latest login when it changed twice during the wait", async () => {
    const { putA, resync } = await loginChangedDuringPut();
    await resync.changeLogin(LOGIN_C);

    await settle(putA, "answer");
    await answerNewerPuts();

    expect(sent).toEqual([PUT_A, PUT_C]);
    expect(held).toEqual({ endpoint: ENDPOINT, login: LOGIN_C });
    expect(marker()?.tokenTag).toBe(LOGIN_C.slice(0, 16));
  });
});

describe("a resync while the switch's enable registers", () => {
  it("enable succeeds: the switch is on, then the resync adds the current login", async () => {
    const { result, sub, enablePut, before } = await enablingWhenLoginChanged();
    expect(sent).toEqual([PUT_A]);
    expect(storedMarker()).toBe(before);

    await settle(enablePut, "answer");
    expect(result.current).toMatchObject({ status: "on", error: "" });
    expect(sent).toEqual([PUT_A, PUT_B]);
    await settle(puts[1], "answer");

    expect(sent).toEqual([PUT_A, PUT_B]);
    expect(held).toEqual({ endpoint: sub.endpoint, login: LOGIN_B });
    expect(marker()).toMatchObject({
      endpoint: sub.endpoint,
      tokenTag: TAG_B,
    });
    expect(result.current).toMatchObject({ status: "on", error: "" });
    expect(sub.unsubscribe).not.toHaveBeenCalled();
  });

  it("enable succeeds and the resync's own registration fails: on, still subscribed and marked, no login tag", async () => {
    const { result, sub, enablePut, before } = await enablingWhenLoginChanged();
    expect(sent).toEqual([PUT_A]);

    await settle(enablePut, "answer");
    expect(sent).toEqual([PUT_A, PUT_B]);
    await settle(puts[1], "fail");

    expect(sent).toEqual([PUT_A, PUT_B]);
    expect(result.current).toMatchObject({ status: "on", error: "" });
    expect(sub.unsubscribe).not.toHaveBeenCalled();
    expect(fake!.current()).toBe(sub);
    expect(storedMarker()).toBe(before);
    expect(marker()).toMatchObject({ endpoint: sub.endpoint });
    expect(marker()).not.toHaveProperty("tokenTag");
    expect(held).toEqual({ endpoint: sub.endpoint, login: LOGIN_A });
  });

  it("enable fails: off with its error, and neither the server nor the device holds anything", async () => {
    const { result, sub, enablePut } = await enablingWhenLoginChanged();

    await answerNewerPuts();
    await settle(enablePut, "fail");
    await answerNewerPuts();

    expect(held).toBeNull();
    expect(result.current).toMatchObject({
      status: "off",
      error: ENABLE_FAILED,
    });
    expect(sent).toEqual([PUT_A]);
    expect(storedMarker()).toBeNull();
    expect(sub.unsubscribe).toHaveBeenCalledTimes(1);
    expect(fake!.current()).toBeNull();
    expect(hasPushRegistrations(USER)).toBe(false);
  });

  it("enable fails and the browser never answers the unsubscribe: the resync still ends, sending nothing", async () => {
    const { sub, enablePut } = await enablingWhenLoginChanged();
    sub.unsubscribe.mockImplementation(
      () => new Promise((r) => settlers.push(() => r(true))),
    );

    await settle(enablePut, "fail");

    expect(sub.unsubscribe).toHaveBeenCalledTimes(1);
    expect(hasPushRegistrations(USER)).toBe(false);
    // The resync's 10 s wait is over, not still counting.
    expect(await timersLeft()).toBe(0);
    expect(sent).toEqual([PUT_A]);
    expect(storedMarker()).toBeNull();
    expect(held).toBeNull();
  });
});

describe("the 10 s limit on a resync's wait", () => {
  it("still registers when the running registration answers just before it", async () => {
    const { putA } = await loginChangedDuringPut();

    await advance(WAIT_MS - 1);
    expect(sent).toEqual([PUT_A]);
    await settle(putA, "answer");

    expect(sent).toEqual([PUT_A, PUT_B]);
  });

  it("sends nothing after it and leaves the marker alone; the next session start registers", async () => {
    const { putA, resync, before } = await loginChangedDuringPut();

    await advance(WAIT_MS);
    expect(sent).toEqual([PUT_A]);
    expect(storedMarker()).toBe(before);
    expect(await timersLeft()).toBe(0);

    await settle(putA, "answer");
    await advance(WAIT_MS);
    expect(sent).toEqual([PUT_A]);
    expect(storedMarker()).toBe(before);

    resync.unmount();
    await renderResync();
    expect(sent).toEqual([PUT_A, PUT_B]);
    await settle(puts[1], "answer");
    expect(held).toEqual({ endpoint: ENDPOINT, login: LOGIN_B });
    expect(marker()?.tokenTag).toBe(TAG_B);
  });
});

describe("the checks after a resync's wait", () => {
  it.each<[string, (resync: { unmount: () => void }) => void]>([
    ["the resync was unmounted", (resync) => resync.unmount()],
    ["the user logged out", () => localStorage.removeItem(USER_ID_KEY)],
    [
      "another account signed in",
      () => localStorage.setItem(USER_ID_KEY, OTHER),
    ],
    [
      "the same account signed in on another server",
      () => localStorage.setItem(namespacedKey(USER, "apiHost"), HOST_B),
    ],
    ["the marker was cleared", () => clearPushMarker(USER)],
    [
      "the marker was rewritten for the same endpoint",
      () => writePushMarker(USER, SERVER, ENDPOINT, 2),
    ],
    [
      "the marker was rewritten for a new endpoint",
      () => writePushMarker(USER, SERVER, "https://push.example/new", 1),
    ],
  ])("nothing is sent or marked when %s meanwhile", async (_l, change) => {
    const { putA, resync, sub } = await loginChangedDuringPut();

    change(resync);
    const left = storedMarker();
    await settle(putA, "answer");

    expect(sent).toEqual([PUT_A]);
    expect(storedMarker()).toBe(left);
    expect(sub.unsubscribe).not.toHaveBeenCalled();
  });

  it("nothing is sent or marked while a disable's server removal is pending", async () => {
    const { putA, sub, before } = await loginChangedDuringPut();
    // The browser refuses, so the marker stays and only the pending removal can stop the resync.
    sub.unsubscribe.mockResolvedValue(false);
    let removed!: () => void;
    remove.mockImplementationOnce(() => {
      sent.push(REMOVE);
      return new Promise<void>((resolve) => {
        removed = () => {
          held = null;
          resolve();
        };
        settlers.push(removed);
      });
    });
    const disabling = disableDevicePush(apiClient, USER);
    await flush();
    expect(sent).toEqual([PUT_A]);

    await settle(putA, "answer");
    expect(hasPushRemoval(USER)).toBe(true);
    expect(sent).toEqual([PUT_A, REMOVE]);
    expect(storedMarker()).toBe(before);

    removed();
    await flush();
    await expect(disabling).resolves.toEqual({ status: "off", error: "" });
    expect(sent).toEqual([PUT_A, REMOVE]);
    expect(held).toBeNull();
    expect(storedMarker()).toBeNull();
  });
});

describe("a disable while the switch's enable registers", () => {
  it.each<[string, keyof HeldPut, boolean]>([
    ["the enable succeeds", "answer", false],
    ["the enable fails", "fail", false],
    ["the enable succeeds with a resync waiting too", "answer", true],
  ])(
    "sends its removal only after that registration, and the server ends with nothing: %s",
    async (_l, how, resyncWaits) => {
      fake = installFakePush();
      const first = await renderSwitch();
      act(() => first.result.current.enable());
      await flush();
      expect(sent).toEqual([PUT_A]);
      const { endpoint } = fake.created[0];
      // Leaving the settings page and coming back shows the switch on, ready for a disable.
      first.unmount();
      const { result } = await renderSwitch();
      expect(result.current.status).toBe("on");
      if (resyncWaits) await renderResync();

      act(() => result.current.disable());
      await flush();
      expect(result.current.status).toBe("off");
      expect(sent).toEqual([PUT_A]);

      await settle(puts[0], how);

      expect(sent).toEqual([PUT_A, REMOVE]);
      expect(remove).toHaveBeenCalledWith(USER, endpoint);
      expect(held).toBeNull();
      expect(fake.current()).toBeNull();
      expect(storedMarker()).toBeNull();
      expect(result.current).toMatchObject({ status: "off", error: "" });
    },
  );
});
