import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, type RenderHookResult } from "@testing-library/react";
import { ApiClient } from "@/api/client";
import { namespacedKey, USER_ID_KEY } from "@/hooks/authStorage";
import { disableDevicePush } from "@/hooks/disableDevicePush";
import { enableDevicePush } from "@/hooks/enableDevicePush";
import { usePushResync } from "@/hooks/usePushResync";
import { DISABLE_FAILED } from "@/utils/borrowNotificationMessages";
import { hasPushRemoval } from "@/utils/pendingPushRemoval";
import { readPushMarker, writePushMarker } from "@/utils/pushMarker";
import {
  installFakePush,
  makeSubscription,
  makeVapidKey,
  type FakePush,
  type FakeSubscription,
} from "../../helpers/fakePush";

/**
 * disableDevicePush (PWA) and a resync registration in the same tab: within a tab, the 借閱通知
 * switch's disable is the LAST server change for the subscription.
 *
 * The server is modelled as the set of endpoints it holds (`onServer`): a `push.register` adds its
 * endpoint when it answers, a `push.remove` drops its endpoint. A resync (`usePushResync`, rendered
 * for real) re-registering a stale mark is held mid-PUT to open the race. An enable's PUT is waited
 * for in the same way; those cases, and a resync waiting for another registration, are in
 * pushRegistrationOrder.test.ts.
 *
 * - The device `unsubscribe()` runs at once, before the server removal starts; with no registration
 *   running the removal is sent in that same synchronous step (`removeAtNextMicrotask`).
 * - With a registration running, the removal is sent only once it settled (the server ends WITHOUT
 *   the endpoint, whichever answered first).
 * - The endpoint removed is the device subscription's the lookup found (one subscription per
 *   service-worker registration, so it is the only one that can still deliver), whatever the marker
 *   names: a resync whose PUT of the device's E2 landed while the marker still names E1 (its effect
 *   cancelled mid-PUT, so it wrote no marker) still gets E2 removed. The marker's endpoint, read
 *   right after the lookup, is removed only when the lookup found no subscription or failed.
 * - A registration still running at the 10 s deadline, or a session that left during the wait,
 *   means no removal at all; the outcome then follows the browser alone (confirmed ⇒ off; refused ⇒
 *   on with DISABLE_FAILED, the marker kept), and no timer is left.
 * - The removal is tracked from the start, wait included, so an enable right after waits for it.
 * - While a removal is pending (`hasPushRemoval`) a resync neither registers nor refreshes the mark;
 *   once it settled (both sides refused), the next resync registers again.
 *
 * Fake timers throughout (no RTL waiters); every held request is settled in `afterEach`, so the
 * module-level records of pending registrations and removals are empty before the next case.
 */

const USER = "a".repeat(64);
const OTHER = "b".repeat(64);
const KEY = makeVapidKey(1);
const ENDPOINT = "https://push.example/current";
const OLD = "https://push.example/old";
const HOST_B = "https://api-b.example.com";
const WAIT_MS = 10_000;
const OFF = { status: "off", error: "" };
const STILL_ON = { status: "on", error: DISABLE_FAILED };

let fake: FakePush | null = null;
const getConfig = vi.fn();
const register = vi.fn();
const remove = vi.fn();
const apiClient = {
  push: { getConfig, register, remove },
  // No apiHost is stored, so the session is on the default server (`sessionMatches`).
  getEndpoint: () => new ApiClient().getEndpoint(),
} as unknown as ApiClient;
const SERVER = apiClient.getEndpoint();
const SERVER_B = new ApiClient(HOST_B).getEndpoint();
const onServer = new Set<string>();
const settlers: (() => void)[] = [];
const hooks: Pick<RenderHookResult<void, unknown>, "unmount">[] = [];

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  localStorage.setItem(USER_ID_KEY, USER);
  onServer.clear();
  onServer.add(ENDPOINT);
  getConfig.mockReset().mockResolvedValue({ vapidPublicKey: KEY });
  register
    .mockReset()
    .mockImplementation(async (_u: string, wire: { endpoint: string }) => {
      onServer.add(wire.endpoint);
    });
  remove.mockReset().mockImplementation(async (_u: string, e: string) => {
    onServer.delete(e);
  });
});

