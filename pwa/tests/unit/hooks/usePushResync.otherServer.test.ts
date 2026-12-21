import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { ApiClient } from "@/api/client";
import { namespacedKey, USER_ID_KEY } from "@/hooks/authStorage";
import { usePushResync } from "@/hooks/usePushResync";
import { readPushMarker, writePushMarker } from "@/utils/pushMarker";
import {
  installFakePush,
  makeSubscription,
  makeVapidKey,
  type FakePush,
  type FakeSubscription,
} from "../../helpers/fakePush";

/**
 * usePushResync (PWA) and the server a marker names.
 *
 * The marker is bound to the API server it was registered with, because the same email on another
 * server has the same userId (and so the same marker key). A resync on server A therefore treats a
 * subscription whose marker names server B, or an older marker with no server at all, exactly like
 * an unmarked one: it is unsubscribed and never registered, and that marker is left in storage
 * (the resync only ever refreshes its own server's marker). With no subscription on the device, no
 * marker of any server can hold, so whatever is stored is dropped. Likewise, with the session left
 * alone, server B's marker or an older one written while the register is in flight is left exactly
 * as written: the refresh only ever replaces the very marker it read.
 *
 * The stored session (`sessionMatches`: same userId AND the stored host resolves to the client's
 * server) is re-checked once the subscription lookup returns, once the server key arrives and once
 * the register answers. A change at any of these — the same account signed in on server B, another
 * account, a logout — leaves everything as it is: no unsubscribe, no further request, no storage
 * write; a marker server B's enable wrote meanwhile survives. Each row has a control with the
 * session left alone, so the negative rows cannot pass because the setup never reaches the step.
 * The single-server rules are in usePushResync.test.ts.
 */

const USER = "a".repeat(64);
const OTHER_USER = "b".repeat(64);
const KEY_A = makeVapidKey(1);
const KEY_B = makeVapidKey(2);
const HOST_B = "https://api-b.example.com";
const DAY = 24 * 60 * 60 * 1000;
const ENDPOINT = "https://push.example/a";
const MARKER_KEY = namespacedKey(USER, "pushEndpoint");

let fake: FakePush | null = null;
const getConfig = vi.fn();
const register = vi.fn();
const apiClient = {
  push: { getConfig, register, remove: vi.fn() },
  // No apiHost is stored, so the session is on the default server (`sessionMatches`).
  getEndpoint: () => new ApiClient().getEndpoint(),
} as unknown as ApiClient;
const SERVER = apiClient.getEndpoint();
const SERVER_B = new ApiClient(HOST_B).getEndpoint();

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem(USER_ID_KEY, USER);
  getConfig.mockReset().mockResolvedValue({ vapidPublicKey: KEY_A });
  register.mockReset().mockResolvedValue(undefined);
});

afterEach(() => {
  fake?.uninstall();
  fake = null;
  localStorage.clear();
  vi.restoreAllMocks();
});

function subscribed(key = KEY_A): FakeSubscription {
  const sub = makeSubscription(ENDPOINT, key);
  fake = installFakePush({ subscription: sub });
  return sub;
}

/** Let the effect's async chain run to its end. */
async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
}

