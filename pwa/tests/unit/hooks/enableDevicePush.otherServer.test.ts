import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { ApiClient } from "@/api/client";
import { namespacedKey, USER_ID_KEY } from "@/hooks/authStorage";
import { disableDevicePush } from "@/hooks/disableDevicePush";
import { enableDevicePush } from "@/hooks/enableDevicePush";
import { readPushMarker, writePushMarker } from "@/utils/pushMarker";
import {
  installFakePush,
  makeSubscription,
  makeVapidKey,
  type FakePush,
  type FakeSubscription,
} from "../../helpers/fakePush";

/**
 * enableDevicePush (PWA) in a tab still bound to one server while the same account is now signed
 * in on another.
 *
 * The same email on server B has the stale tab's userId (and so the same push-marker key), so a
 * userId check alone would let the tab on server A subscribe with A's key and register on A —
 * dropping B's subscription on the way. The session's server is re-checked after the permission
 * prompt, after the wait for a pending removal and after `subscribe`: a mismatch at any of them ends
 * off with nothing subscribed, marked or registered, B's subscription and marker left alone, and a
 * subscription made meanwhile released. Because the first check runs right after the prompt, a
 * stale tab ends off at once, never waiting for a removal still running for that userId. The
 * control row pins that a session stored WITH a host and
 * a client on that host still turns on, so the negative rows cannot pass because a stored host is
 * never matched.
 *
 * With the session on this server, a subscription the device holds whose marker names another
 * server (this account's earlier session there) is not this server's, so it is dropped before
 * subscribing, and the new marker names this server; a control row with this server's marker keeps
 * the subscription.
 *
 * The session is checked once more right after the device's subscription lookup returns, before
 * anything is dropped: a tab whose lookup was still pending when the account moved to server B, or
 * when another account signed in, must not cancel the subscription that login now holds. Those
 * rows end off with that subscription and its marker untouched, nothing subscribed, marked or
 * registered; the control row (session unchanged) drops the foreign subscription and turns on.
 *
 * The userId-only rows (logout, another account, unreadable storage) live in
 * enableDevicePush.test.ts; the pending-removal wait itself in enableDevicePush.pendingRemoval.test.ts.
 */

const USER = "a".repeat(64);
const OTHER = "b".repeat(64);
const KEY_A = makeVapidKey(1);
const KEY_B = makeVapidKey(2);
const HOST_B = "https://api-b.example.com";
const ON_A = "https://push.example/a";
const ON_B = "https://push.example/b";
const FRESH = "https://push.example/fresh";

let fake: FakePush | null = null;
const getConfig = vi.fn();
const register = vi.fn();
const remove = vi.fn();
const settlers: (() => void)[] = [];

/** A fake client talking to `host` (default server when omitted). */
function clientOn(host?: string): ApiClient {
  return {
    push: { getConfig, register, remove },
    getEndpoint: () => new ApiClient(host).getEndpoint(),
  } as unknown as ApiClient;
}

const onServerA = clientOn();
const SERVER_A = onServerA.getEndpoint();
const SERVER_B = new ApiClient(HOST_B).getEndpoint();

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem(USER_ID_KEY, USER);
  register.mockReset().mockResolvedValue(undefined);
  remove.mockReset().mockResolvedValue(undefined);
});

afterEach(async () => {
  for (const settle of settlers.splice(0)) settle();
  await flushMicrotasks();
  fake?.uninstall();
  fake = null;
  localStorage.clear();
  vi.restoreAllMocks();
});

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 100; i++) await Promise.resolve();
}

/** The same account signs in on server B (the stored host is all that changes). */
function signInOnServerB(): void {
  localStorage.setItem(namespacedKey(USER, "apiHost"), HOST_B);
}

/** The raw stored marker, whichever server it names (null when none is stored). */
function storedMarker(): string | null {
  return localStorage.getItem(namespacedKey(USER, "pushEndpoint"));
}

function expectNothingRegistered(): void {
  expect(register).not.toHaveBeenCalled();
}

