import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { ApiClient, ApiError } from "@/api/client";
import { USER_ID_KEY } from "@/hooks/authStorage";
import { useBorrowNotifications } from "@/hooks/useBorrowNotifications";
import { usePushResync } from "@/hooks/usePushResync";
import {
  DISABLE_FAILED,
  ENABLE_FAILED,
} from "@/utils/borrowNotificationMessages";
import { readPushMarker, writePushMarker } from "@/utils/pushMarker";
import { buildRetryMessage } from "@/utils/retryMessage";
import {
  installFakePush,
  makeSubscription,
  makeVapidKey,
  type FakePush,
} from "../../helpers/fakePush";

/**
 * useBorrowNotifications (PWA): the 借閱通知 switch of this device.
 *
 * Mount: an unsupported browser (or an iPhone outside the home screen) settles
 * at once WITHOUT asking the server; otherwise the server key is read first —
 * null → not-configured (the section hides), a throw → load-failed — then a
 * denied permission → denied; `on` needs a device subscription, this user's
 * marker for this server naming that exact endpoint, and the server's current
 * key. Anything else
 * is off.
 *
 * enable: the permission prompt is the click's first await. "default" (prompt
 * dismissed) stays off with no error; "denied" → denied. A subscription the
 * device already holds that is not this user's (no marker, another endpoint, or
 * another key) is unsubscribed BEFORE subscribing — it may be another account's.
 * The marker is written BEFORE the PUT, so a resync running meanwhile (rule 4:
 * unmarked → unsubscribe) cannot drop the new subscription; a failed PUT
 * unsubscribes and clears the marker, showing the 429 back-off copy or
 * ENABLE_FAILED. That marker names no login, so such a resync waits for the PUT,
 * then registers the same subscription a second time and adds its login's tag; the
 * switch still ends on. A failed PUT with a resync waiting, and what the server
 * then holds, are in pushRegistrationOrder.test.ts.
 *
 * disable: the server is told and the device unsubscribes side by side (the
 * unsubscribe never waits for the server); off as soon as the device has
 * unsubscribed, the marker gone, while the server call finishes in the
 * background (a server that never answers leaves the switch usable). An enable
 * right after stays busy until that server call answers, at most 10 s, so the
 * late removal cannot drop the new registration; every case that leaves a
 * server call unanswered (a held PUT included: a later resync or disable would
 * wait for it) settles it in `afterEach`. Only when
 * the device could not unsubscribe does the server's answer decide; both
 * failing keeps `on` with DISABLE_FAILED — those rules, and the "only what it
 * saw at the click" race cases, are in disableDevicePush.test.ts.
 */

const USER = "a".repeat(64);
const KEY_A = makeVapidKey(1);
const KEY_B = makeVapidKey(2);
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
  // enable re-checks that the stored session is still USER's (see enableDevicePush.test.ts).
  localStorage.setItem(USER_ID_KEY, USER);
  getConfig.mockReset().mockResolvedValue({ vapidPublicKey: KEY_A });
  register.mockReset().mockResolvedValue(undefined);
  remove.mockReset().mockResolvedValue(undefined);
});

afterEach(async () => {
  vi.useRealTimers();
  for (const settle of settlers.splice(0)) settle();
  await flushMicrotasks();
  fake?.uninstall();
  fake = null;
  delete (navigator as unknown as Record<string, unknown>).userAgent;
  localStorage.clear();
  vi.restoreAllMocks();
});

function render() {
  return renderHook(() => useBorrowNotifications(apiClient, USER));
}

async function renderSettled(expected: string) {
  const hook = render();
  await waitFor(() => expect(hook.result.current.status).toBe(expected));
  return hook;
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 100; i++) await Promise.resolve();
}

/** The switch turned off while the server call of that disable is still unanswered; `answer` ends
 *  it, else `afterEach` does (an enable in the next case would otherwise wait for it). */
async function disabledWithServerPending() {
  fake = installFakePush({ subscription: makeSubscription(OLD, KEY_A) });
  writePushMarker(USER, SERVER, OLD);
  let answer!: () => void;
  remove.mockReturnValueOnce(new Promise<void>((r) => (answer = r)));
  settlers.push(() => answer());
  const hook = await renderSettled("on");

  act(() => hook.result.current.disable());
  await waitFor(() => expect(hook.result.current.status).toBe("off"));
  expect(readPushMarker(USER, SERVER)).toBeNull();
  return { ...hook, answer: () => answer() };
}

