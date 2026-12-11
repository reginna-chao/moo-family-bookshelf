import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it, expect, vi, afterEach } from "vitest";
import ts from "typescript";
import {
  getDeviceSubscription,
  getPushSupport,
  releaseDevicePush,
  subscribeDevice,
  subscriptionUsesKey,
  toWireSubscription,
} from "@/utils/devicePush";
import {
  installFakePush,
  makeSubscription,
  makeVapidKey,
  type FakePush,
} from "../helpers/fakePush";

/**
 * devicePush (PWA): the browser adapter for this device's push subscription.
 *
 * Support: push needs a service worker, `PushManager` and `Notification`. iOS /
 * iPadOS Safari only exposes them once the PWA is opened from the home screen,
 * so an iOS device outside standalone mode is "needs-install" (the settings
 * page tells the user to add it to the home screen) rather than "unsupported".
 * iPadOS reports a Macintosh UA, so a Mac UA with more than one touch point
 * counts as iOS too.
 *
 * Readiness: `main.tsx` registers the service worker 1 s after `load`, so the
 * adapter waits on `navigator.serviceWorker.ready`, raced with a 10 s timeout.
 * A timeout reads as "no subscription" / "cannot subscribe", and the timer is
 * cleared either way (no leaked timer after `ready` wins).
 *
 * Import chain: `useAuth.ts` imports this file, and the E2E helpers load
 * `useAuth.ts` under plain Node, so the file must carry no runtime import at all
 * (`pwa/tests/unit/useAuthImportChain.test.ts` guards the constants edge only).
 */

const KEY_A = makeVapidKey(1);
const KEY_B = makeVapidKey(2);

let fake: FakePush | null = null;

afterEach(() => {
  fake?.uninstall();
  fake = null;
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  for (const prop of ["userAgent", "maxTouchPoints", "standalone"]) {
    Reflect.deleteProperty(navigator, prop);
  }
});

function stubNavigator(props: Record<string, unknown>): void {
  for (const [prop, value] of Object.entries(props)) {
    Object.defineProperty(navigator, prop, { value, configurable: true });
  }
}

function stubStandaloneDisplay(matches: boolean): void {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: matches && query === "(display-mode: standalone)",
    })),
  );
}

const IPHONE_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15";
const MAC_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15";
const ANDROID_UA = "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36";

describe("getPushSupport", () => {
  it("is supported when the service worker, PushManager and Notification exist", () => {
    fake = installFakePush();
    stubNavigator({ userAgent: IPHONE_UA });

    expect(getPushSupport()).toBe("supported");
  });

  it.each([
    ["an iPhone in the browser", { userAgent: IPHONE_UA }, "needs-install"],
    [
      "an iPad (iPadOS Mac UA + touch)",
      { userAgent: MAC_UA, maxTouchPoints: 5 },
      "needs-install",
    ],
    [
      "a Mac with one touch point",
      { userAgent: MAC_UA, maxTouchPoints: 1 },
      "unsupported",
    ],
    ["a Mac without touch", { userAgent: MAC_UA }, "unsupported"],
    ["an Android browser", { userAgent: ANDROID_UA }, "unsupported"],
    [
      "an iPhone already on the home screen (navigator.standalone)",
      { userAgent: IPHONE_UA, standalone: true },
      "unsupported",
    ],
  ])("without the APIs, %s is %s", (_label, props, expected) => {
    stubNavigator(props);

    expect(getPushSupport()).toBe(expected);
  });

  it("treats display-mode standalone as installed", () => {
    stubNavigator({ userAgent: IPHONE_UA });
    stubStandaloneDisplay(true);
    expect(getPushSupport()).toBe("unsupported");

    stubStandaloneDisplay(false);
    expect(getPushSupport()).toBe("needs-install");
  });

  it("is unsupported when only Notification is missing", () => {
    fake = installFakePush();
    delete (globalThis as Record<string, unknown>).Notification;
    stubNavigator({ userAgent: ANDROID_UA });

    expect(getPushSupport()).toBe("unsupported");
  });
});

