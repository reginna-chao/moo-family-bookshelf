// In-memory stand-in for the browser Push stack jsdom lacks (service worker, PushManager,
// Notification); see `installFakePush`.
import { vi, type Mock } from "vitest";

/** Base64url (no padding) of `bytes`, the form a VAPID public key travels in. */
export function toBase64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

/** An uncompressed P-256 public key shape (65 bytes, leading 0x04) filled with `fill`. */
export function makeVapidKey(fill: number): string {
  const bytes = new Uint8Array(65).fill(fill);
  bytes[0] = 4;
  return toBase64Url(bytes);
}

function keyBuffer(key: string): ArrayBuffer {
  const bytes = Buffer.from(key, "base64url");
  return bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  );
}

export interface FakeSubscription {
  endpoint: string;
  options: { applicationServerKey: ArrayBuffer | null };
  toJSON: () => {
    endpoint?: string;
    keys?: { p256dh?: string; auth?: string };
  };
  unsubscribe: Mock<() => Promise<boolean>>;
}

/** A subscription made with `key` (null: no applicationServerKey). Its keys are fixed strings. */
export function makeSubscription(
  endpoint: string,
  key: string | null,
): FakeSubscription {
  return {
    endpoint,
    options: { applicationServerKey: key === null ? null : keyBuffer(key) },
    toJSON: () => ({
      endpoint,
      keys: { p256dh: "p256dh-key", auth: "auth-key" },
    }),
    unsubscribe: vi.fn(() => Promise.resolve(true)),
  };
}

export interface FakePushOptions {
  /** `Notification.permission`; default `"granted"`. */
  permission?: NotificationPermission;
  /** What `Notification.requestPermission()` resolves to; default `"granted"`. */
  requestResult?: NotificationPermission;
  /** The device's subscription at install time; default none. */
  subscription?: FakeSubscription | null;
}

export interface FakePush {
  notification: {
    permission: NotificationPermission;
    requestPermission: Mock<() => Promise<NotificationPermission>>;
  };
  pushManager: {
    getSubscription: Mock<() => Promise<FakeSubscription | null>>;
    subscribe: Mock<
      (opts: {
        userVisibleOnly: boolean;
        applicationServerKey: Uint8Array;
      }) => Promise<FakeSubscription>
    >;
  };
  /** The device's subscription right now (`subscribe` replaces it, its `unsubscribe` clears it). */
  current: () => FakeSubscription | null;
  /** Every subscription `subscribe` created, oldest first. */
  created: FakeSubscription[];
  uninstall: () => void;
}

/**
 * Install a fake Push stack on the jsdom globals so `getPushSupport()` reports
 * `"supported"`: `navigator.serviceWorker.ready` resolves to a registration whose
 * `pushManager` holds ONE device subscription, as a browser does — `subscribe`
 * replaces it with a new one (endpoint `https://push.example/new-N`, carrying the
 * requested key), and a subscription's `unsubscribe` clears it only while it is
 * still the current one. `Notification` and `PushManager` are set through
 * `vi.stubGlobal`; `uninstall()` removes everything (call it in `afterEach`).
 */
export function installFakePush(options: FakePushOptions = {}): FakePush {
  let current: FakeSubscription | null = null;
  const created: FakeSubscription[] = [];
  const track = (sub: FakeSubscription): FakeSubscription => {
    const original = sub.unsubscribe.getMockImplementation();
    sub.unsubscribe.mockImplementation(() => {
      if (current === sub) current = null;
      return original ? original() : Promise.resolve(true);
    });
    return sub;
  };
  if (options.subscription) current = track(options.subscription);

  const pushManager: FakePush["pushManager"] = {
    getSubscription: vi.fn(() => Promise.resolve(current)),
    subscribe: vi.fn((opts) => {
      const sub = makeSubscription(
        `https://push.example/new-${created.length + 1}`,
        toBase64Url(opts.applicationServerKey),
      );
      created.push(sub);
      current = track(sub);
      return Promise.resolve(sub);
    }),
  };
  const notification: FakePush["notification"] = {
    permission: options.permission ?? "granted",
    requestPermission: vi.fn(() =>
      Promise.resolve(options.requestResult ?? "granted"),
    ),
  };
  Object.defineProperty(navigator, "serviceWorker", {
    value: { ready: Promise.resolve({ pushManager }) },
    configurable: true,
  });
  vi.stubGlobal("PushManager", function PushManager() {});
  vi.stubGlobal("Notification", notification);

  return {
    notification,
    pushManager,
    current: () => current,
    created,
    uninstall: () => {
      delete (navigator as { serviceWorker?: unknown }).serviceWorker;
      vi.unstubAllGlobals();
    },
  };
}