describe("useBorrowNotifications", () => {
  describe("status on mount", () => {
    it("is unsupported without push APIs, and never asks the server", async () => {
      await renderSettled("unsupported");

      expect(getConfig).not.toHaveBeenCalled();
    });

    it("is needs-install on an iPhone outside the home screen, and never asks the server", async () => {
      Object.defineProperty(navigator, "userAgent", {
        value: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)",
        configurable: true,
      });

      await renderSettled("needs-install");

      expect(getConfig).not.toHaveBeenCalled();
    });

    it("is loading until the server key arrives", async () => {
      fake = installFakePush();
      let answer!: (v: unknown) => void;
      getConfig.mockReturnValue(new Promise((r) => (answer = r)));

      const { result } = render();
      expect(result.current.status).toBe("loading");

      await act(async () => answer({ vapidPublicKey: KEY_A }));
      expect(result.current.status).toBe("off");
    });

    it("is not-configured when the server has no notifications", async () => {
      fake = installFakePush();
      getConfig.mockResolvedValue(null);

      await renderSettled("not-configured");
      expect(getConfig).toHaveBeenCalledWith(USER);
    });

    it("is load-failed when reading the server key throws", async () => {
      fake = installFakePush();
      getConfig.mockRejectedValue(new ApiError("NETWORK_ERROR", "offline"));

      await renderSettled("load-failed");
    });

    it("is denied when the permission was refused", async () => {
      const sub = makeSubscription(OLD, KEY_A);
      fake = installFakePush({ permission: "denied", subscription: sub });
      writePushMarker(USER, SERVER, OLD);

      await renderSettled("denied");
    });

    it("is on with this user's marker for the device subscription made with the server key", async () => {
      fake = installFakePush({ subscription: makeSubscription(OLD, KEY_A) });
      writePushMarker(USER, SERVER, OLD);

      await renderSettled("on");
    });

    it.each([
      ["no subscription", null, OLD],
      ["no marker", makeSubscription(OLD, KEY_A), null],
      [
        "a marker for another endpoint",
        makeSubscription(OLD, KEY_A),
        "https://push.example/x",
      ],
      [
        "a subscription made with another key",
        makeSubscription(OLD, KEY_B),
        OLD,
      ],
    ])("is off with %s", async (_l, sub, marked) => {
      fake = installFakePush({ subscription: sub });
      if (marked) writePushMarker(USER, SERVER, marked);

      await renderSettled("off");
    });

    it("is off when the marker names another server (control: on above)", async () => {
      fake = installFakePush({ subscription: makeSubscription(OLD, KEY_A) });
      const serverB = new ApiClient("https://api-b.example.com").getEndpoint();
      writePushMarker(USER, serverB, OLD);

      await renderSettled("off");
    });

    it("is off when reading the device subscription fails", async () => {
      fake = installFakePush();
      fake.pushManager.getSubscription.mockRejectedValue(new Error("boom"));
      writePushMarker(USER, SERVER, OLD);

      await renderSettled("off");
    });
  });

  describe("enable", () => {
    it("subscribes, writes the marker BEFORE registering, and turns on", async () => {
      fake = installFakePush();
      let markerAtRegister: unknown = "unread";
      register.mockImplementation(async () => {
        markerAtRegister = readPushMarker(USER, SERVER)?.endpoint;
      });
      const { result } = await renderSettled("off");

      act(() => result.current.enable());

      await waitFor(() => expect(result.current.status).toBe("on"));
      const sub = fake.created[0];
      expect(fake.notification.requestPermission).toHaveBeenCalledTimes(1);
      expect(register).toHaveBeenCalledWith(USER, {
        endpoint: sub.endpoint,
        keys: { p256dh: "p256dh-key", auth: "auth-key" },
      });
      expect(markerAtRegister).toBe(sub.endpoint);
      expect(readPushMarker(USER, SERVER)?.endpoint).toBe(sub.endpoint);
      expect(result.current.error).toBe("");
    });

    it("is busy while the work runs", async () => {
      fake = installFakePush();
      let grant!: (v: NotificationPermission) => void;
      fake.notification.requestPermission.mockReturnValue(
        new Promise((r) => (grant = r)),
      );
      const { result } = await renderSettled("off");

      act(() => result.current.enable());
      expect(result.current.status).toBe("busy");

      await act(async () => grant("granted"));
      await waitFor(() => expect(result.current.status).toBe("on"));
    });

    it("does nothing after a logout that unmounted it during the prompt", async () => {
      fake = installFakePush();
      let grant!: (v: NotificationPermission) => void;
      fake.notification.requestPermission.mockReturnValue(
        new Promise((r) => (grant = r)),
      );
      const consoleError = vi.spyOn(console, "error");
      const { result, unmount } = await renderSettled("off");
      act(() => result.current.enable());

      localStorage.removeItem(USER_ID_KEY);
      unmount();
      await act(async () => grant("granted"));
      await act(async () => {
        await new Promise((r) => setTimeout(r, 0));
      });

      expect(fake.pushManager.subscribe).not.toHaveBeenCalled();
      expect(register).not.toHaveBeenCalled();
      expect(readPushMarker(USER, SERVER)).toBeNull();
      expect(consoleError).not.toHaveBeenCalled();
    });

    it('stays off with no error when the prompt is dismissed ("default")', async () => {
      fake = installFakePush({ requestResult: "default" });
      const { result } = await renderSettled("off");

      act(() => result.current.enable());

      await waitFor(() => expect(result.current.status).toBe("off"));
      expect(result.current.error).toBe("");
      expect(fake.pushManager.subscribe).not.toHaveBeenCalled();
      expect(readPushMarker(USER, SERVER)).toBeNull();
    });

    it("is denied when the prompt is refused", async () => {
      fake = installFakePush({ requestResult: "denied" });
      const { result } = await renderSettled("off");

      act(() => result.current.enable());

      await waitFor(() => expect(result.current.status).toBe("denied"));
      expect(result.current.error).toBe("");
      expect(fake.pushManager.subscribe).not.toHaveBeenCalled();
    });

    it.each([
      ["has no marker", KEY_A, null],
      ["has a marker for another endpoint", KEY_A, "https://push.example/x"],
      ["was made with another server key", KEY_B, OLD],
    ])(
      "first unsubscribes a device subscription that %s",
      async (_l, subKey, marked) => {
        const existing = makeSubscription(OLD, subKey);
        fake = installFakePush({ subscription: existing });
        if (marked) writePushMarker(USER, SERVER, marked);
        const { result } = await renderSettled("off");

        act(() => result.current.enable());

        await waitFor(() => expect(result.current.status).toBe("on"));
        expect(existing.unsubscribe).toHaveBeenCalledTimes(1);
        expect(existing.unsubscribe.mock.invocationCallOrder[0]).toBeLessThan(
          fake.pushManager.subscribe.mock.invocationCallOrder[0],
        );
        expect(register.mock.calls[0][1].endpoint).toBe(
          fake.created[0].endpoint,
        );
      },
    );

    it("keeps this user's own subscription made with the server key", async () => {
      const existing = makeSubscription(OLD, KEY_A);
      fake = installFakePush({ subscription: existing });
      writePushMarker(USER, SERVER, OLD);
      const { result } = await renderSettled("on");

      act(() => result.current.enable());

      await waitFor(() => expect(register).toHaveBeenCalled());
      expect(existing.unsubscribe).not.toHaveBeenCalled();
    });

    it("unsubscribes and clears the marker when the register fails", async () => {
      fake = installFakePush();
      register.mockRejectedValue(new ApiError("INTERNAL_ERROR", "boom"));
      const { result } = await renderSettled("off");

      act(() => result.current.enable());

      await waitFor(() => expect(result.current.error).toBe(ENABLE_FAILED));
      expect(result.current.status).toBe("off");
      expect(fake.created[0].unsubscribe).toHaveBeenCalledTimes(1);
      expect(fake.current()).toBeNull();
      expect(readPushMarker(USER, SERVER)).toBeNull();
    });

    it.each([
      ["with a wait", 90],
      ["without a wait", undefined],
    ])("shows the 429 back-off copy %s", async (_l, retryAfter) => {
      fake = installFakePush();
      register.mockRejectedValue(
        new ApiError("RATE_LIMITED", "slow down", retryAfter),
      );
      const { result } = await renderSettled("off");

      act(() => result.current.enable());

      const expected = buildRetryMessage("RATE_LIMITED", retryAfter ?? 0);
      await waitFor(() => expect(result.current.error).toBe(expected));
      expect(result.current.error).not.toBe(ENABLE_FAILED);
      expect(result.current.status).toBe("off");
      expect(readPushMarker(USER, SERVER)).toBeNull();
    });

    it("shows ENABLE_FAILED when subscribing throws, and registers nothing", async () => {
      fake = installFakePush();
      fake.pushManager.subscribe.mockRejectedValue(new Error("AbortError"));
      const { result } = await renderSettled("off");

      act(() => result.current.enable());

      await waitFor(() => expect(result.current.error).toBe(ENABLE_FAILED));
      expect(result.current.status).toBe("off");
      expect(register).not.toHaveBeenCalled();
      expect(readPushMarker(USER, SERVER)).toBeNull();
    });

    it("shows ENABLE_FAILED when the subscription has no keys", async () => {
      fake = installFakePush();
      fake.pushManager.subscribe.mockImplementation(async () => {
        const sub = makeSubscription("https://push.example/bare", KEY_A);
        sub.toJSON = () => ({ endpoint: sub.endpoint });
        return sub;
      });
      const { result } = await renderSettled("off");

      act(() => result.current.enable());

      await waitFor(() => expect(result.current.error).toBe(ENABLE_FAILED));
      expect(register).not.toHaveBeenCalled();
      expect(readPushMarker(USER, SERVER)).toBeNull();
    });

    it("clears the previous error when the next attempt starts", async () => {
      fake = installFakePush();
      register.mockRejectedValueOnce(new Error("boom"));
      const { result } = await renderSettled("off");
      act(() => result.current.enable());
      await waitFor(() => expect(result.current.error).toBe(ENABLE_FAILED));

      act(() => result.current.enable());

      expect(result.current.error).toBe("");
      await waitFor(() => expect(result.current.status).toBe("on"));
      expect(result.current.error).toBe("");
    });

    it("does nothing before the server key is known", async () => {
      fake = installFakePush();
      getConfig.mockReturnValue(new Promise(() => {}));
      const { result } = render();

      act(() => result.current.enable());

      expect(result.current.status).toBe("loading");
      expect(fake.notification.requestPermission).not.toHaveBeenCalled();
    });

    it("survives a session-start resync while the register is in flight; the resync registers once more only after it", async () => {
      fake = installFakePush();
      let finish!: () => void;
      register.mockReturnValueOnce(new Promise<void>((r) => (finish = r)));
      settlers.push(finish);
      const { result } = await renderSettled("off");
      act(() => result.current.enable());
      await waitFor(() => expect(register).toHaveBeenCalledTimes(1));

      const sub = fake.created[0];
      const resync = renderHook(() => usePushResync(apiClient, USER, "tok"));
      // The resync has read the subscription (3rd read: mount, enable, resync) and now waits.
      await waitFor(() =>
        expect(
          fake!.pushManager.getSubscription.mock.calls.length,
        ).toBeGreaterThanOrEqual(3),
      );
      await act(async () => {
        await new Promise((r) => setTimeout(r, 0));
      });
      expect(sub.unsubscribe).not.toHaveBeenCalled();
      expect(getConfig).toHaveBeenCalledTimes(2);
      expect(register).toHaveBeenCalledTimes(1);
      expect(result.current.status).toBe("busy");
      await act(async () => finish());

      await waitFor(() => expect(result.current.status).toBe("on"));
      await waitFor(() =>
        expect(readPushMarker(USER, SERVER)?.tokenTag).toBe("tok"),
      );
      expect(register).toHaveBeenCalledTimes(2);
      expect(register.mock.calls[1]).toEqual(register.mock.calls[0]);
      expect(sub.unsubscribe).not.toHaveBeenCalled();
      expect(fake.current()).toBe(sub);
      expect(readPushMarker(USER, SERVER)).toMatchObject({
        endpoint: sub.endpoint,
        tokenTag: "tok",
      });
      resync.unmount();
    });
  });

  describe("disable", () => {
    it("tells the server, unsubscribes, drops the marker and turns off", async () => {
      const sub = makeSubscription(OLD, KEY_A);
      fake = installFakePush({ subscription: sub });
      writePushMarker(USER, SERVER, OLD);
      const { result } = await renderSettled("on");

      act(() => result.current.disable());
      expect(result.current.status).toBe("busy");

      await waitFor(() => expect(result.current.status).toBe("off"));
      expect(remove).toHaveBeenCalledWith(USER, OLD);
      expect(sub.unsubscribe).toHaveBeenCalledTimes(1);
      expect(readPushMarker(USER, SERVER)).toBeNull();
      expect(result.current.error).toBe("");
    });

    it("still turns off, silently, when the server refuses", async () => {
      const sub = makeSubscription(OLD, KEY_A);
      fake = installFakePush({ subscription: sub });
      writePushMarker(USER, SERVER, OLD);
      remove.mockRejectedValue(new ApiError("INTERNAL_ERROR", "boom"));
      const { result } = await renderSettled("on");

      act(() => result.current.disable());

      await waitFor(() => expect(result.current.status).toBe("off"));
      expect(result.current.error).toBe("");
      expect(sub.unsubscribe).toHaveBeenCalledTimes(1);
      expect(readPushMarker(USER, SERVER)).toBeNull();
    });

    it("turns off once the device unsubscribed, while the server call is still pending; a later refusal changes nothing", async () => {
      const sub = makeSubscription(OLD, KEY_A);
      fake = installFakePush({ subscription: sub });
      writePushMarker(USER, SERVER, OLD);
      let refuse!: (e: Error) => void;
      remove.mockReturnValueOnce(
        new Promise((_r, reject) => (refuse = reject)),
      );
      const unhandled: unknown[] = [];
      const onUnhandled = (reason: unknown) => unhandled.push(reason);
      process.on("unhandledRejection", onUnhandled);
      try {
        const { result } = await renderSettled("on");

        act(() => result.current.disable());

        await waitFor(() => expect(result.current.status).toBe("off"));
        expect(sub.unsubscribe).toHaveBeenCalledTimes(1);
        expect(remove).toHaveBeenCalledWith(USER, OLD);
        expect(result.current.error).toBe("");
        expect(readPushMarker(USER, SERVER)).toBeNull();

        await act(async () => refuse(new ApiError("INTERNAL_ERROR", "boom")));
        await act(() => new Promise((r) => setTimeout(r, 0)));
        expect(result.current.status).toBe("off");
        expect(result.current.error).toBe("");
        expect(readPushMarker(USER, SERVER)).toBeNull();
        expect(unhandled).toEqual([]);
      } finally {
        process.off("unhandledRejection", onUnhandled);
      }
    });

    it("keeps an enable right after busy until the disable's server call answers, then turns on", async () => {
      const { result, answer } = await disabledWithServerPending();

      act(() => result.current.enable());
      await act(() => new Promise((r) => setTimeout(r, 50)));
      expect(result.current.status).toBe("busy");
      expect(register).not.toHaveBeenCalled();

      await act(async () => answer());

      await waitFor(() => expect(result.current.status).toBe("on"));
      expect(register).toHaveBeenCalledTimes(1);
      expect(readPushMarker(USER, SERVER)?.endpoint).toBe(
        fake!.current()!.endpoint,
      );
    });

    it("leaves the switch usable when the server never answers the disable: an enable goes ahead after 10 s", async () => {
      const { result } = await disabledWithServerPending();
      // No waitFor / findBy from here: RTL cannot see the fake clock.
      vi.useFakeTimers();

      act(() => result.current.enable());
      await act(() => vi.advanceTimersByTimeAsync(9_999));
      expect(result.current.status).toBe("busy");
      expect(register).not.toHaveBeenCalled();

      await act(() => vi.advanceTimersByTimeAsync(1));
      await act(flushMicrotasks);

      expect(result.current.status).toBe("on");
      expect(register).toHaveBeenCalledTimes(1);
      expect(readPushMarker(USER, SERVER)?.endpoint).toBe(
        fake!.current()!.endpoint,
      );
    });

    it("stays on with DISABLE_FAILED when both the server and the browser refuse", async () => {
      const sub = makeSubscription(OLD, KEY_A);
      fake = installFakePush({ subscription: sub });
      writePushMarker(USER, SERVER, OLD);
      sub.unsubscribe.mockResolvedValue(false);
      remove.mockRejectedValue(new ApiError("INTERNAL_ERROR", "boom"));
      const { result } = await renderSettled("on");

      act(() => result.current.disable());

      await waitFor(() => expect(result.current.error).toBe(DISABLE_FAILED));
      expect(result.current.status).toBe("on");
      expect(readPushMarker(USER, SERVER)?.endpoint).toBe(OLD);
    });

    it("removes the device subscription's endpoint when there is no marker", async () => {
      const sub = makeSubscription(OLD, KEY_A);
      fake = installFakePush({ subscription: sub });
      const { result } = await renderSettled("off");

      act(() => result.current.disable());

      await waitFor(() => expect(sub.unsubscribe).toHaveBeenCalled());
      expect(remove).toHaveBeenCalledWith(USER, OLD);
    });

    it("sends nothing when there is neither a marker nor a subscription", async () => {
      fake = installFakePush();
      const { result } = await renderSettled("off");

      act(() => result.current.disable());

      await waitFor(() => expect(result.current.status).toBe("off"));
      expect(remove).not.toHaveBeenCalled();
    });
  });
});