describe("enableDevicePush on a server the session no longer uses", () => {
  it("control: turns on when the client is on the stored session's host", async () => {
    signInOnServerB();
    fake = installFakePush();

    await expect(
      enableDevicePush(clientOn(HOST_B), USER, KEY_B),
    ).resolves.toEqual({ status: "on", error: "" });
    expect(register).toHaveBeenCalledTimes(1);
    expect(readPushMarker(USER, SERVER_B)?.endpoint).toBe(
      fake.created[0].endpoint,
    );
  });

  it("a stale tab on server A ends off after the prompt and leaves server B's subscription alone", async () => {
    signInOnServerB();
    const subB = makeSubscription(ON_B, KEY_B);
    fake = installFakePush({ subscription: subB });
    writePushMarker(USER, SERVER_B, ON_B);

    await expect(enableDevicePush(onServerA, USER, KEY_A)).resolves.toEqual({
      status: "off",
      error: "",
    });

    expect(fake.notification.requestPermission).toHaveBeenCalledTimes(1);
    expect(fake.pushManager.subscribe).not.toHaveBeenCalled();
    expect(subB.unsubscribe).not.toHaveBeenCalled();
    expect(fake.current()).toBe(subB);
    expect(readPushMarker(USER, SERVER_B)?.endpoint).toBe(ON_B);
    expectNothingRegistered();
  });

  it("a stale tab ends off at once, without waiting for a removal still running, once server B holds the session", async () => {
    fake = installFakePush({ subscription: makeSubscription(ON_A, KEY_A) });
    writePushMarker(USER, SERVER_A, ON_A);
    let answerRemoval!: () => void;
    remove.mockReturnValueOnce(new Promise<void>((r) => (answerRemoval = r)));
    settlers.push(() => answerRemoval());
    await disableDevicePush(onServerA, USER);
    signInOnServerB();

    const state: { outcome?: unknown } = {};
    void enableDevicePush(onServerA, USER, KEY_A).then((outcome) => {
      state.outcome = outcome;
    });
    await flushMicrotasks();

    expect(state.outcome).toEqual({ status: "off", error: "" });
    expect(fake.pushManager.subscribe).not.toHaveBeenCalled();
    expectNothingRegistered();
  });

  it("ends off with nothing subscribed when the account moves to server B during the pending-removal wait", async () => {
    const subA = makeSubscription(ON_A, KEY_A);
    fake = installFakePush({ subscription: subA });
    writePushMarker(USER, SERVER_A, ON_A);
    let answerRemoval!: () => void;
    remove.mockReturnValueOnce(new Promise<void>((r) => (answerRemoval = r)));
    settlers.push(() => answerRemoval());
    await expect(disableDevicePush(onServerA, USER)).resolves.toEqual({
      status: "off",
      error: "",
    });

    const work = enableDevicePush(onServerA, USER, KEY_A);
    await flushMicrotasks();
    expect(fake.pushManager.subscribe).not.toHaveBeenCalled();

    signInOnServerB();
    answerRemoval();

    await expect(work).resolves.toEqual({ status: "off", error: "" });
    expect(fake.pushManager.subscribe).not.toHaveBeenCalled();
    expect(fake.current()).toBeNull();
    expect(storedMarker()).toBeNull();
    expectNothingRegistered();
  });

  it("releases the new subscription and ends off when the account moves to server B while subscribing", async () => {
    fake = installFakePush();
    let deliver!: (s: FakeSubscription) => void;
    fake.pushManager.subscribe.mockReturnValueOnce(
      new Promise((r) => (deliver = r)),
    );
    const work = enableDevicePush(onServerA, USER, KEY_A);
    await vi.waitFor(() =>
      expect(fake!.pushManager.subscribe).toHaveBeenCalledTimes(1),
    );
    const fresh = makeSubscription(FRESH, KEY_A);

    signInOnServerB();
    deliver(fresh);

    await expect(work).resolves.toEqual({ status: "off", error: "" });
    expect(fresh.unsubscribe).toHaveBeenCalledTimes(1);
    expect(storedMarker()).toBeNull();
    expectNothingRegistered();
  });
});

describe("enableDevicePush when the session changes during the subscription lookup", () => {
  /** The device holds server B's marked subscription, and the lookup of it is pending. */
  async function lookupPending() {
    const subB = makeSubscription(ON_B, KEY_B);
    fake = installFakePush({ subscription: subB });
    writePushMarker(USER, SERVER_B, ON_B);
    const marker = storedMarker();
    let deliver!: (s: FakeSubscription) => void;
    fake.pushManager.getSubscription.mockReturnValueOnce(
      new Promise((r) => (deliver = r)),
    );
    const work = enableDevicePush(onServerA, USER, KEY_A);
    await vi.waitFor(() =>
      expect(fake!.pushManager.getSubscription).toHaveBeenCalledTimes(1),
    );
    return { subB, marker, work, deliver: () => deliver(subB) };
  }

  it.each<[string, () => void]>([
    ["the account moves to server B", signInOnServerB],
    [
      "another account signs in",
      () => localStorage.setItem(USER_ID_KEY, OTHER),
    ],
  ])(
    "when %s, it ends off and leaves that subscription and its marker alone",
    async (_l, change) => {
      const { subB, marker, work, deliver } = await lookupPending();

      change();
      deliver();

      await expect(work).resolves.toEqual({ status: "off", error: "" });
      expect(subB.unsubscribe).not.toHaveBeenCalled();
      expect(fake!.current()).toBe(subB);
      expect(fake!.pushManager.subscribe).not.toHaveBeenCalled();
      expect(storedMarker()).toBe(marker);
      expect(localStorage.getItem(namespacedKey(OTHER, "pushEndpoint"))).toBe(
        null,
      );
      expectNothingRegistered();
    },
  );

  it("control: with the session unchanged it drops the foreign subscription and turns on", async () => {
    const { subB, work, deliver } = await lookupPending();

    deliver();

    await expect(work).resolves.toEqual({ status: "on", error: "" });
    expect(subB.unsubscribe).toHaveBeenCalledTimes(1);
    expect(fake!.pushManager.subscribe).toHaveBeenCalledTimes(1);
    expect(register).toHaveBeenCalledTimes(1);
    expect(readPushMarker(USER, SERVER_A)?.endpoint).toBe(
      fake!.created[0].endpoint,
    );
  });
});

describe("enableDevicePush with a subscription marked for another server", () => {
  it.each([
    ["another server's", 1, SERVER_B],
    ["control: this server's", 0, SERVER_A],
  ])(
    "a subscription with %s marker is dropped %i time(s) before subscribing; the new marker names this server",
    async (_l, dropped, markerServer) => {
      const existing = makeSubscription(ON_A, KEY_A);
      fake = installFakePush({ subscription: existing });
      writePushMarker(USER, markerServer, ON_A);

      await expect(enableDevicePush(onServerA, USER, KEY_A)).resolves.toEqual({
        status: "on",
        error: "",
      });

      expect(existing.unsubscribe).toHaveBeenCalledTimes(dropped);
      if (dropped) {
        expect(existing.unsubscribe.mock.invocationCallOrder[0]).toBeLessThan(
          fake.pushManager.subscribe.mock.invocationCallOrder[0],
        );
      }
      const registered = register.mock.calls[0][1].endpoint;
      expect(registered).toBe(fake.current()!.endpoint);
      expect(JSON.parse(storedMarker()!)).toMatchObject({
        endpoint: registered,
        server: SERVER_A,
      });
    },
  );
});