function render() {
  return renderHook(() => usePushResync(apiClient, USER, "tok"));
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

const sessionChanges: [string, (() => void) | null][] = [
  ["control: the session is unchanged", null],
  [
    "the same account signs in on server B",
    () => localStorage.setItem(namespacedKey(USER, "apiHost"), HOST_B),
  ],
  [
    "another account signs in",
    () => localStorage.setItem(USER_ID_KEY, OTHER_USER),
  ],
  ["the user logs out", () => localStorage.removeItem(USER_ID_KEY)],
];

describe("usePushResync and the server a marker names", () => {
  it.each<[string, () => void]>([
    [
      "another server's marker",
      () => writePushMarker(USER, SERVER_B, ENDPOINT, Date.now() - 8 * DAY),
    ],
    [
      "an older marker without a server",
      () =>
        localStorage.setItem(
          MARKER_KEY,
          JSON.stringify({ endpoint: ENDPOINT, at: Date.now() - 8 * DAY }),
        ),
    ],
  ])(
    "a subscription with %s is unsubscribed, never registered, and that marker kept",
    async (_l, mark) => {
      const sub = subscribed();
      mark();
      const stored = localStorage.getItem(MARKER_KEY);

      render();

      await waitFor(() => expect(sub.unsubscribe).toHaveBeenCalledTimes(1));
      await settle();
      expect(getConfig).not.toHaveBeenCalled();
      expect(register).not.toHaveBeenCalled();
      expect(localStorage.getItem(MARKER_KEY)).toBe(stored);
    },
  );

  it("control: the same stale marker naming this server is registered again", async () => {
    const sub = subscribed();
    // This login's tag ("tok"), so the age is what triggers the register.
    writePushMarker(USER, SERVER, ENDPOINT, Date.now() - 8 * DAY, "tok");

    render();

    await waitFor(() => expect(register).toHaveBeenCalledTimes(1));
    await settle();
    expect(sub.unsubscribe).not.toHaveBeenCalled();
    expect(readPushMarker(USER, SERVER)?.at).toBeGreaterThan(Date.now() - DAY);
  });

  it("drops another server's marker when the device holds no subscription", async () => {
    fake = installFakePush();
    writePushMarker(USER, SERVER_B, ENDPOINT, 1);

    render();

    await waitFor(() => expect(localStorage.getItem(MARKER_KEY)).toBeNull());
    expect(getConfig).not.toHaveBeenCalled();
    expect(register).not.toHaveBeenCalled();
  });

  describe("the session changes while the subscription lookup is pending", () => {
    it.each(sessionChanges)(
      "with a stale-marked subscription, when %s",
      async (_l, change) => {
        const sub = subscribed();
        writePushMarker(USER, SERVER, ENDPOINT, Date.now() - 8 * DAY);
        const lookup = holdLookup(fake!);
        render();
        await waitFor(() =>
          expect(fake!.pushManager.getSubscription).toHaveBeenCalled(),
        );

        change?.();
        const before = snapshotStorage();
        lookup.answer();
        await settle();

        if (!change) {
          await waitFor(() => expect(register).toHaveBeenCalledTimes(1));
          return;
        }
        expect(getConfig).not.toHaveBeenCalled();
        expect(register).not.toHaveBeenCalled();
        expect(sub.unsubscribe).not.toHaveBeenCalled();
        expect(snapshotStorage()).toEqual(before);
      },
    );

    it.each(sessionChanges)(
      "with an unmarked subscription, when %s",
      async (_l, change) => {
        const sub = subscribed();
        const lookup = holdLookup(fake!);
        render();
        await waitFor(() =>
          expect(fake!.pushManager.getSubscription).toHaveBeenCalled(),
        );

        change?.();
        lookup.answer();
        await settle();

        expect(sub.unsubscribe).toHaveBeenCalledTimes(change ? 0 : 1);
      },
    );

    it.each(sessionChanges)(
      "with no subscription and a marker, when %s",
      async (_l, change) => {
        fake = installFakePush();
        writePushMarker(USER, SERVER, ENDPOINT, 1);
        const lookup = holdLookup(fake);
        render();
        await waitFor(() =>
          expect(fake!.pushManager.getSubscription).toHaveBeenCalled(),
        );

        change?.();
        lookup.answer();
        await settle();

        if (change) {
          expect(localStorage.getItem(MARKER_KEY)).not.toBeNull();
        } else {
          expect(localStorage.getItem(MARKER_KEY)).toBeNull();
        }
      },
    );
  });

  describe("the session changes while the server key is read", () => {
    it.each(sessionChanges)(
      "a stale mark is not registered again when %s",
      async (_l, change) => {
        subscribed();
        writePushMarker(USER, SERVER, ENDPOINT, Date.now() - 8 * DAY);
        let answer!: (v: unknown) => void;
        getConfig.mockReturnValue(new Promise((r) => (answer = r)));
        render();
        await waitFor(() => expect(getConfig).toHaveBeenCalled());

        change?.();
        const before = snapshotStorage();
        answer({ vapidPublicKey: KEY_A });
        await settle();

        if (!change) {
          await waitFor(() => expect(register).toHaveBeenCalledTimes(1));
          return;
        }
        expect(register).not.toHaveBeenCalled();
        expect(snapshotStorage()).toEqual(before);
      },
    );

    it.each(sessionChanges)(
      "a subscription made with an old key is kept, marker and all, when %s",
      async (_l, change) => {
        const sub = subscribed(KEY_B);
        writePushMarker(USER, SERVER, ENDPOINT, 1);
        let answer!: (v: unknown) => void;
        getConfig.mockReturnValue(new Promise((r) => (answer = r)));
        render();
        await waitFor(() => expect(getConfig).toHaveBeenCalled());

        change?.();
        answer({ vapidPublicKey: KEY_A });
        await settle();

        expect(sub.unsubscribe).toHaveBeenCalledTimes(change ? 0 : 1);
        if (change) {
          expect(readPushMarker(USER, SERVER)?.endpoint).toBe(ENDPOINT);
        } else {
          expect(localStorage.getItem(MARKER_KEY)).toBeNull();
        }
      },
    );
  });

  describe("the session changes while the register is in flight", () => {
    async function registerPending() {
      subscribed();
      writePushMarker(USER, SERVER, ENDPOINT, 1);
      let done!: () => void;
      register.mockReturnValue(new Promise<void>((r) => (done = r)));
      render();
      await waitFor(() => expect(register).toHaveBeenCalledTimes(1));
      return { done: () => done() };
    }

    it.each(sessionChanges)(
      "the mark is not refreshed when %s",
      async (_l, change) => {
        const { done } = await registerPending();

        change?.();
        done();
        await settle();

        const stored = JSON.parse(localStorage.getItem(MARKER_KEY)!);
        if (change) {
          expect(stored).toEqual({ endpoint: ENDPOINT, at: 1, server: SERVER });
        } else {
          expect(stored.server).toBe(SERVER);
          expect(stored.at).toBeGreaterThan(1);
        }
      },
    );

    it("a marker server B's enable wrote meanwhile survives", async () => {
      const { done } = await registerPending();

      localStorage.setItem(namespacedKey(USER, "apiHost"), HOST_B);
      const markerB = writePushMarker(
        USER,
        SERVER_B,
        "https://push.example/b",
        42,
      );
      done();
      await settle();

      expect(readPushMarker(USER, SERVER_B)).toEqual(markerB);
      expect(readPushMarker(USER, SERVER)).toBeNull();
    });
  });

  describe("a marker not this server's appears while the register is in flight", () => {
    it.each<[string, () => void]>([
      [
        "server B's marker",
        () => writePushMarker(USER, SERVER_B, "https://push.example/b", 42),
      ],
      [
        "an older marker without a server",
        () =>
          localStorage.setItem(
            MARKER_KEY,
            JSON.stringify({ endpoint: ENDPOINT, at: 42 }),
          ),
      ],
    ])("%s is left exactly as written", async (_l, write) => {
      subscribed();
      writePushMarker(USER, SERVER, ENDPOINT, 1);
      let done!: () => void;
      register.mockReturnValue(new Promise<void>((r) => (done = r)));
      render();
      await waitFor(() => expect(register).toHaveBeenCalledTimes(1));

      write();
      const stored = localStorage.getItem(MARKER_KEY);
      done();
      await settle();

      expect(stored).not.toBeNull();
      expect(localStorage.getItem(MARKER_KEY)).toBe(stored);
    });
  });
});
