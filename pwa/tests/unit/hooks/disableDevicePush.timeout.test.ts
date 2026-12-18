import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { ApiClient } from "@/api/client";
import { USER_ID_KEY } from "@/hooks/authStorage";
import { disableDevicePush } from "@/hooks/disableDevicePush";
import { enableDevicePush } from "@/hooks/enableDevicePush";
import { DISABLE_FAILED } from "@/utils/borrowNotificationMessages";
import { readPushMarker, writePushMarker } from "@/utils/pushMarker";
import {
  installFakePush,
  makeSubscription,
  makeVapidKey,
  type FakePush,
  type FakeSubscription,
} from "../../helpers/fakePush";

/**
 * disableDevicePush (PWA): the 借閱通知 switch's disable never hangs.
 *
 * Neither the server call (`push.remove`) nor the browser's `unsubscribe()` has a timeout of its
 * own. The outcome is off as soon as EITHER side confirms, whatever the other is doing (still
 * pending, refused later — never an unhandled rejection); `on` with DISABLE_FAILED once both have
 * failed (at once, no waiting) or when neither has confirmed within 10 s, the marker kept so the
 * user can retry. A side with nothing to do counts as confirmed: no endpoint and no subscription is
 * off at once, with no request. The 10 s timer is cleared on every path (`timersLeft` is 0 after
 * each outcome). The 10 s run from the click and cover the subscription lookup too
 * (disableDevicePush.lookupDeadline.test.ts); here the lookup answers at once.
 *
 * A server call that is still running after a timed-out disable stays tracked, so an enable right
 * after still waits for it before registering. Every case runs on fake timers, and every removal it
 * holds is settled in `afterEach`, so the module-level record of pending removals is empty before
 * the next case.
 */

const USER = "a".repeat(64);
const KEY = makeVapidKey(1);
const OLD = "https://push.example/old";
const WAIT_MS = 10_000;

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
const settlers: (() => void)[] = [];

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  localStorage.setItem(USER_ID_KEY, USER);
  register.mockReset().mockResolvedValue(undefined);
  remove.mockReset().mockResolvedValue(undefined);
});

