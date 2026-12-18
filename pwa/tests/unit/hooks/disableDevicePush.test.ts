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
} from "../../helpers/fakePush";

/**
 * disableDevicePush (PWA): the work behind the 借閱通知 switch's `disable`.
 *
 * Both sides at once: the server is told (`push.remove`) and the device subscription found at the
 * click is unsubscribed side by side — the unsubscribe never waits for the server. Once the device
 * has unsubscribed (or held nothing to unsubscribe) the outcome is off at once and the server call
 * finishes in the background: a server that never answers cannot hold the switch busy, and a late
 * refusal is swallowed (no unhandled rejection). Only when the device could NOT unsubscribe
 * (`unsubscribe()` resolving `false` or throwing, or the device lookup throwing) does the server's
 * answer decide: off once it removed the subscription (or there was no endpoint to send), else the
 * switch stays `on` with DISABLE_FAILED and the marker kept, so the user can retry (also when
 * neither side answers within 10 s — disableDevicePush.timeout.test.ts). Each "does not
 * wait" case races the outcome against a 50 ms timer, so a regression shows as "still pending"
 * instead of a test timeout.
 *
 * Acts only on what it saw: it unsubscribes the subscription the lookup returned, never the
 * device's current one, and clears the marker only while the session is still this user's and the
 * marker still names the endpoint it read right after the lookup (or the looked-up one). A click
 * whose SESSION changed during the lookup (another tab signed out or switched accounts) ends off and
 * touches nothing — no unsubscribe, no server call, no storage write. A same-account marker
 * rewritten during the lookup (a resync or another tab rotated the address) does not change what is
 * removed: the subscription the lookup returned is the only one that can still deliver, so its
 * endpoint is sent, that marker cleared, and the switch still goes off. A marker rewritten after
 * that read (an enable while the server decides) survives, and a logout + another account's enable landing while the server call
 * is in flight is never undone. The same account signed in on another server is covered in
 * disableDevicePush.otherServer.test.ts.
 *
 * The server call this disable leaves running is tracked, so this same account's enable right after
 * waits for it before registering (`enableDevicePush.pendingRemoval.test.ts` covers that wait). Every
 * removal a case holds is therefore settled in `afterEach`, or the next case's enable would wait.
 */

const USER_A = "a".repeat(64);
const USER_B = "b".repeat(64);
const KEY = makeVapidKey(1);
const OLD = "https://push.example/old";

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
  localStorage.clear();
  localStorage.setItem(USER_ID_KEY, USER_A);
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

/** A's device: subscribed at OLD, marked as A's. */
function installMarkedDevice() {
  const sub = makeSubscription(OLD, KEY);
  fake = installFakePush({ subscription: sub });
  writePushMarker(USER_A, SERVER, OLD);
  return sub;
}

/** Holds the next `push.remove`; the returned handles settle it, else `afterEach` resolves it. */
function holdRemove() {
  const held: { resolve: () => void; reject: (e: Error) => void } = {
    resolve: () => {},
    reject: () => {},
  };
  remove.mockReturnValueOnce(
    new Promise<void>((resolve, reject) => {
      held.resolve = resolve;
      held.reject = reject;
    }),
  );
  settlers.push(() => held.resolve());
  return held;
}

async function flush(): Promise<void> {
  await new Promise((r) => setTimeout(r, 0));
}

/** The work's outcome, or "pending" when it has not settled within 50 ms (see the header). */
function settledOrPending<T>(work: Promise<T>): Promise<T | "pending"> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const pending = new Promise<"pending">((r) => {
    timer = setTimeout(() => r("pending"), 50);
  });
  return Promise.race([work, pending]).finally(() => clearTimeout(timer));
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

