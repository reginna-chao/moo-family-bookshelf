import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { ApiClient } from "@/api/client";
import { namespacedKey, USER_ID_KEY } from "@/hooks/authStorage";
import { disableDevicePush } from "@/hooks/disableDevicePush";
import { readPushMarker, writePushMarker } from "@/utils/pushMarker";
import {
  installFakePush,
  makeSubscription,
  makeVapidKey,
  type FakePush,
} from "../../helpers/fakePush";

/**
 * disableDevicePush (PWA) in a tab still bound to one server while the same account is now signed
 * in on another.
 *
 * A userId is the hash of the Readmoo email, so the same person signed in on server B keeps the
 * userId the stale tab on server A was opened with, and the push marker key (namespaced by userId)
 * is shared too. The stale tab's switch must not undo B's notifications: when the stored session's
 * server is not the one `apiClient` talks to — at the click, once the subscription lookup returns,
 * or when the server answers — it ends off and touches nothing: no `push.remove` sent to the old
 * server, no `unsubscribe`, no storage write (the marker B's enable wrote stays). The control row
 * pins that a session stored WITH a host, and a client on that same host, still disables normally,
 * so the negative rows cannot pass just because a stored host is never matched.
 *
 * With the session on this server, a marker that names another server is not this server's: the
 * disable sends the device subscription's own endpoint instead of the one that marker names, and
 * leaves that marker in storage (a control row with this server's marker sends its endpoint and
 * clears it).
 *
 * The userId-only rows (logout, another account) live in disableDevicePush.test.ts.
 */

const USER = "a".repeat(64);
const KEY = makeVapidKey(1);
const HOST_B = "https://api-b.example.com";
const ON_A = "https://push.example/a";
const ON_B = "https://push.example/b";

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
  await flush();
  fake?.uninstall();
  fake = null;
  localStorage.clear();
  vi.restoreAllMocks();
});

async function flush(): Promise<void> {
  await new Promise((r) => setTimeout(r, 0));
}

/** The same account signs in on server B (the stored host is all that changes). */
function signInOnServerB(): void {
  localStorage.setItem(namespacedKey(USER, "apiHost"), HOST_B);
}

/** Holds the next device-subscription lookup; `answer` settles it with the device's current one. */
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

/** Holds the next `push.remove`; `afterEach` resolves it if the case did not. */
function holdRemove() {
  let resolve!: () => void;
  remove.mockReturnValueOnce(new Promise<void>((r) => (resolve = r)));
  settlers.push(() => resolve());
  return { resolve: () => resolve() };
}

/** Every localStorage entry, to prove a step wrote nothing. */
function snapshotStorage(): Record<string, string | null> {
  const entries: Record<string, string | null> = {};
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i)!;
    entries[key] = localStorage.getItem(key);
  }
  return entries;
}

describe("disableDevicePush on a server the session no longer uses", () => {
  it("control: disables normally when the client is on the stored session's host", async () => {
    signInOnServerB();
    const subB = makeSubscription(ON_B, KEY);
    fake = installFakePush({ subscription: subB });
    writePushMarker(USER, SERVER_B, ON_B);

    await expect(disableDevicePush(clientOn(HOST_B), USER)).resolves.toEqual({
      status: "off",
      error: "",
    });
    expect(remove).toHaveBeenCalledWith(USER, ON_B);
    expect(subB.unsubscribe).toHaveBeenCalledTimes(1);
    expect(readPushMarker(USER, SERVER_B)).toBeNull();
  });

  it("a stale tab on server A touches nothing of the session on server B", async () => {
    signInOnServerB();
    const subB = makeSubscription(ON_B, KEY);
    fake = installFakePush({ subscription: subB });
    writePushMarker(USER, SERVER_B, ON_B);
    const before = snapshotStorage();

    await expect(disableDevicePush(onServerA, USER)).resolves.toEqual({
      status: "off",
      error: "",
    });

    expect(fake.pushManager.getSubscription).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    expect(subB.unsubscribe).not.toHaveBeenCalled();
    expect(fake.current()).toBe(subB);
    expect(readPushMarker(USER, SERVER_B)?.endpoint).toBe(ON_B);
    expect(snapshotStorage()).toEqual(before);
  });

  it("touches nothing when the account moved to server B during the subscription lookup", async () => {
    const sub = makeSubscription(ON_A, KEY);
    fake = installFakePush({ subscription: sub });
    writePushMarker(USER, SERVER_A, ON_A);
    const lookup = holdLookup(fake);
    const work = disableDevicePush(onServerA, USER);
    await flush();
    expect(fake.pushManager.getSubscription).toHaveBeenCalledTimes(1);

    signInOnServerB();
    const afterSwitch = snapshotStorage();
    lookup.answer();

    await expect(work).resolves.toEqual({ status: "off", error: "" });
    expect(remove).not.toHaveBeenCalled();
    expect(sub.unsubscribe).not.toHaveBeenCalled();
    expect(fake.current()).toBe(sub);
    expect(snapshotStorage()).toEqual(afterSwitch);
  });

  it("keeps the marker when the account moved to server B while the server decides", async () => {
    const sub = makeSubscription(ON_A, KEY);
    fake = installFakePush({ subscription: sub });
    writePushMarker(USER, SERVER_A, ON_A);
    sub.unsubscribe.mockResolvedValue(false);
    const held = holdRemove();
    const work = disableDevicePush(onServerA, USER);
    await flush();
    expect(remove).toHaveBeenCalledWith(USER, ON_A);

    // The marker is left as it was, so only the server check can stop the clear.
    signInOnServerB();
    held.resolve();

    await expect(work).resolves.toEqual({ status: "off", error: "" });
    expect(readPushMarker(USER, SERVER_A)?.endpoint).toBe(ON_A);
  });
});

describe("disableDevicePush with only another server's marker stored", () => {
  it.each([
    [
      "another server's marker: the device's endpoint is sent, the marker kept",
      SERVER_B,
      ON_A,
      true,
    ],
    [
      "control: this server's marker: its endpoint is sent, the marker cleared",
      SERVER_A,
      ON_B,
      false,
    ],
  ])("%s", async (_l, markerServer, sent, kept) => {
    const sub = makeSubscription(ON_A, KEY);
    fake = installFakePush({ subscription: sub });
    writePushMarker(USER, markerServer, ON_B);
    const marker = localStorage.getItem(namespacedKey(USER, "pushEndpoint"));

    await expect(disableDevicePush(onServerA, USER)).resolves.toEqual({
      status: "off",
      error: "",
    });

    expect(remove).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledWith(USER, sent);
    expect(sub.unsubscribe).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(namespacedKey(USER, "pushEndpoint"))).toBe(
      kept ? marker : null,
    );
  });
});
