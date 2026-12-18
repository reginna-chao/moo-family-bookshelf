import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { ApiClient } from "@/api/client";
import { namespacedKey, USER_ID_KEY } from "@/hooks/authStorage";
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
 * enableDevicePush (PWA) when the stored session moves to another login while the 借閱通知 enable is
 * mid-flight — the same account on another server, or another account — at two points.
 *
 * During the drop of a foreign subscription: the session is re-checked once that `unsubscribe()`
 * settled, and a moved session ends off (no error) without subscribing — `subscribe()` could hand
 * back the new session's own subscription — and with nothing marked or registered. Control: an
 * unchanged session subscribes and turns on.
 *
 * During `subscribe()`: a moved session ends off without registering, and the subscription it got is
 * cancelled UNLESS the session stored now has a marker, for that session's own server, naming it
 * (servers sharing a VAPID key get the same subscription back, so it may be the new login's). A
 * claimed one stays subscribed and its marker untouched; an unclaimed one — no session, no marker,
 * a marker naming another endpoint, another server's marker, or a marker under another userId than
 * the one stored — is cancelled as before.
 */

const USER = "a".repeat(64);
const OTHER = "b".repeat(64);
const KEY_A = makeVapidKey(1);
const KEY_B = makeVapidKey(2);
const HOST_B = "https://api-b.example.com";
const FOREIGN = "https://push.example/foreign";
const HANDED = "https://push.example/handed";
const LEFT_SESSION = { status: "off", error: "" };

let fake: FakePush | null = null;
const getConfig = vi.fn();
const register = vi.fn();
const remove = vi.fn();
const onServerA = {
  push: { getConfig, register, remove },
  // No apiHost is stored, so the session is on the default server (`sessionMatches`).
  getEndpoint: () => new ApiClient().getEndpoint(),
} as unknown as ApiClient;
const SERVER_A = onServerA.getEndpoint();
const SERVER_B = new ApiClient(HOST_B).getEndpoint();

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem(USER_ID_KEY, USER);
  register.mockReset().mockResolvedValue(undefined);
  remove.mockReset().mockResolvedValue(undefined);
});

afterEach(() => {
  fake?.uninstall();
  fake = null;
  localStorage.clear();
  vi.restoreAllMocks();
});

function signInOnServerB(userId: string): void {
  localStorage.setItem(USER_ID_KEY, userId);
  localStorage.setItem(namespacedKey(userId, "apiHost"), HOST_B);
}

/** The raw stored marker under `userId`'s key, whichever server it names. */
function storedMarker(userId: string): string | null {
  return localStorage.getItem(namespacedKey(userId, "pushEndpoint"));
}

describe("enableDevicePush when the session moves while a foreign subscription is dropped", () => {
  /** The device holds an unmarked subscription; its `unsubscribe()` is held. */
  async function dropPending() {
    const foreign = makeSubscription(FOREIGN, KEY_B);
    fake = installFakePush({ subscription: foreign });
    let answer!: (ok: boolean) => void;
    foreign.unsubscribe.mockReturnValueOnce(
      new Promise<boolean>((r) => (answer = r)),
    );
    const work = enableDevicePush(onServerA, USER, KEY_A);
    await vi.waitFor(() =>
      expect(foreign.unsubscribe).toHaveBeenCalledTimes(1),
    );
    return { work, answer };
  }

  it.each<[string, () => void]>([
    ["the same account signs in on server B", () => signInOnServerB(USER)],
    [
      "another account signs in",
      () => localStorage.setItem(USER_ID_KEY, OTHER),
    ],
    ["the user logs out", () => localStorage.removeItem(USER_ID_KEY)],
  ])(
    "when %s, ends off without subscribing, marking or registering",
    async (_label, move) => {
      const { work, answer } = await dropPending();

      move();
      answer(true);

      await expect(work).resolves.toEqual(LEFT_SESSION);
      expect(fake!.pushManager.subscribe).not.toHaveBeenCalled();
      expect(register).not.toHaveBeenCalled();
      expect(storedMarker(USER)).toBeNull();
      expect(storedMarker(OTHER)).toBeNull();
    },
  );

  it("control: with the session unchanged, subscribes and turns on", async () => {
    const { work, answer } = await dropPending();

    answer(true);

    await expect(work).resolves.toEqual({ status: "on", error: "" });
    expect(fake!.pushManager.subscribe).toHaveBeenCalledTimes(1);
    expect(register).toHaveBeenCalledTimes(1);
    expect(readPushMarker(USER, SERVER_A)?.endpoint).toBe(
      fake!.created[0].endpoint,
    );
  });
});

