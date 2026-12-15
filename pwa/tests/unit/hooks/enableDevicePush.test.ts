import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { ApiClient } from "@/api/client";
import { USER_ID_KEY } from "@/hooks/authStorage";
import { enableDevicePush } from "@/hooks/enableDevicePush";
import { ENABLE_FAILED } from "@/utils/borrowNotificationMessages";
import { readPushMarker, writePushMarker } from "@/utils/pushMarker";
import {
  installFakePush,
  makeSubscription,
  makeVapidKey,
  type FakePush,
  type FakeSubscription,
} from "../../helpers/fakePush";

/**
 * enableDevicePush (PWA): the work behind the 借閱通知 switch's `enable`.
 *
 * Session re-check: the stored session (`USER_ID_KEY`) must still be the
 * enabling user's after the permission prompt resolves AND after `subscribe`
 * resolves. A logout (key removed), another account's login (key rewritten) or
 * an unreadable storage in between ends the run as `{ status: "off", error: "" }`
 * with nothing left for the old user: after the prompt, nothing further runs (no
 * subscribe, no foreign subscription dropped); after subscribing, the new
 * subscription is unsubscribed (a refused unsubscribe is swallowed). In both
 * cases no marker is written and the server is never asked to register. The same
 * account signed in on another server is covered in
 * enableDevicePush.otherServer.test.ts.
 *
 * The full enable flow with an unchanged session (foreign-subscription drop,
 * marker-before-PUT, failure copy) is covered through the hook in
 * useBorrowNotifications.test.ts; the control rows here only prove the setup
 * reaches `on` when the session is left alone.
 *
 * Dropping a subscription this call did not make (no marker of this user for
 * this server, another server's marker, or another server key) calls its
 * `unsubscribe()` before anything is subscribed. Per the Push API spec, `true`
 * means it deactivated it and `false` that it was already deactivated: both go
 * on to subscribe, register the new endpoint and turn on. A rejection (it could
 * not) ends `{ status: "off", error: ENABLE_FAILED }` with nothing subscribed or
 * registered. This user's own subscription is never unsubscribed.
 */

const USER = "a".repeat(64);
const OTHER = "b".repeat(64);
const KEY = makeVapidKey(1);
const OLD_KEY = makeVapidKey(2);
const FOREIGN = "https://push.example/foreign";
const FRESH = "https://push.example/fresh";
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
const SERVER_B = new ApiClient("https://api-b.example.com").getEndpoint();

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem(USER_ID_KEY, USER);
  register.mockReset().mockResolvedValue(undefined);
});

afterEach(() => {
  fake?.uninstall();
  fake = null;
  localStorage.clear();
  vi.restoreAllMocks();
});

/** The getItem spy of the "unreadable" row, restored before the markers are read back. */
let unreadable: { mockRestore: () => void } | null = null;

const sessionChanges: [string, () => void][] = [
  ["the user logs out", () => localStorage.removeItem(USER_ID_KEY)],
  ["another account logs in", () => localStorage.setItem(USER_ID_KEY, OTHER)],
  [
    "the stored session becomes unreadable",
    () => {
      unreadable = vi
        .spyOn(Storage.prototype, "getItem")
        .mockImplementation(() => {
          throw new Error("SecurityError");
        });
    },
  ],
];

function expectNothingLeftBehind(): void {
  expect(register).not.toHaveBeenCalled();
  unreadable?.mockRestore();
  unreadable = null;
  expect(readPushMarker(USER, SERVER)).toBeNull();
  expect(readPushMarker(OTHER, SERVER)).toBeNull();
}

