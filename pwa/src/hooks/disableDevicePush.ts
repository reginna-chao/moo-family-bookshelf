import type { ApiClient } from "@/api/client";
import { DISABLE_FAILED } from "@/utils/borrowNotificationMessages";
import { getDeviceSubscription } from "@/utils/devicePush";
import { trackPushRemoval } from "@/utils/pendingPushRemoval";
import { clearPushMarker, readPushMarker } from "@/utils/pushMarker";
import type { DevicePushOutcome } from "./enableDevicePush";
import { sessionMatches } from "./pushSession";

const OFF: DevicePushOutcome = { status: "off", error: "" };
/** Longest wait for either side to confirm: neither the transport nor `unsubscribe()` has a timeout. */
const DISABLE_WAIT_MS = 10_000;

/**
 * Unsubscribe this device and tell the server. A session that no longer matches (`sessionMatches`:
 * same userId AND the stored session's server is `apiClient`'s) — at the click, or once the
 * subscription lookup returns — touches nothing and sends no request (its logout already cleaned
 * up; another account's enable, or the same account's on another server, must never be undone).
 * For a matching session the marker is read once, right after the lookup: the endpoint it names
 * (else the device's) is the one removed, so a marker a resync rotated meanwhile is still honoured.
 * The server removal and the browser unsubscribe start in the same synchronous step, with nothing
 * awaited between that read and the unsubscribe. Off as soon as EITHER side confirms (the device
 * unsubscribed, or the server removed the subscription); the other keeps running in the background,
 * and the server removal is tracked by `trackPushRemoval` so an enable right after waits for it
 * before registering. When both have failed, or neither has confirmed within `DISABLE_WAIT_MS`, the
 * marker stays and the switch stays on with an error. A side with nothing to do counts as done (no
 * subscription after a lookup that worked; no endpoint to remove). The marker is cleared only while
 * the session still matches and it still names the endpoint read after the lookup — a later
 * enable's marker survives.
 */
export async function disableDevicePush(
  apiClient: ApiClient,
  userId: string,
): Promise<DevicePushOutcome> {
  if (!sessionMatches(userId, apiClient)) return OFF;
  let sub: PushSubscription | null = null;
  let lookupFailed = false;
  try {
    sub = await getDeviceSubscription();
  } catch {
    lookupFailed = true;
  }
  if (!sessionMatches(userId, apiClient)) return OFF;
  const seenEndpoint = readPushMarker(userId)?.endpoint;
  const endpoint = seenEndpoint ?? sub?.endpoint;
  // Keep the unsubscribe ahead of the first network await: Chrome unsubscribes the registration's
  // current subscription, whatever object it is called on.
  const removed = endpoint
    ? removeOnServer(apiClient, userId, endpoint)
    : Promise.resolve(true);
  const released = lookupFailed ? Promise.resolve(false) : release(sub);
  if (!(await firstSuccess(released, removed, DISABLE_WAIT_MS))) {
    return { status: "on", error: DISABLE_FAILED };
  }
  if (stillMarked(userId, apiClient, seenEndpoint)) clearPushMarker(userId);
  return OFF;
}

/** True as soon as either side resolves true; false once both resolved false or `maxMs` passed
 *  first. Never rejects, and its timer is always cleared. */
function firstSuccess(
  a: Promise<boolean>,
  b: Promise<boolean>,
  maxMs: number,
): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const verdict = new Promise<boolean>((resolve) => {
    let failures = 0;
    const settle = (ok: boolean): void => {
      failures += ok ? 0 : 1;
      if (ok || failures === 2) resolve(ok);
    };
    for (const side of [a, b]) side.then(settle, () => settle(false));
    timer = setTimeout(() => resolve(false), maxMs);
  });
  return verdict.finally(() => clearTimeout(timer));
}

/** Ask the server to drop `endpoint`: true once it did, false on any failure (never rejects). */
function removeOnServer(
  apiClient: ApiClient,
  userId: string,
  endpoint: string,
): Promise<boolean> {
  const removed = apiClient.push.remove(userId, endpoint).then(
    () => true,
    () => false,
  );
  trackPushRemoval(userId, removed);
  return removed;
}

/** The session still matches `userId` on `apiClient`'s server and its marker still names
 *  `seenEndpoint`. */
function stillMarked(
  userId: string,
  apiClient: ApiClient,
  seenEndpoint: string | undefined,
): boolean {
  return (
    sessionMatches(userId, apiClient) &&
    readPushMarker(userId)?.endpoint === seenEndpoint
  );
}

/** Unsubscribe the held subscription: true once none is left, false when the browser answers
 *  `false` or throws. */
async function release(sub: PushSubscription | null): Promise<boolean> {
  if (!sub) return true;
  try {
    return await sub.unsubscribe();
  } catch {
    return false;
  }
}