describe("enableDevicePush when the session moves while subscribing", () => {
  /** `subscribe()` is held; `deliver` answers it with `handed`. */
  async function subscribePending() {
    fake = installFakePush();
    let deliver!: (s: FakeSubscription) => void;
    fake.pushManager.subscribe.mockReturnValueOnce(
      new Promise((r) => (deliver = r)),
    );
    const work = enableDevicePush(onServerA, USER, KEY_A);
    await vi.waitFor(() =>
      expect(fake!.pushManager.subscribe).toHaveBeenCalledTimes(1),
    );
    return { work, deliver };
  }

  it.each<[string, () => { userId: string; server: string }]>([
    [
      "the same account on server B, whose enable marked it",
      () => {
        signInOnServerB(USER);
        writePushMarker(USER, SERVER_B, HANDED);
        return { userId: USER, server: SERVER_B };
      },
    ],
    [
      "another account on this server, whose enable marked it",
      () => {
        localStorage.setItem(USER_ID_KEY, OTHER);
        writePushMarker(OTHER, SERVER_A, HANDED);
        return { userId: OTHER, server: SERVER_A };
      },
    ],
    [
      "another account on server B, whose enable marked it",
      () => {
        signInOnServerB(OTHER);
        writePushMarker(OTHER, SERVER_B, HANDED);
        return { userId: OTHER, server: SERVER_B };
      },
    ],
  ])(
    "keeps a subscription claimed by %s, its marker untouched",
    async (_label, handOver) => {
      const { work, deliver } = await subscribePending();
      const handed = makeSubscription(HANDED, KEY_A);

      const { userId, server } = handOver();
      const marker = storedMarker(userId);
      deliver(handed);

      await expect(work).resolves.toEqual(LEFT_SESSION);
      expect(handed.unsubscribe).not.toHaveBeenCalled();
      expect(storedMarker(userId)).toBe(marker);
      expect(readPushMarker(userId, server)?.endpoint).toBe(HANDED);
      expect(register).not.toHaveBeenCalled();
    },
  );

  it.each<[string, () => void]>([
    ["the user logged out", () => localStorage.removeItem(USER_ID_KEY)],
    ["server B's session has no marker", () => signInOnServerB(USER)],
    [
      "server B's marker names another endpoint",
      () => {
        signInOnServerB(USER);
        writePushMarker(USER, SERVER_B, "https://push.example/b-own");
      },
    ],
    [
      "the marker naming it is for this server, not the stored session's server B",
      () => {
        signInOnServerB(USER);
        writePushMarker(USER, SERVER_A, HANDED);
      },
    ],
    [
      "the marker naming it is under this account while another account is signed in",
      () => {
        localStorage.setItem(USER_ID_KEY, OTHER);
        writePushMarker(USER, SERVER_A, HANDED);
      },
    ],
  ])("cancels an unclaimed subscription when %s", async (_label, move) => {
    const { work, deliver } = await subscribePending();
    const handed = makeSubscription(HANDED, KEY_A);

    move();
    deliver(handed);

    await expect(work).resolves.toEqual(LEFT_SESSION);
    expect(handed.unsubscribe).toHaveBeenCalledTimes(1);
    expect(register).not.toHaveBeenCalled();
  });
});
