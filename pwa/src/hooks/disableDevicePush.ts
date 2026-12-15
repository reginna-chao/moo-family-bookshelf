import type { ApiClient } from "@/api/client";
import { DISABLE_FAILED } from "@/utils/borrowNotificationMessages";
import { getDeviceSubscription } from "@/utils/devicePush";
import { trackPushRemoval } from "@/utils/pendingPushRemoval";
import { clearPushMarker, readPushMarker } from "@/utils/pushMarker";
import type { DevicePushOutcome } from "./enableDevicePush";
import { sessionMatches } from "./pushSession";

const OFF: DevicePushOutcome = { status: "off", error: "" };
const STILL_ON: DevicePushOutcome = { status: "on", error: DISABLE_FAILED };
/** Longest wait from the click, lookup included: neither the transport, `unsubscribe()` nor the
 *  subscription lookup (`getSubscription()` after the service worker is ready) has a timeout. */
const DISABLE_WAIT_MS = 10_000;

interface Lookup {
  sub: PushSubscription | null;
  failed: boolean;
}

/**
 * Unsubscribe this device and tell the server, all within `DISABLE_WAIT_MS` of the call. A session
 * that no longer matches (`sessionMatches`: same userId AND the stored session's server is
 * `apiClient`'s) — at the click, or once the subscription lookup returns — touches nothing and sends
 * no request (its logout already cleaned up; another account's enable, or the same account's on
 * another server, must never be undone). A lookup still unanswered at the deadline ends it on with
 * an error, nothing sent and the marker kept; its late answer is ignored. For a matching session
 * this server's marker is read once, right after the lookup: the endpoint it names (else the
 * device's) is the one removed, so a marker a resync rotated meanwhile is still honoured; another
 * server's marker is ignored. The server removal and the browser unsubscribe start in the same
 * synchronous step, with nothing awaited between that read and the unsubscribe. Off as soon as
 * EITHER side confirms (the device unsubscribed, or the server removed the subscription); the other
 * keeps running in the background, and the server removal is tracked by `trackPushRemoval` so an
 * enable right after waits for it before registering. When both have failed, or neither has
 * confirmed by the deadline, the marker stays and the switch stays on with an error. A side with
 * nothing to do counts as done (no subscription after a lookup that worked; no endpoint to remove).
 * The marker is cleared only when this server's marker was read after the lookup, the session still
 * matches and the marker still names that endpoint — a later enable's marker survives.
 */
export async function disableDevicePush(
  apiClient: ApiClient,
  userId: string,
): Promise<DevicePushOutcome> {
  if (!sessionMatches(userId, apiClient)) return OFF;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), DISABLE_WAIT_MS);
  });
  try {
    return await disableBefore(apiClient, userId, expired);
  } finally {
    clearTimeout(timer);
  }
}

/** The disable itself; `expired` resolves at the deadline shared by the lookup and the wait. */
async function disableBefore(
  apiClient: ApiClient,
  userId: string,
  expired: Promise<null>,
): Promise<DevicePushOutcome> {
  const lookup = await Promise.race([lookupSubscription(), expired]);
  if (lookup === null) return STILL_ON;
  if (!sessionMatches(userId, apiClient)) return OFF;
  const seenEndpoint = readPushMarker(
    userId,
    apiClient.getEndpoint(),
  )?.endpoint;
  const endpoint = seenEndpoint ?? lookup.sub?.endpoint;
  // Keep the unsubscribe ahead of the first network await: Chrome unsubscribes the registration's
  // current subscription, whatever object it is called on.
  const removed = endpoint
    ? removeOnServer(apiClient, userId, endpoint)
    : Promise.resolve(true);
  const released = lookup.failed ? Promise.resolve(false) : release(lookup.sub);
  if (!(await firstSuccess(released, removed, expired))) return STILL_ON;
  if (stillMarked(userId, apiClient, seenEndpoint)) clearPushMarker(userId);
  return OFF;
}

/** The device's subscription; never rejects (a lookup that throws reads as `failed`). */
function lookupSubscription(): Promise<Lookup> {
  return getDeviceSubscription().then(
    (sub) => ({ sub, failed: false }),
    () => ({ sub: null, failed: true }),
  );
}

/** True as soon as either side resolves true; false once both resolved false or `expired` resolved
 *  first. Never rejects. */
function firstSuccess(
  a: Promise<boolean>,
  b: Promise<boolean>,
  expired: Promise<null>,
): Promise<boolean> {
  const verdict = new Promise<boolean>((resolve) => {
    let failures = 0;
    const settle = (ok: boolean): void => {
      failures += ok ? 0 : 1;
      if (ok || failures === 2) resolve(ok);
    };
    for (const side of [a, b]) side.then(settle, () => settle(false));
  });
  return Promise.race([verdict, expired.then(() => false)]);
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

/** A marker for `apiClient`'s server was seen, the session still matches `userId` on that server
 *  and that server's marker still names `seenEndpoint`. */
function stillMarked(
  userId: string,
  apiClient: ApiClient,
  seenEndpoint: string | undefined,
): boolean {
  if (seenEndpoint === undefined) return false;
  return (
    sessionMatches(userId, apiClient) &&
    readPushMarker(userId, apiClient.getEndpoint())?.endpoint === seenEndpoint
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
