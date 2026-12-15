import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { ApiClient } from "@/api/client";
import { USER_ID_KEY } from "@/hooks/authStorage";
import { disableDevicePush } from "@/hooks/disableDevicePush";
import { enableDevicePush } from "@/hooks/enableDevicePush";
import { readPushMarker, writePushMarker } from "@/utils/pushMarker";
import {
  installFakePush,
  makeSubscription,
  makeVapidKey,
  type FakePush,
} from "../../helpers/fakePush";

/**
 * enableDevicePush (PWA) right after a disable whose server removal is still running.
 *
 * `disableDevicePush` turns the switch off as soon as either the device unsubscribed or the server
 * removed it, and lets the server call (`push.remove`) finish in the background. An enable that registered meanwhile could
 * see that late removal land after its `push.register` and empty `push:{uid}`, so enable — after
 * the permission prompt (still the click's first await) — waits for THIS account's pending removal,
 * resolved or refused, before it subscribes; at most 10 s, after which it goes ahead. A refused or
 * dismissed prompt answers at once, another account's removal is never waited for, and a logout or
 * account switch during the wait ends off with nothing subscribed, marked or registered. Only the
 * latest disable's removal counts, and an older one settling does not cut the wait for a newer one.
 *
 * Every case runs on fake timers; "not yet registered" is read after flushing microtasks, and every
 * removal a case holds is settled in `afterEach`, so the module-level record of pending removals is
 * empty before the next case.
 */

const USER_A = "a".repeat(64);
const USER_B = "b".repeat(64);
const KEY = makeVapidKey(1);
const OLD = "https://push.example/old";
const ROTATED = "https://push.example/rotated";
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
  localStorage.setItem(USER_ID_KEY, USER_A);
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

/** A's device: subscribed at OLD, marked as A's. */
function installMarkedDevice() {
  const sub = makeSubscription(OLD, KEY);
  fake = installFakePush({ subscription: sub });
  writePushMarker(USER_A, SERVER, OLD);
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

/** Disable A's marked device while its server removal is held; the switch is already off. */
async function disableWithHeldRemoval() {
  const held = holdRemove();
  await expect(disableDevicePush(apiClient, USER_A)).resolves.toEqual({
    status: "off",
    error: "",
  });
  expect(remove).toHaveBeenCalledWith(USER_A, OLD);
  return held;
}

function expectNotSubscribedYet(): void {
  expect(fake!.pushManager.subscribe).not.toHaveBeenCalled();
  expect(register).not.toHaveBeenCalled();
  expect(readPushMarker(USER_A, SERVER)).toBeNull();
}

function expectRegisteredFresh(userId: string): void {
  const fresh = fake!.current();
  expect(fresh).not.toBeNull();
  expect(fresh!.endpoint).not.toBe(OLD);
  expect(register).toHaveBeenCalledTimes(1);
  expect(register.mock.calls[0][0]).toBe(userId);
  expect(register.mock.calls[0][1]).toMatchObject({
    endpoint: fresh!.endpoint,
  });
  expect(readPushMarker(userId, SERVER)?.endpoint).toBe(fresh!.endpoint);
}

describe("enableDevicePush after a disable whose server removal is still running", () => {
  it.each<[string, (held: ReturnType<typeof holdRemove>) => void]>([
    ["resolves", (held) => held.resolve()],
    ["is refused", (held) => held.reject(new Error("server down"))],
  ])(
    "asks for permission, waits, and registers only once the removal %s",
    async (_label, settle) => {
      installMarkedDevice();
      const held = await disableWithHeldRemoval();

      const work = enableDevicePush(apiClient, USER_A, KEY);
      const state = observe(work);
      await flushMicrotasks();

      expect(fake!.notification.requestPermission).toHaveBeenCalledTimes(1);
      expect(state.done).toBe(false);
      expectNotSubscribedYet();

      settle(held);

      await expect(work).resolves.toEqual({ status: "on", error: "" });
      expectRegisteredFresh(USER_A);
      expect(await timersLeft()).toBe(0);
    },
  );

  it("goes ahead after 10 seconds when the server never answers, leaving no timer", async () => {
    installMarkedDevice();
    await disableWithHeldRemoval();

    const work = enableDevicePush(apiClient, USER_A, KEY);
    const state = observe(work);
    await vi.advanceTimersByTimeAsync(WAIT_MS - 1);
    await flushMicrotasks();

    expect(state.done).toBe(false);
    expectNotSubscribedYet();

    await vi.advanceTimersByTimeAsync(1);
    await flushMicrotasks();

    expect(state.done).toBe(true);
    await expect(work).resolves.toEqual({ status: "on", error: "" });
    expectRegisteredFresh(USER_A);
    expect(await timersLeft()).toBe(0);
  });

  it("never waits for another account's removal", async () => {
    installMarkedDevice();
    await disableWithHeldRemoval();
    localStorage.setItem(USER_ID_KEY, USER_B);

    const state = observe(enableDevicePush(apiClient, USER_B, KEY));
    await flushMicrotasks();

    expect(state.done).toBe(true);
    expect(state.value).toEqual({ status: "on", error: "" });
    expectRegisteredFresh(USER_B);
  });

  it.each<[NotificationPermission, string]>([
    ["denied", "denied"],
    ["default", "off"],
  ])(
    "answers a %s prompt at once, without waiting for the removal",
    async (answer, status) => {
      installMarkedDevice();
      await disableWithHeldRemoval();
      fake!.notification.requestPermission.mockResolvedValue(answer);

      const state = observe(enableDevicePush(apiClient, USER_A, KEY));
      await flushMicrotasks();

      expect(state.done).toBe(true);
      expect(state.value).toEqual({ status, error: "" });
      expectNotSubscribedYet();
    },
  );

  it.each<[string, () => void]>([
    ["the user logs out", () => localStorage.removeItem(USER_ID_KEY)],
    [
      "another account logs in",
      () => localStorage.setItem(USER_ID_KEY, USER_B),
    ],
  ])(
    "ends off with nothing subscribed, marked or registered when %s during the wait",
    async (_label, changeSession) => {
      installMarkedDevice();
      const held = await disableWithHeldRemoval();
      const work = enableDevicePush(apiClient, USER_A, KEY);
      await flushMicrotasks();
      expectNotSubscribedYet();

      changeSession();
      held.resolve();

      await expect(work).resolves.toEqual({ status: "off", error: "" });
      expectNotSubscribedYet();
      expect(readPushMarker(USER_B, SERVER)).toBeNull();
      expect(fake!.current()).toBeNull();
    },
  );

  it("still waits for a second disable's removal after the first one settled", async () => {
    installMarkedDevice();
    const first = await disableWithHeldRemoval();
    // Another tab marks a new endpoint, and the switch is turned off again.
    writePushMarker(USER_A, SERVER, ROTATED);
    const second = holdRemove();
    await expect(disableDevicePush(apiClient, USER_A)).resolves.toEqual({
      status: "off",
      error: "",
    });
    expect(remove).toHaveBeenLastCalledWith(USER_A, ROTATED);
    first.resolve();
    await flushMicrotasks();

    const work = enableDevicePush(apiClient, USER_A, KEY);
    const state = observe(work);
    await flushMicrotasks();

    expect(state.done).toBe(false);
    expectNotSubscribedYet();

    second.resolve();

    await expect(work).resolves.toEqual({ status: "on", error: "" });
    expectRegisteredFresh(USER_A);
  });
});