afterEach(async () => {
  for (const settle of settlers.splice(0)) settle();
  await flushMicrotasks();
  for (const hook of hooks.splice(0)) hook.unmount();
  await flushMicrotasks();
  vi.useRealTimers();
  fake?.uninstall();
  fake = null;
  localStorage.clear();
  vi.restoreAllMocks();
});

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 100; i++) await Promise.resolve();
}

/** Timers still armed once jsdom's storage-event timers ran (0 ms, but 1 ms when armed mid-tick). */
async function timersLeft(): Promise<number> {
  await vi.advanceTimersByTimeAsync(1);
  return vi.getTimerCount();
}

/** Tracks whether `work` has settled yet, and with what, without awaiting it. */
function observe<T>(work: Promise<T>) {
  const state: { done: boolean; value?: T } = { done: false };
  void work.then((value) => {
    state.done = true;
    state.value = value;
  });
  return state;
}

/** The device holds a subscription at ENDPOINT made with KEY; the marker names `marked`, stale. */
function installDevice(marked = ENDPOINT): FakeSubscription {
  const sub = makeSubscription(ENDPOINT, KEY);
  fake = installFakePush({ subscription: sub });
  writePushMarker(USER, SERVER, marked, 1);
  return sub;
}

/** Holds the next `push.register`; `release` lands it on the server, `afterEach` does if not. */
function holdRegister() {
  const held: { release?: () => void } = {};
  register.mockImplementationOnce(
    (_u: string, wire: { endpoint: string }) =>
      new Promise<void>((resolve) => {
        held.release = () => {
          onServer.add(wire.endpoint);
          resolve();
        };
      }),
  );
  settlers.push(() => held.release?.());
  return { release: () => held.release!() };
}

/** Holds the next `push.remove`; `afterEach` resolves it if the case did not. */
function holdRemove() {
  const held = { resolve: () => {}, reject: (_e: Error) => {} };
  remove.mockImplementationOnce(
    (_u: string, endpoint: string) =>
      new Promise<void>((resolve, reject) => {
        held.resolve = () => {
          onServer.delete(endpoint);
          resolve();
        };
        held.reject = reject;
      }),
  );
  settlers.push(() => held.resolve());
  return held;
}

/** Holds the next `push.getConfig`; `answer` gives the server key. */
function holdConfig() {
  let answer!: () => void;
  getConfig.mockReturnValueOnce(
    new Promise((resolve) => {
      answer = () => resolve({ vapidPublicKey: KEY });
    }),
  );
  settlers.push(() => answer());
  return { answer: () => answer() };
}

function renderResync(): void {
  hooks.push(renderHook(() => usePushResync(apiClient, USER, "tok")));
}

/** A resync whose re-registration of the stale mark is held mid-PUT. */
async function resyncRegistering() {
  const held = holdRegister();
  renderResync();
  await flushMicrotasks();
  expect(register).toHaveBeenCalledTimes(1);
  return held;
}

