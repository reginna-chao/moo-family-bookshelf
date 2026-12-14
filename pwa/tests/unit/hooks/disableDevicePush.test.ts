import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { ApiClient } from "@/api/client";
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
 * click is unsubscribed side by side — the unsubscribe never waits for the server. Off as soon as
 * either side worked; a side with nothing to clean (no endpoint to send, no device subscription)
 * counts as worked. Only when BOTH fail — the server refuses AND the browser refuses
 * (`unsubscribe()` resolving `false` or throwing, or the device lookup throwing) — does the switch
 * stay `on` with DISABLE_FAILED and the marker kept, so the user can retry.
 *
 * Acts only on what it saw at the click: it unsubscribes the subscription it captured, never the
 * device's current one, and clears the marker only while the session is still this user's and the
 * marker still names the endpoint it started from. So a logout + another account's enable, or this
 * same account's new enable, landing while the server call is in flight is never undone.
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
} as unknown as ApiClient;

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem(USER_ID_KEY, USER_A);
  register.mockReset().mockResolvedValue(undefined);
  remove.mockReset().mockResolvedValue(undefined);
});

afterEach(() => {
  fake?.uninstall();
  fake = null;
  localStorage.clear();
  vi.restoreAllMocks();
});

/** A's device: subscribed at OLD, marked as A's. */
function installMarkedDevice() {
  const sub = makeSubscription(OLD, KEY);
  fake = installFakePush({ subscription: sub });
  writePushMarker(USER_A, OLD);
  return sub;
}

/** Holds the next `push.remove`; the returned handles settle it. */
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
  return held;
}

async function flush(): Promise<void> {
  await new Promise((r) => setTimeout(r, 0));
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
      expect(readPushMarker(USER_A)).toBeNull();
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
      expect(readPushMarker(USER_A)).toBeNull();
    });

    it("ends off when the server refused and the device holds nothing to unsubscribe", async () => {
      fake = installFakePush();
      writePushMarker(USER_A, OLD);
      remove.mockRejectedValue(new Error("server down"));

      await expect(disableDevicePush(apiClient, USER_A)).resolves.toEqual({
        status: "off",
        error: "",
      });
      expect(readPushMarker(USER_A)).toBeNull();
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
        expect(readPushMarker(USER_A)?.endpoint).toBe(OLD);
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
        writePushMarker(USER_B, OLD);
        setSession();

        await expect(disableDevicePush(apiClient, USER_A)).resolves.toEqual({
          status: "off",
          error: "",
        });

        expect(fake.pushManager.getSubscription).not.toHaveBeenCalled();
        expect(subB.unsubscribe).not.toHaveBeenCalled();
        expect(remove).not.toHaveBeenCalled();
        expect(readPushMarker(USER_B)?.endpoint).toBe(OLD);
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
      expect(readPushMarker(USER_B)?.endpoint).toBe(subB!.endpoint);

      held.resolve();
      await work;

      expect(subB!.unsubscribe).not.toHaveBeenCalled();
      expect(fake!.current()).toBe(subB);
      expect(readPushMarker(USER_B)?.endpoint).toBe(subB!.endpoint);
      expect(subA.unsubscribe).toHaveBeenCalledTimes(1);
    });

    it("keeps the marker of this account's own enable made while the server call was pending", async () => {
      installMarkedDevice();
      const held = holdRemove();
      const work = disableDevicePush(apiClient, USER_A);
      await flush();

      await expect(enableDevicePush(apiClient, USER_A, KEY)).resolves.toEqual({
        status: "on",
        error: "",
      });
      const fresh = fake!.current();
      expect(fresh?.endpoint).not.toBe(OLD);

      held.resolve();
      await expect(work).resolves.toEqual({ status: "off", error: "" });

      expect(readPushMarker(USER_A)?.endpoint).toBe(fresh!.endpoint);
      expect(fresh!.unsubscribe).not.toHaveBeenCalled();
      expect(fake!.current()).toBe(fresh);
    });
  });
});