describe("disableDevicePush", () => {
  describe("both sides at once", () => {
    it("unsubscribes while the server call is still pending; a refused server call still ends off", async () => {
      const sub = installMarkedDevice();
      const held = holdRemove();

      const work = disableDevicePush(apiClient, USER_A);
      await flush();

      expect(remove).toHaveBeenCalledWith(USER_A, OLD);
      expect(sub.unsubscribe).toHaveBeenCalledTimes(1);
      held.reject(new Error("server down"));

      await expect(work).resolves.toEqual({ status: "off", error: "" });
      expect(readPushMarker(USER_A, SERVER)).toBeNull();
      expect(fake!.current()).toBeNull();
    });

    it("ends off when the server worked but the browser refused", async () => {
      const sub = installMarkedDevice();
      sub.unsubscribe.mockResolvedValue(false);

      await expect(disableDevicePush(apiClient, USER_A)).resolves.toEqual({
        status: "off",
        error: "",
      });
      expect(remove).toHaveBeenCalledWith(USER_A, OLD);
      expect(readPushMarker(USER_A, SERVER)).toBeNull();
    });

    it("ends off when the server refused and the device holds nothing to unsubscribe", async () => {
      fake = installFakePush();
      writePushMarker(USER_A, SERVER, OLD);
      remove.mockRejectedValue(new Error("server down"));

      await expect(disableDevicePush(apiClient, USER_A)).resolves.toEqual({
        status: "off",
        error: "",
      });
      expect(readPushMarker(USER_A, SERVER)).toBeNull();
    });
  });

  describe("both sides failed", () => {
    it.each<[string, (sub: ReturnType<typeof makeSubscription>) => void]>([
      [
        "unsubscribe resolves false",
        (sub) => sub.unsubscribe.mockResolvedValue(false),
      ],
      [
        "unsubscribe rejects",
        (sub) => sub.unsubscribe.mockRejectedValue(new Error("refused")),
      ],
      [
        "the device lookup throws",
        () =>
          fake!.pushManager.getSubscription.mockRejectedValue(
            new Error("no worker"),
          ),
      ],
    ])(
      "stays on with DISABLE_FAILED and keeps the marker when the server refuses and %s",
      async (_label, refuse) => {
        const sub = installMarkedDevice();
        refuse(sub);
        remove.mockRejectedValue(new Error("server down"));

        await expect(disableDevicePush(apiClient, USER_A)).resolves.toEqual({
          status: "on",
          error: DISABLE_FAILED,
        });
        expect(remove).toHaveBeenCalledWith(USER_A, OLD);
        expect(readPushMarker(USER_A, SERVER)?.endpoint).toBe(OLD);
      },
    );
  });

  describe("an account no longer signed in here", () => {
    it.each<[string, () => void]>([
      [
        "another account is signed in",
        () => localStorage.setItem(USER_ID_KEY, USER_B),
      ],
      ["no account is signed in", () => localStorage.removeItem(USER_ID_KEY)],
    ])(
      "touches nothing and ends off when %s (a stale tab)",
      async (_label, setSession) => {
        const subB = makeSubscription(OLD, KEY);
        fake = installFakePush({ subscription: subB });
        writePushMarker(USER_B, SERVER, OLD);
        setSession();

        await expect(disableDevicePush(apiClient, USER_A)).resolves.toEqual({
          status: "off",
          error: "",
        });

        expect(fake.pushManager.getSubscription).not.toHaveBeenCalled();
        expect(subB.unsubscribe).not.toHaveBeenCalled();
        expect(remove).not.toHaveBeenCalled();
        expect(readPushMarker(USER_B, SERVER)?.endpoint).toBe(OLD);
        expect(fake.current()).toBe(subB);
      },
    );
  });

  describe("acts only on what it saw at the click", () => {
    it("never unsubscribes another account's subscription made while the server call was pending", async () => {
      const subA = installMarkedDevice();
      const held = holdRemove();
      const work = disableDevicePush(apiClient, USER_A);
      await flush();

      // A logs out; B logs in on the same device and turns notifications on.
      localStorage.removeItem(USER_ID_KEY);
      localStorage.setItem(USER_ID_KEY, USER_B);
      await expect(enableDevicePush(apiClient, USER_B, KEY)).resolves.toEqual({
        status: "on",
        error: "",
      });
      const subB = fake!.current();
      expect(subB).not.toBeNull();
      expect(subB).not.toBe(subA);
      expect(readPushMarker(USER_B, SERVER)?.endpoint).toBe(subB!.endpoint);

      held.resolve();
      await work;

      expect(subB!.unsubscribe).not.toHaveBeenCalled();
      expect(fake!.current()).toBe(subB);
      expect(readPushMarker(USER_B, SERVER)?.endpoint).toBe(subB!.endpoint);
      expect(subA.unsubscribe).toHaveBeenCalledTimes(1);
    });

    it("lets this account's enable made while the server call is pending register only after it, keeping its marker", async () => {
      installMarkedDevice();
      const held = holdRemove();
      await expect(disableDevicePush(apiClient, USER_A)).resolves.toEqual({
        status: "off",
        error: "",
      });

      const enabling = enableDevicePush(apiClient, USER_A, KEY);
      await expect(settledOrPending(enabling)).resolves.toBe("pending");
      expect(register).not.toHaveBeenCalled();

      held.resolve();
      await expect(enabling).resolves.toEqual({ status: "on", error: "" });

      const fresh = fake!.current();
      expect(fresh?.endpoint).not.toBe(OLD);
      expect(register).toHaveBeenCalledTimes(1);
      expect(readPushMarker(USER_A, SERVER)?.endpoint).toBe(fresh!.endpoint);
      expect(fresh!.unsubscribe).not.toHaveBeenCalled();
    });
  });

  describe("off once the device unsubscribed, without waiting for the server", () => {
    it("ends off with the marker cleared while the server never answers", async () => {
      const sub = installMarkedDevice();
      holdRemove();

      await expect(
        settledOrPending(disableDevicePush(apiClient, USER_A)),
      ).resolves.toEqual({ status: "off", error: "" });
      expect(sub.unsubscribe).toHaveBeenCalledTimes(1);
      expect(remove).toHaveBeenCalledWith(USER_A, OLD);
      expect(readPushMarker(USER_A, SERVER)).toBeNull();
    });

    it("ends off without waiting when the device holds no subscription", async () => {
      fake = installFakePush();
      writePushMarker(USER_A, SERVER, OLD);
      holdRemove();

      await expect(
        settledOrPending(disableDevicePush(apiClient, USER_A)),
      ).resolves.toEqual({ status: "off", error: "" });
      expect(remove).toHaveBeenCalledWith(USER_A, OLD);
      expect(readPushMarker(USER_A, SERVER)).toBeNull();
    });

    it("swallows a server refusal that arrives after the outcome", async () => {
      installMarkedDevice();
      const held = holdRemove();
      const unhandled: unknown[] = [];
      const onUnhandled = (reason: unknown) => unhandled.push(reason);
      process.on("unhandledRejection", onUnhandled);
      try {
        await expect(
          settledOrPending(disableDevicePush(apiClient, USER_A)),
        ).resolves.toEqual({ status: "off", error: "" });

        held.reject(new Error("server down"));
        await flush();
        await flush();

        expect(unhandled).toEqual([]);
        expect(readPushMarker(USER_A, SERVER)).toBeNull();
      } finally {
        process.off("unhandledRejection", onUnhandled);
      }
    });
  });

  describe("the device could not unsubscribe: the server decides", () => {
    it.each<[string, (sub: ReturnType<typeof makeSubscription>) => void]>([
      [
        "unsubscribe resolves false",
        (sub) => sub.unsubscribe.mockResolvedValue(false),
      ],
      [
        "unsubscribe rejects",
        (sub) => sub.unsubscribe.mockRejectedValue(new Error("refused")),
      ],
      [
        "the device lookup throws",
        () =>
          fake!.pushManager.getSubscription.mockRejectedValue(
            new Error("no worker"),
          ),
      ],
    ])(
      "waits for the server when %s, and ends off once it removed the subscription",
      async (_label, refuse) => {
        const sub = installMarkedDevice();
        refuse(sub);
        const held = holdRemove();

        const work = disableDevicePush(apiClient, USER_A);
        await expect(settledOrPending(work)).resolves.toBe("pending");
        expect(readPushMarker(USER_A, SERVER)?.endpoint).toBe(OLD);

        held.resolve();
        await expect(work).resolves.toEqual({ status: "off", error: "" });
        expect(remove).toHaveBeenCalledWith(USER_A, OLD);
        expect(readPushMarker(USER_A, SERVER)).toBeNull();
      },
    );

    it("ends off without a server call when the lookup throws and no endpoint is known", async () => {
      fake = installFakePush();
      fake.pushManager.getSubscription.mockRejectedValue(
        new Error("no worker"),
      );

      await expect(disableDevicePush(apiClient, USER_A)).resolves.toEqual({
        status: "off",
        error: "",
      });
      expect(remove).not.toHaveBeenCalled();
    });
  });

  describe("session changed during the subscription lookup", () => {
    it("unsubscribes and tells the server when nothing changed during a held lookup", async () => {
      const sub = installMarkedDevice();
      const lookup = holdLookup(fake!);
      const work = disableDevicePush(apiClient, USER_A);
      await flush();

      lookup.answer();

      await expect(work).resolves.toEqual({ status: "off", error: "" });
      expect(sub.unsubscribe).toHaveBeenCalledTimes(1);
      expect(remove).toHaveBeenCalledWith(USER_A, OLD);
      expect(readPushMarker(USER_A, SERVER)).toBeNull();
    });

    it.each<[string, () => void]>([
      [
        "another account signed in and marked its own subscription",
        () => {
          localStorage.setItem(USER_ID_KEY, USER_B);
          writePushMarker(USER_B, SERVER, OLD);
        },
      ],
      ["this account signed out", () => localStorage.removeItem(USER_ID_KEY)],
    ])("ends off and touches nothing when %s", async (_label, change) => {
      const sub = installMarkedDevice();
      const lookup = holdLookup(fake!);
      const work = disableDevicePush(apiClient, USER_A);
      await flush();
      expect(fake!.pushManager.getSubscription).toHaveBeenCalledTimes(1);

      change();
      const storageAfterChange = snapshotStorage();
      lookup.answer();

      await expect(work).resolves.toEqual({ status: "off", error: "" });
      expect(sub.unsubscribe).not.toHaveBeenCalled();
      expect(remove).not.toHaveBeenCalled();
      expect(fake!.current()).toBe(sub);
      expect(snapshotStorage()).toEqual(storageAfterChange);
    });

    it("keeps the other account's marker when the session switched during the lookup", async () => {
      installMarkedDevice();
      const lookup = holdLookup(fake!);
      const work = disableDevicePush(apiClient, USER_A);
      await flush();

      localStorage.setItem(USER_ID_KEY, USER_B);
      writePushMarker(USER_B, SERVER, "https://push.example/b");
      lookup.answer();
      await work;

      expect(readPushMarker(USER_B, SERVER)?.endpoint).toBe(
        "https://push.example/b",
      );
      expect(readPushMarker(USER_A, SERVER)?.endpoint).toBe(OLD);
    });
  });

  describe("this account's marker rotated during the subscription lookup", () => {
    it("removes the rotated address the device now holds, unsubscribes it once and ends off", async () => {
      const old = installMarkedDevice();
      const lookup = holdLookup(fake!);
      const work = disableDevicePush(apiClient, USER_A);
      await flush();

      // A resync in another tab re-subscribed the device and marked the new address.
      const rotated = await fake!.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: Uint8Array.from(Buffer.from(KEY, "base64url")),
      });
      writePushMarker(USER_A, SERVER, rotated.endpoint);
      lookup.answer();

      await expect(work).resolves.toEqual({ status: "off", error: "" });
      expect(rotated.unsubscribe).toHaveBeenCalledTimes(1);
      expect(old.unsubscribe).not.toHaveBeenCalled();
      expect(remove).toHaveBeenCalledTimes(1);
      expect(remove).toHaveBeenCalledWith(USER_A, rotated.endpoint);
      expect(readPushMarker(USER_A, SERVER)).toBeNull();
      expect(fake!.current()).toBeNull();
    });

    it("removes the looked-up subscription's address, not the rewritten marker's, unsubscribes it once and clears that marker", async () => {
      const sub = installMarkedDevice();
      const lookup = holdLookup(fake!);
      const work = disableDevicePush(apiClient, USER_A);
      await flush();

      writePushMarker(USER_A, SERVER, "https://push.example/other-tab");
      lookup.answer();

      await expect(work).resolves.toEqual({ status: "off", error: "" });
      expect(sub.unsubscribe).toHaveBeenCalledTimes(1);
      expect(remove).toHaveBeenCalledTimes(1);
      expect(remove).toHaveBeenCalledWith(USER_A, OLD);
      expect(readPushMarker(USER_A, SERVER)).toBeNull();
    });
  });

  describe("session or marker changed while the server decides", () => {
    it("never clears a marker after the session switched to another account", async () => {
      const sub = installMarkedDevice();
      sub.unsubscribe.mockResolvedValue(false);
      const held = holdRemove();
      const work = disableDevicePush(apiClient, USER_A);
      await flush();
      expect(remove).toHaveBeenCalledWith(USER_A, OLD);

      localStorage.setItem(USER_ID_KEY, USER_B);
      writePushMarker(USER_B, SERVER, "https://push.example/b");
      held.resolve();

      await expect(work).resolves.toEqual({ status: "off", error: "" });
      expect(readPushMarker(USER_B, SERVER)?.endpoint).toBe(
        "https://push.example/b",
      );
      expect(readPushMarker(USER_A, SERVER)?.endpoint).toBe(OLD);
    });

    it("keeps this account's new marker written while the server decides", async () => {
      const sub = installMarkedDevice();
      sub.unsubscribe.mockResolvedValue(false);
      const held = holdRemove();
      const work = disableDevicePush(apiClient, USER_A);
      await flush();

      writePushMarker(USER_A, SERVER, "https://push.example/other-tab");
      held.resolve();

      await expect(work).resolves.toEqual({ status: "off", error: "" });
      expect(readPushMarker(USER_A, SERVER)?.endpoint).toBe(
        "https://push.example/other-tab",
      );
    });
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