afterEach(async () => {
  for (const settle of settlers.splice(0)) settle();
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

/** Tracks whether `work` has settled yet, without awaiting it. */
function observe<T>(work: Promise<T>) {
  const state: { done: boolean; value?: T } = { done: false };
  void work.then((value) => {
    state.done = true;
    state.value = value;
  });
  return state;
}

/** A's device: subscribed at OLD, marked as A's. */
function installMarkedDevice(): FakeSubscription {
  const sub = makeSubscription(OLD, KEY);
  fake = installFakePush({ subscription: sub });
  writePushMarker(USER, SERVER, OLD);
  return sub;
}

/** Holds the next `push.remove`; `afterEach` resolves it if the case did not. */
function holdRemove() {
  const held = { resolve: () => {}, reject: (_e: Error) => {} };
  remove.mockReturnValueOnce(
    new Promise<void>((resolve, reject) => {
      held.resolve = () => resolve();
      held.reject = reject;
    }),
  );
  settlers.push(() => held.resolve());
  return held;
}

/** `unsubscribe()` that never answers. */
function neverUnsubscribes(sub: FakeSubscription): void {
  sub.unsubscribe.mockReturnValue(new Promise<boolean>(() => {}));
}

const STILL_ON = { status: "on", error: DISABLE_FAILED };
const OFF = { status: "off", error: "" };

/** Pending just before the cap, `on` with DISABLE_FAILED at it, and no timer left. */
async function expectTimesOutAtCap(work: Promise<unknown>): Promise<void> {
  const state = observe(work);
  await vi.advanceTimersByTimeAsync(WAIT_MS - 1);
  await flushMicrotasks();
  expect(state.done).toBe(false);

  await vi.advanceTimersByTimeAsync(1);
  await flushMicrotasks();
  expect(state.done).toBe(true);
  expect(state.value).toEqual(STILL_ON);
  expect(await timersLeft()).toBe(0);
}

describe("disableDevicePush never hangs", () => {
  it("ends off with the marker cleared when the server removed it and unsubscribe never answers", async () => {
    const sub = installMarkedDevice();
    neverUnsubscribes(sub);

    const state = observe(disableDevicePush(apiClient, USER));
    await flushMicrotasks();

    expect(state.done).toBe(true);
    expect(state.value).toEqual(OFF);
    expect(remove).toHaveBeenCalledWith(USER, OLD);
    expect(readPushMarker(USER, SERVER)).toBeNull();
    expect(await timersLeft()).toBe(0);
  });

  it("ends off while the server call is pending once the device unsubscribed; a later refusal is swallowed", async () => {
    installMarkedDevice();
    const held = holdRemove();
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    try {
      const state = observe(disableDevicePush(apiClient, USER));
      await flushMicrotasks();

      expect(state.done).toBe(true);
      expect(state.value).toEqual(OFF);
      expect(readPushMarker(USER, SERVER)).toBeNull();
      expect(await timersLeft()).toBe(0);

      held.reject(new Error("server down"));
      await flushMicrotasks();
      await vi.advanceTimersByTimeAsync(0);
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  it.each<[string, (sub: FakeSubscription) => void]>([
    [
      "unsubscribe resolves false",
      (sub) => sub.unsubscribe.mockResolvedValue(false),
    ],
    [
      "unsubscribe rejects",
      (sub) => sub.unsubscribe.mockRejectedValue(new Error("refused")),
    ],
  ])(
    "when %s and the server never answers: on with DISABLE_FAILED at 10 s, the marker kept",
    async (_label, refuse) => {
      const sub = installMarkedDevice();
      refuse(sub);
      const held = holdRemove();

      await expectTimesOutAtCap(disableDevicePush(apiClient, USER));
      expect(readPushMarker(USER, SERVER)?.endpoint).toBe(OLD);

      // The removal is still tracked: an enable right after waits for it before registering.
      const enabling = observe(enableDevicePush(apiClient, USER, KEY));
      await flushMicrotasks();
      expect(enabling.done).toBe(false);
      expect(fake!.pushManager.subscribe).not.toHaveBeenCalled();
      expect(register).not.toHaveBeenCalled();

      held.resolve();
      await flushMicrotasks();
      expect(enabling.value).toEqual({ status: "on", error: "" });
      expect(register).toHaveBeenCalledTimes(1);
    },
  );

  it("is on with DISABLE_FAILED at once, without waiting, when both sides refuse", async () => {
    const sub = installMarkedDevice();
    sub.unsubscribe.mockResolvedValue(false);
    remove.mockRejectedValue(new Error("server down"));

    const state = observe(disableDevicePush(apiClient, USER));
    await flushMicrotasks();

    expect(state.done).toBe(true);
    expect(state.value).toEqual(STILL_ON);
    expect(readPushMarker(USER, SERVER)?.endpoint).toBe(OLD);
    expect(await timersLeft()).toBe(0);
  });

  it("is on with DISABLE_FAILED at 10 s when neither side ever answers", async () => {
    const sub = installMarkedDevice();
    neverUnsubscribes(sub);
    holdRemove();

    await expectTimesOutAtCap(disableDevicePush(apiClient, USER));
    expect(readPushMarker(USER, SERVER)?.endpoint).toBe(OLD);
  });

  it("is on with DISABLE_FAILED at 10 s when the lookup throws and the server never answers", async () => {
    installMarkedDevice();
    fake!.pushManager.getSubscription.mockRejectedValue(new Error("no worker"));
    holdRemove();

    await expectTimesOutAtCap(disableDevicePush(apiClient, USER));
    expect(remove).toHaveBeenCalledWith(USER, OLD);
    expect(readPushMarker(USER, SERVER)?.endpoint).toBe(OLD);
  });

  it("ends off at once, sending nothing, when there is no endpoint and no subscription", async () => {
    fake = installFakePush();

    const state = observe(disableDevicePush(apiClient, USER));
    await flushMicrotasks();

    expect(state.done).toBe(true);
    expect(state.value).toEqual(OFF);
    expect(remove).not.toHaveBeenCalled();
    expect(await timersLeft()).toBe(0);
  });
});