describe("enableDevicePush", () => {
  describe("session changes while the permission prompt is open", () => {
    /** A foreign subscription is on the device and the prompt is pending. */
    function promptPending() {
      const foreign = makeSubscription(FOREIGN, KEY);
      fake = installFakePush({ subscription: foreign });
      let answer!: (p: NotificationPermission) => void;
      fake.notification.requestPermission.mockReturnValue(
        new Promise((r) => (answer = r)),
      );
      const run = enableDevicePush(apiClient, USER, KEY);
      return { foreign, run, answer };
    }

    it("control: with the session unchanged it subscribes and turns on", async () => {
      const { foreign, run, answer } = promptPending();

      answer("granted");

      await expect(run).resolves.toEqual({ status: "on", error: "" });
      expect(foreign.unsubscribe).toHaveBeenCalledTimes(1);
      expect(fake!.pushManager.subscribe).toHaveBeenCalledTimes(1);
      expect(readPushMarker(USER, SERVER)?.endpoint).toBe(
        fake!.created[0].endpoint,
      );
    });

    it.each(sessionChanges)(
      "when %s, subscribes nothing, drops nothing and ends off",
      async (_l, changeSession) => {
        const { foreign, run, answer } = promptPending();

        changeSession();
        answer("granted");

        await expect(run).resolves.toEqual({ status: "off", error: "" });
        expect(fake!.pushManager.subscribe).not.toHaveBeenCalled();
        expect(foreign.unsubscribe).not.toHaveBeenCalled();
        expect(fake!.current()).toBe(foreign);
        expectNothingLeftBehind();
      },
    );
  });

  describe("session changes while subscribing", () => {
    /** No subscription on the device; the prompt is granted and `subscribe` is pending. */
    async function subscribePending() {
      fake = installFakePush();
      let deliver!: (s: FakeSubscription) => void;
      fake.pushManager.subscribe.mockReturnValueOnce(
        new Promise((r) => (deliver = r)),
      );
      const run = enableDevicePush(apiClient, USER, KEY);
      await vi.waitFor(() =>
        expect(fake!.pushManager.subscribe).toHaveBeenCalledTimes(1),
      );
      return { run, deliver, fresh: makeSubscription(FRESH, KEY) };
    }

    it("control: with the session unchanged it registers the new subscription", async () => {
      const { run, deliver, fresh } = await subscribePending();

      deliver(fresh);

      await expect(run).resolves.toEqual({ status: "on", error: "" });
      expect(fresh.unsubscribe).not.toHaveBeenCalled();
      expect(register).toHaveBeenCalledWith(USER, {
        endpoint: FRESH,
        keys: { p256dh: "p256dh-key", auth: "auth-key" },
      });
      expect(readPushMarker(USER, SERVER)?.endpoint).toBe(FRESH);
    });

    it.each(sessionChanges)(
      "when %s, cancels the new subscription and ends off",
      async (_l, changeSession) => {
        const { run, deliver, fresh } = await subscribePending();

        changeSession();
        deliver(fresh);

        await expect(run).resolves.toEqual({ status: "off", error: "" });
        expect(fresh.unsubscribe).toHaveBeenCalledTimes(1);
        expectNothingLeftBehind();
      },
    );

    it("still ends off, without throwing, when that unsubscribe is refused", async () => {
      const { run, deliver, fresh } = await subscribePending();
      fresh.unsubscribe.mockRejectedValue(new Error("refused"));

      localStorage.removeItem(USER_ID_KEY);
      deliver(fresh);

      await expect(run).resolves.toEqual({ status: "off", error: "" });
      expect(fresh.unsubscribe).toHaveBeenCalledTimes(1);
      expectNothingLeftBehind();
    });
  });

  describe("a subscription this user did not make here", () => {
    /** The device holds a subscription on FOREIGN made with `key`. */
    function onDevice(key: string): FakeSubscription {
      const sub = makeSubscription(FOREIGN, key);
      fake = installFakePush({ subscription: sub });
      return sub;
    }

    const foreignKinds: [string, () => FakeSubscription][] = [
      ["an unmarked one", () => onDevice(KEY)],
      [
        "one marked for another server",
        () => {
          const sub = onDevice(KEY);
          writePushMarker(USER, SERVER_B, FOREIGN);
          return sub;
        },
      ],
      [
        "one marked here but made with another server key",
        () => {
          const sub = onDevice(OLD_KEY);
          writePushMarker(USER, SERVER, FOREIGN);
          return sub;
        },
      ],
    ];

    it.each(foreignKinds)(
      "%s already deactivated (unsubscribe → false) is replaced and turns on",
      async (_l, setup) => {
        const foreign = setup();
        // Deactivate it, then hand the stale handle to the lookup; unsubscribing it again yields false.
        await foreign.unsubscribe();
        expect(fake!.current()).toBeNull();
        foreign.unsubscribe.mockClear().mockResolvedValue(false);
        fake!.pushManager.getSubscription.mockResolvedValueOnce(foreign);

        await expect(enableDevicePush(apiClient, USER, KEY)).resolves.toEqual({
          status: "on",
          error: "",
        });

        expect(foreign.unsubscribe).toHaveBeenCalledTimes(1);
        expect(fake!.pushManager.subscribe).toHaveBeenCalledTimes(1);
        const made = fake!.created[0].endpoint;
        expect(made).not.toBe(FOREIGN);
        expect(register).toHaveBeenCalledWith(USER, {
          endpoint: made,
          keys: { p256dh: "p256dh-key", auth: "auth-key" },
        });
        expect(readPushMarker(USER, SERVER)?.endpoint).toBe(made);
      },
    );

    it.each(foreignKinds)(
      "%s whose unsubscribe rejects ends off with ENABLE_FAILED and nothing subscribed",
      async (_l, setup) => {
        const foreign = setup();
        foreign.unsubscribe.mockRejectedValue(new Error("refused"));

        await expect(enableDevicePush(apiClient, USER, KEY)).resolves.toEqual({
          status: "off",
          error: ENABLE_FAILED,
        });

        expect(fake!.pushManager.subscribe).not.toHaveBeenCalled();
        expect(register).not.toHaveBeenCalled();
      },
    );

    it.each(foreignKinds)(
      "%s that the browser cancels (unsubscribe → true) is replaced and turns on",
      async (_l, setup) => {
        const foreign = setup();
        foreign.unsubscribe.mockResolvedValue(true);

        await expect(enableDevicePush(apiClient, USER, KEY)).resolves.toEqual({
          status: "on",
          error: "",
        });

        expect(foreign.unsubscribe).toHaveBeenCalledTimes(1);
        expect(fake!.pushManager.subscribe).toHaveBeenCalledTimes(1);
        const made = fake!.created[0].endpoint;
        expect(register).toHaveBeenCalledWith(USER, {
          endpoint: made,
          keys: { p256dh: "p256dh-key", auth: "auth-key" },
        });
        expect(readPushMarker(USER, SERVER)?.endpoint).toBe(made);
      },
    );

    it("this user's own subscription here is never unsubscribed and turns on", async () => {
      const own = onDevice(KEY);
      writePushMarker(USER, SERVER, FOREIGN);

      await expect(enableDevicePush(apiClient, USER, KEY)).resolves.toEqual({
        status: "on",
        error: "",
      });

      expect(own.unsubscribe).not.toHaveBeenCalled();
      expect(register).toHaveBeenCalledTimes(1);
    });
  });
});
