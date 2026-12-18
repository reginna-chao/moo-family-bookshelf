import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { ApiClient } from "@/api/client";
import { namespacedKey, USER_ID_KEY } from "@/hooks/authStorage";
import { disableDevicePush } from "@/hooks/disableDevicePush";
import { DISABLE_FAILED } from "@/utils/borrowNotificationMessages";
import { writePushMarker } from "@/utils/pushMarker";
import {
  installFakePush,
  makeSubscription,
  makeVapidKey,
  type FakePush,
  type FakeSubscription,
} from "../../helpers/fakePush";

/**
 * disableDevicePush (PWA): one 10 s deadline from the click covers the subscription lookup too.
 *
 * The lookup (`getSubscription()` once the service worker is ready) has no timeout of its own. A
 * lookup still unanswered at 10 s ends the disable `on` with DISABLE_FAILED: no `push.remove` sent,
 * nothing unsubscribed, the marker kept, no timer left. Its answer arriving later is ignored — no
 * unsubscribe, no request, no storage write. The deadline is the SAME one the release / removal wait
 * uses, so a lookup taking 4 s leaves that wait 6 s, not a fresh 10 s. Every click starts its own
 * deadline, so a retry after a timeout has the full 10 s again. A lookup that throws still lets the
 * server decide within the deadline. The waits once the lookup answered in time are in
 * disableDevicePush.timeout.test.ts.
 *
 * Every case runs on fake timers, and every removal it holds is settled in `afterEach`, so the
 * module-level record of pending removals is empty before the next case.
 */

const USER = "a".repeat(64);
const KEY = makeVapidKey(1);
const OLD = "https://push.example/old";
const WAIT_MS = 10_000;
const MARKER_KEY = namespacedKey(USER, "pushEndpoint");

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
const STILL_ON = { status: "on", error: DISABLE_FAILED };
const OFF = { status: "off", error: "" };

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

async function advance(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
  await flushMicrotasks();
}

/** A's device: subscribed at OLD, marked as A's on this server. */
function installMarkedDevice(): FakeSubscription {
  const sub = makeSubscription(OLD, KEY);
  fake = installFakePush({ subscription: sub });
  writePushMarker(USER, SERVER, OLD);
  return sub;
}

/** Holds the next lookup; `answer` settles it with the device's current subscription. */
function holdLookup(push: FakePush) {
  let answer!: () => void;
  push.pushManager.getSubscription.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        answer = () => resolve(push.current());
      }),
  );
  return { answer: () => answer() };
}

/** The next lookup answers (or, with `fail`, throws) after `ms` of fake time. */
function lookupAfter(push: FakePush, ms: number, fail = false): void {
  push.pushManager.getSubscription.mockImplementationOnce(
    () =>
      new Promise((resolve, reject) => {
        setTimeout(
          () =>
            fail ? reject(new Error("no worker")) : resolve(push.current()),
          ms,
        );
      }),
  );
}

/** Holds the next `push.remove`; `afterEach` resolves it if the case did not. */
function holdRemove() {
  let resolve!: () => void;
  remove.mockReturnValueOnce(new Promise<void>((r) => (resolve = r)));
  settlers.push(() => resolve());
  return { resolve: () => resolve() };
}

describe("disableDevicePush's deadline covers the subscription lookup", () => {
  it("ends on with DISABLE_FAILED at 10 s when the lookup never answers, sending nothing", async () => {
    const sub = installMarkedDevice();
    fake!.pushManager.getSubscription.mockReturnValueOnce(
      new Promise(() => {}),
    );
    const marker = localStorage.getItem(MARKER_KEY);

    const state = observe(disableDevicePush(apiClient, USER));
    await advance(WAIT_MS - 1);
    expect(state.done).toBe(false);

    await advance(1);
    expect(state.done).toBe(true);
    expect(state.value).toEqual(STILL_ON);
    expect(remove).not.toHaveBeenCalled();
    expect(sub.unsubscribe).not.toHaveBeenCalled();
    expect(localStorage.getItem(MARKER_KEY)).toBe(marker);
    expect(await timersLeft()).toBe(0);
  });

  it("ignores a lookup that answers at 10 001 ms", async () => {
    const sub = installMarkedDevice();
    const lookup = holdLookup(fake!);
    const marker = localStorage.getItem(MARKER_KEY);

    const state = observe(disableDevicePush(apiClient, USER));
    await advance(WAIT_MS);
    expect(state.value).toEqual(STILL_ON);

    await advance(1);
    lookup.answer();
    await advance(0);

    expect(sub.unsubscribe).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    expect(localStorage.getItem(MARKER_KEY)).toBe(marker);
    expect(await timersLeft()).toBe(0);
  });

  it("control: a lookup that answers at 9 999 ms still turns it off", async () => {
    const sub = installMarkedDevice();
    lookupAfter(fake!, WAIT_MS - 1);

    const state = observe(disableDevicePush(apiClient, USER));
    await advance(WAIT_MS - 1);

    expect(state.value).toEqual(OFF);
    expect(sub.unsubscribe).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledWith(USER, OLD);
    expect(localStorage.getItem(MARKER_KEY)).toBeNull();
    expect(await timersLeft()).toBe(0);
  });

  it("gives the wait only what is left after a 4 s lookup: on with DISABLE_FAILED at 10 s from the click", async () => {
    const sub = installMarkedDevice();
    sub.unsubscribe.mockResolvedValue(false);
    holdRemove();
    lookupAfter(fake!, 4_000);

    const state = observe(disableDevicePush(apiClient, USER));
    await advance(4_000);
    expect(remove).toHaveBeenCalledWith(USER, OLD);
    expect(state.done).toBe(false);

    await advance(WAIT_MS - 4_000 - 1);
    expect(state.done).toBe(false);

    await advance(1);
    expect(state.value).toEqual(STILL_ON);
    expect(localStorage.getItem(MARKER_KEY)).not.toBeNull();
    expect(await timersLeft()).toBe(0);
  });

  it("gives a retry after a timed-out lookup a fresh 10 s, and it turns off", async () => {
    const sub = installMarkedDevice();
    fake!.pushManager.getSubscription.mockReturnValueOnce(
      new Promise(() => {}),
    );
    const first = observe(disableDevicePush(apiClient, USER));
    await advance(WAIT_MS);
    expect(first.value).toEqual(STILL_ON);

    lookupAfter(fake!, WAIT_MS - 1);
    const retry = observe(disableDevicePush(apiClient, USER));
    await advance(WAIT_MS - 2);
    expect(retry.done).toBe(false);

    await advance(1);
    expect(retry.value).toEqual(OFF);
    expect(sub.unsubscribe).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(MARKER_KEY)).toBeNull();
    expect(await timersLeft()).toBe(0);
  });

  it("lets the server decide when the lookup throws, within the same deadline", async () => {
    installMarkedDevice();
    const held = holdRemove();
    lookupAfter(fake!, 4_000, true);

    const state = observe(disableDevicePush(apiClient, USER));
    await advance(4_000);
    expect(remove).toHaveBeenCalledWith(USER, OLD);
    expect(state.done).toBe(false);

    await advance(5_000);
    held.resolve();
    await advance(0);

    expect(state.value).toEqual(OFF);
    expect(localStorage.getItem(MARKER_KEY)).toBeNull();
    expect(await timersLeft()).toBe(0);
  });
});