describe("getDeviceSubscription", () => {
  it("returns the registration's current subscription", async () => {
    const sub = makeSubscription("https://push.example/a", KEY_A);
    fake = installFakePush({ subscription: sub });

    await expect(getDeviceSubscription()).resolves.toBe(sub);
  });

  it("returns null without a service worker", async () => {
    await expect(getDeviceSubscription()).resolves.toBeNull();
  });

  it("returns null when the service worker is not ready within 10 s, and clears its timer", async () => {
    vi.useFakeTimers();
    Object.defineProperty(navigator, "serviceWorker", {
      value: { ready: new Promise(() => {}) },
      configurable: true,
    });
    try {
      const pending = getDeviceSubscription();
      let settled = false;
      void pending.then(() => (settled = true));

      await vi.advanceTimersByTimeAsync(9_999);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await expect(pending).resolves.toBeNull();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      delete (navigator as { serviceWorker?: unknown }).serviceWorker;
    }
  });

  it("clears the timeout once the service worker is ready", async () => {
    vi.useFakeTimers();
    fake = installFakePush();

    await expect(getDeviceSubscription()).resolves.toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("subscribeDevice", () => {
  it("subscribes user-visible with the decoded server key", async () => {
    fake = installFakePush();

    const sub = await subscribeDevice(KEY_A);

    expect(sub).toBe(fake.current());
    const [opts] = fake.pushManager.subscribe.mock.calls[0];
    expect(opts.userVisibleOnly).toBe(true);
    expect(Array.from(opts.applicationServerKey)).toEqual(
      Array.from(Buffer.from(KEY_A, "base64url")),
    );
  });

  it("throws when no service worker is ready", async () => {
    await expect(subscribeDevice(KEY_A)).rejects.toThrow();
  });

  it("passes on the browser's refusal", async () => {
    fake = installFakePush();
    fake.pushManager.subscribe.mockRejectedValueOnce(new Error("denied"));

    await expect(subscribeDevice(KEY_A)).rejects.toThrow("denied");
  });
});

describe("subscriptionUsesKey", () => {
  it.each([
    ["the same key", KEY_A, KEY_A, true],
    ["a different key", KEY_A, KEY_B, false],
    ["a shorter key", KEY_A, KEY_A.slice(0, 40), false],
    ["no applicationServerKey", null, KEY_A, false],
    ["an undecodable server key", KEY_A, "%%%", false],
  ])("is %s → %s", (_label, subKey, serverKey, expected) => {
    const sub = makeSubscription("https://push.example/a", subKey);

    expect(
      subscriptionUsesKey(sub as unknown as PushSubscription, serverKey),
    ).toBe(expected);
  });

  it("is false when the subscription has no options", () => {
    const sub = { endpoint: "https://push.example/a" };

    expect(subscriptionUsesKey(sub as unknown as PushSubscription, KEY_A)).toBe(
      false,
    );
  });
});

describe("toWireSubscription", () => {
  it("maps endpoint and keys", () => {
    const sub = makeSubscription("https://push.example/a", KEY_A);

    expect(toWireSubscription(sub as unknown as PushSubscription)).toEqual({
      endpoint: "https://push.example/a",
      keys: { p256dh: "p256dh-key", auth: "auth-key" },
    });
  });

  it.each([
    ["no endpoint", { keys: { p256dh: "p", auth: "a" } }],
    ["no keys", { endpoint: "https://push.example/a" }],
    ["no p256dh", { endpoint: "https://push.example/a", keys: { auth: "a" } }],
    ["no auth", { endpoint: "https://push.example/a", keys: { p256dh: "p" } }],
  ])("is null with %s", (_label, json) => {
    const sub = { toJSON: () => json };

    expect(toWireSubscription(sub as unknown as PushSubscription)).toBeNull();
  });
});

describe("releaseDevicePush", () => {
  it("unsubscribes the device's subscription", async () => {
    const sub = makeSubscription("https://push.example/a", KEY_A);
    fake = installFakePush({ subscription: sub });

    await releaseDevicePush();

    expect(sub.unsubscribe).toHaveBeenCalledTimes(1);
    expect(fake.current()).toBeNull();
  });

  it("does nothing without a subscription or a service worker", async () => {
    await expect(releaseDevicePush()).resolves.toBeUndefined();
    fake = installFakePush();
    await expect(releaseDevicePush()).resolves.toBeUndefined();
  });

  it("swallows a failing getSubscription", async () => {
    fake = installFakePush();
    fake.pushManager.getSubscription.mockRejectedValueOnce(new Error("boom"));

    await expect(releaseDevicePush()).resolves.toBeUndefined();
  });

  it("swallows a failing unsubscribe", async () => {
    const sub = makeSubscription("https://push.example/a", KEY_A);
    fake = installFakePush({ subscription: sub });
    sub.unsubscribe.mockRejectedValueOnce(new Error("refused"));

    await expect(releaseDevicePush()).resolves.toBeUndefined();
    expect(sub.unsubscribe).toHaveBeenCalledTimes(1);
  });
});

/** Runtime module specifiers of `text` (`import type` / `export type` excluded). */
function runtimeImports(text: string): string[] {
  const source = ts.createSourceFile("x.ts", text, ts.ScriptTarget.Latest);
  const specs: string[] = [];
  source.forEachChild((node) => {
    if (
      ts.isImportDeclaration(node) &&
      !node.importClause?.isTypeOnly &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      specs.push(node.moduleSpecifier.text);
    }
    if (
      ts.isExportDeclaration(node) &&
      !node.isTypeOnly &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      specs.push(node.moduleSpecifier.text);
    }
  });
  return specs;
}

describe("devicePush import chain", () => {
  it("the checker sees a runtime import and skips a type-only one", () => {
    expect(
      runtimeImports(
        'import type { A } from "./a";\nimport { b } from "./b";\nexport { c } from "./c";',
      ),
    ).toEqual(["./b", "./c"]);
  });

  it("has no runtime import at all", () => {
    const file = resolve(__dirname, "../../src/utils/devicePush.ts");

    expect(runtimeImports(readFileSync(file, "utf-8"))).toEqual([]);
  });
});