describe("disableDevicePush while a resync registration runs", () => {
  it("unsubscribes the device at once and sends the server removal only once the registration settled", async () => {
    const sub = installDevice();
    const held = await resyncRegistering();

    const state = observe(disableDevicePush(apiClient, USER));
    await flushMicrotasks();

    expect(sub.unsubscribe).toHaveBeenCalledTimes(1);
    expect(state.value).toEqual(OFF);
    expect(remove).not.toHaveBeenCalled();
    expect(hasPushRemoval(USER)).toBe(true);

    held.release();
    await flushMicrotasks();

    expect(remove).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledWith(USER, ENDPOINT);
    expect(onServer.has(ENDPOINT)).toBe(false);
    expect(readPushMarker(USER, SERVER)).toBeNull();
    expect(hasPushRemoval(USER)).toBe(false);
    expect(await timersLeft()).toBe(0);
  });

  it("ends off with the server left without the endpoint when the browser refuses and the registration answers first", async () => {
    const sub = installDevice();
    sub.unsubscribe.mockResolvedValue(false);
    const held = await resyncRegistering();

    const state = observe(disableDevicePush(apiClient, USER));
    await flushMicrotasks();
    expect(state.done).toBe(false);
    expect(remove).not.toHaveBeenCalled();

    held.release();
    await flushMicrotasks();

    expect(state.value).toEqual(OFF);
    expect(remove).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledWith(USER, ENDPOINT);
    expect(onServer.has(ENDPOINT)).toBe(false);
    expect(readPushMarker(USER, SERVER)).toBeNull();
    expect(await timersLeft()).toBe(0);
  });

  it("removes the endpoint the resync marked meanwhile (E1 → E2) and clears that marker", async () => {
    const sub = installDevice(OLD);
    sub.unsubscribe.mockResolvedValue(false);
    const held = await resyncRegistering();
    expect(register.mock.calls[0][1]).toMatchObject({ endpoint: ENDPOINT });

    const state = observe(disableDevicePush(apiClient, USER));
    await flushMicrotasks();
    expect(remove).not.toHaveBeenCalled();

    held.release();
    await flushMicrotasks();

    expect(state.value).toEqual(OFF);
    expect(remove).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledWith(USER, ENDPOINT);
    expect(onServer.has(ENDPOINT)).toBe(false);
    expect(readPushMarker(USER, SERVER)).toBeNull();
  });

  it("removes the device's endpoint even when another tab marks one this disable never saw, keeping that marker", async () => {
    const sub = installDevice(OLD);
    sub.unsubscribe.mockResolvedValue(false);
    const held = await resyncRegistering();

    const state = observe(disableDevicePush(apiClient, USER));
    await flushMicrotasks();
    // Another tab marks an endpoint this disable never saw: not one it may follow.
    writePushMarker(USER, SERVER, "https://push.example/other-tab", 5);
    held.release();
    await flushMicrotasks();

    expect(state.value).toEqual(OFF);
    expect(remove).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledWith(USER, ENDPOINT);
    expect(onServer.has(ENDPOINT)).toBe(false);
    expect(readPushMarker(USER, SERVER)?.endpoint).toBe(
      "https://push.example/other-tab",
    );
  });

  it("removes the device's E2 a cancelled resync registered while the marker still names E1", async () => {
    onServer.clear();
    onServer.add(OLD);
    const sub = installDevice(OLD);
    sub.unsubscribe.mockResolvedValue(false);
    const held = holdRegister();
    const hook = renderHook(
      ({ token }) => usePushResync(apiClient, USER, token),
      { initialProps: { token: "tok" } },
    );
    hooks.push(hook);
    await flushMicrotasks();
    expect(register.mock.calls[0][1]).toMatchObject({ endpoint: ENDPOINT });

    const state = observe(disableDevicePush(apiClient, USER));
    await flushMicrotasks();
    // A token refresh restarts the resync: the held PUT's effect is cancelled, so it marks nothing.
    hook.rerender({ token: "tok2" });
    await flushMicrotasks();
    expect(state.done).toBe(false);
    expect(remove).not.toHaveBeenCalled();

    held.release();
    await flushMicrotasks();

    expect(register).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledWith(USER, ENDPOINT);
    expect(onServer.has(ENDPOINT)).toBe(false);
    expect(state.value).toEqual(OFF);
    expect(readPushMarker(USER, SERVER)).toBeNull();
    expect(await timersLeft()).toBe(0);
  });

  it.each<[string, boolean, typeof OFF]>([
    ["the browser confirmed: off at once", true, OFF],
    ["the browser refused: on with DISABLE_FAILED at 10 s", false, STILL_ON],
  ])(
    "sends no removal when the registration never settles — %s, no timer left",
    async (_label, browserConfirms, outcome) => {
      const sub = installDevice();
      if (!browserConfirms) sub.unsubscribe.mockResolvedValue(false);
      await resyncRegistering();

      const state = observe(disableDevicePush(apiClient, USER));
      await flushMicrotasks();
      expect(state.done).toBe(browserConfirms);

      await vi.advanceTimersByTimeAsync(WAIT_MS - 1);
      await flushMicrotasks();
      expect(remove).not.toHaveBeenCalled();
      expect(state.done).toBe(browserConfirms);

      await vi.advanceTimersByTimeAsync(1);
      await flushMicrotasks();
      expect(state.value).toEqual(outcome);

      await vi.advanceTimersByTimeAsync(WAIT_MS);
      await flushMicrotasks();
      expect(remove).not.toHaveBeenCalled();
      expect(hasPushRemoval(USER)).toBe(false);
      expect(readPushMarker(USER, SERVER)?.endpoint).toBe(
        browserConfirms ? undefined : ENDPOINT,
      );
      expect(await timersLeft()).toBe(0);
    },
  );

  it.each<[string, () => void]>([
    ["the user logs out", () => localStorage.removeItem(USER_ID_KEY)],
    [
      "another account signs in",
      () => localStorage.setItem(USER_ID_KEY, OTHER),
    ],
    [
      "the same account signs in on server B and marks its own subscription",
      () => {
        localStorage.setItem(namespacedKey(USER, "apiHost"), HOST_B);
        writePushMarker(USER, SERVER_B, "https://push.example/b");
      },
    ],
  ])("sends no removal when %s during the wait", async (_label, leave) => {
    installDevice();
    const held = await resyncRegistering();
    const state = observe(disableDevicePush(apiClient, USER));
    await flushMicrotasks();
    expect(state.value).toEqual(OFF);

    leave();
    const storage = snapshotStorage();
    held.release();
    await flushMicrotasks();

    expect(remove).not.toHaveBeenCalled();
    expect(hasPushRemoval(USER)).toBe(false);
    expect(snapshotStorage()).toEqual(storage);
    expect(await timersLeft()).toBe(0);
  });

  it("stays on with DISABLE_FAILED, sending nothing, when the browser refused and the session left during the wait", async () => {
    const sub = installDevice();
    sub.unsubscribe.mockResolvedValue(false);
    const held = await resyncRegistering();
    const state = observe(disableDevicePush(apiClient, USER));
    await flushMicrotasks();

    localStorage.setItem(USER_ID_KEY, OTHER);
    held.release();
    await flushMicrotasks();

    expect(state.value).toEqual(STILL_ON);
    expect(remove).not.toHaveBeenCalled();
    expect(readPushMarker(USER, SERVER)?.endpoint).toBe(ENDPOINT);
  });

  it("makes an enable right after wait until the removal sent after the registration settled", async () => {
    installDevice();
    const held = await resyncRegistering();
    await expect(disableDevicePush(apiClient, USER)).resolves.toEqual(OFF);

    const enabling = observe(enableDevicePush(apiClient, USER, KEY));
    await flushMicrotasks();
    expect(enabling.done).toBe(false);
    expect(fake!.pushManager.subscribe).not.toHaveBeenCalled();
    expect(register).toHaveBeenCalledTimes(1);

    held.release();
    await flushMicrotasks();

    expect(enabling.value).toEqual({ status: "on", error: "" });
    const fresh = fake!.current()!;
    expect(remove).toHaveBeenCalledWith(USER, ENDPOINT);
    expect(remove.mock.invocationCallOrder[0]).toBeLessThan(
      register.mock.invocationCallOrder[1],
    );
    expect([...onServer]).toEqual([fresh.endpoint]);
    expect(readPushMarker(USER, SERVER)?.endpoint).toBe(fresh.endpoint);
  });
});

