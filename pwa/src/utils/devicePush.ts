/** Browser adapter for this device's push subscription (borrow notifications). `useAuth.ts` imports
 *  it, so it must have NO value imports at all (.claude/rules/frontend.md → PWA import chain). */

/** A push subscription as `PUT /api/user/:id/push` takes it (keys base64url, as the browser gives them). */
export interface WirePushSubscription {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

export type PushSupport = "supported" | "needs-install" | "unsupported";

/** How long to wait for the service worker; `main.tsx` registers it 1 s after `load`. */
const READY_TIMEOUT_MS = 10_000;

/** iPadOS reports a Macintosh UA; its touch points give it away. */
function isIosDevice(): boolean {
  const ua = navigator.userAgent;
  return (
    /iPhone|iPad|iPod/.test(ua) ||
    (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)
  );
}

function isStandalone(): boolean {
  const { standalone } = navigator as Navigator & { standalone?: boolean };
  const displayStandalone =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(display-mode: standalone)").matches;
  return displayStandalone || standalone === true;
}

/** Whether this browser can receive push; iOS Safari only can once the PWA runs from the home screen. */
export function getPushSupport(): PushSupport {
  if (
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    "Notification" in window
  ) {
    return "supported";
  }
  if (isIosDevice() && !isStandalone()) return "needs-install";
  return "unsupported";
}

/** The active registration, or null when no service worker is ready within `READY_TIMEOUT_MS`. */
function readyRegistration(): Promise<ServiceWorkerRegistration | null> {
  if (!("serviceWorker" in navigator)) return Promise.resolve(null);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), READY_TIMEOUT_MS);
  });
  return Promise.race([navigator.serviceWorker.ready, timeout]).finally(() =>
    clearTimeout(timer),
  );
}

function decodeBase64Url(value: string) {
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(base64 + "=".repeat((4 - (base64.length % 4)) % 4));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** This device's current subscription; null when there is none or the service worker is not ready. */
export async function getDeviceSubscription(): Promise<PushSubscription | null> {
  const registration = await readyRegistration();
  if (!registration) return null;
  return registration.pushManager.getSubscription();
}

/** Subscribe this device to the server's key; throws when it cannot. */
export async function subscribeDevice(
  vapidPublicKey: string,
): Promise<PushSubscription> {
  const registration = await readyRegistration();
  if (!registration) throw new Error("service worker is not ready");
  return registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: decodeBase64Url(vapidPublicKey),
  });
}

/** True when `sub` was made with `vapidPublicKey`; a changed server key makes it useless. */
export function subscriptionUsesKey(
  sub: PushSubscription,
  vapidPublicKey: string,
): boolean {
  const current = sub.options?.applicationServerKey;
  if (!current) return false;
  let expected: Uint8Array;
  try {
    expected = decodeBase64Url(vapidPublicKey);
  } catch {
    return false;
  }
  const actual = new Uint8Array(current);
  return (
    actual.length === expected.length &&
    actual.every((byte, i) => byte === expected[i])
  );
}

/** The wire form of `sub`, or null when the browser gave no endpoint or keys. */
export function toWireSubscription(
  sub: PushSubscription,
): WirePushSubscription | null {
  const json = sub.toJSON();
  const p256dh = json.keys?.p256dh;
  const auth = json.keys?.auth;
  if (!json.endpoint || !p256dh || !auth) return null;
  return { endpoint: json.endpoint, keys: { p256dh, auth } };
}

/** Stop this device receiving push (logout, a foreign or stale subscription). Never throws. */
export async function releaseDevicePush(): Promise<void> {
  try {
    const sub = await getDeviceSubscription();
    await sub?.unsubscribe();
  } catch {
    // Nothing left to release on this device, or the browser refused; both end the same way.
  }
}