describe("disableDevicePush with no registration running", () => {
  it("unsubscribes first, then sends the removal in the same synchronous step", async () => {
    const sub = installDevice();
    const seen = { removesAtNextMicrotask: -1 };
    sub.unsubscribe.mockImplementation(() => {
      queueMicrotask(() => {
        seen.removesAtNextMicrotask = remove.mock.calls.length;
      });
      return Promise.resolve(true);
    });

    await expect(disableDevicePush(apiClient, USER)).resolves.toEqual(OFF);

    expect(seen.removesAtNextMicrotask).toBe(1);
    expect(sub.unsubscribe.mock.invocationCallOrder[0]).toBeLessThan(
      remove.mock.invocationCallOrder[0],
    );
    expect(remove).toHaveBeenCalledWith(USER, ENDPOINT);
    expect(await timersLeft()).toBe(0);
  });
});

describe("disableDevicePush: which endpoint the server removal names", () => {
  it.each<[string, boolean, "null" | "rejects"]>([
    ["the lookup finds no subscription", false, "null"],
    ["the lookup fails", false, "rejects"],
    ["the lookup finds no subscription, a registration running", true, "null"],
    ["the lookup fails, a registration running", true, "rejects"],
  ])(
    "removes this server's marked endpoint when %s",
    async (_label, registering, lookup) => {
      installDevice(OLD);
      const held = registering ? await resyncRegistering() : null;
      const getSubscription = fake!.pushManager.getSubscription;
      if (lookup === "null") getSubscription.mockResolvedValueOnce(null);
      else getSubscription.mockRejectedValueOnce(new Error("no worker"));

      const state = observe(disableDevicePush(apiClient, USER));
      await flushMicrotasks();
      if (held) {
        expect(remove).not.toHaveBeenCalled();
        held.release();
        await flushMicrotasks();
      }

      expect(state.value).toEqual(OFF);
      expect(remove).toHaveBeenCalledTimes(1);
      expect(remove).toHaveBeenCalledWith(USER, OLD);
      // A running registration may still rewrite the marker when it lands; not pinned here.
      if (!registering) expect(readPushMarker(USER, SERVER)).toBeNull();
      expect(await timersLeft()).toBe(0);
    },
  );

  it("removes the device's endpoint and writes nothing when there is no marker", async () => {
    const sub = makeSubscription(ENDPOINT, KEY);
    fake = installFakePush({ subscription: sub });
    const storage = snapshotStorage();

    await expect(disableDevicePush(apiClient, USER)).resolves.toEqual(OFF);

    expect(sub.unsubscribe).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledWith(USER, ENDPOINT);
    expect(onServer.has(ENDPOINT)).toBe(false);
    expect(snapshotStorage()).toEqual(storage);
  });
});

describe("usePushResync while a disable's server removal is pending", () => {
  it("neither registers nor refreshes the mark when the server key arrives during the removal", async () => {
    const sub = installDevice();
    sub.unsubscribe.mockResolvedValue(false);
    const config = holdConfig();
    renderResync();
    await flushMicrotasks();
    expect(getConfig).toHaveBeenCalledTimes(1);
    const held = holdRemove();
    const state = observe(disableDevicePush(apiClient, USER));
    await flushMicrotasks();
    expect(remove).toHaveBeenCalledWith(USER, ENDPOINT);
    const marker = localStorage.getItem(namespacedKey(USER, "pushEndpoint"));

    config.answer();
    await flushMicrotasks();

    expect(register).not.toHaveBeenCalled();
    expect(localStorage.getItem(namespacedKey(USER, "pushEndpoint"))).toBe(
      marker,
    );

    held.resolve();
    await flushMicrotasks();
    expect(state.value).toEqual(OFF);
    expect(register).not.toHaveBeenCalled();
    expect(onServer.has(ENDPOINT)).toBe(false);
    expect(readPushMarker(USER, SERVER)).toBeNull();
  });

  it("registers nothing when the server key arrives after a disable the browser confirmed", async () => {
    installDevice();
    const config = holdConfig();
    renderResync();
    await flushMicrotasks();
    await expect(disableDevicePush(apiClient, USER)).resolves.toEqual(OFF);

    config.answer();
    await flushMicrotasks();

    expect(register).not.toHaveBeenCalled();
    expect(readPushMarker(USER, SERVER)).toBeNull();
    expect(onServer.has(ENDPOINT)).toBe(false);
  });

  it("control: once a disable both sides refused has settled, the next resync registers again", async () => {
    const sub = installDevice();
    sub.unsubscribe.mockResolvedValue(false);
    remove.mockRejectedValueOnce(new Error("server down"));
    await expect(disableDevicePush(apiClient, USER)).resolves.toEqual(STILL_ON);
    expect(hasPushRemoval(USER)).toBe(false);

    renderResync();
    await flushMicrotasks();

    expect(register).toHaveBeenCalledTimes(1);
    expect(register.mock.calls[0][1]).toMatchObject({ endpoint: ENDPOINT });
    expect(readPushMarker(USER, SERVER)!.at).toBeGreaterThan(1);
  });
});

/** Every localStorage entry, to prove a step wrote nothing. */
function snapshotStorage(): Record<string, string | null> {
  const entries: Record<string, string | null> = {};
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i)!;
    entries[key] = localStorage.getItem(key);
  }
  return entries;
}
