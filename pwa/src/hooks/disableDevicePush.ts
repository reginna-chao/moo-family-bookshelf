import type { ApiClient } from "@/api/client";
import { DISABLE_FAILED } from "@/utils/borrowNotificationMessages";
import { getDeviceSubscription } from "@/utils/devicePush";
import {
  hasPushRegistrations,
  waitForPushRegistrations,
} from "@/utils/pendingPushRegistration";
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
 * this server's marker is read once, right after the lookup, and the browser unsubscribe starts in
 * that same synchronous step. The server removal goes out only once every registration (a
 * resync's or an enable's) still running for this user in this tab has settled
 * (`waitForPushRegistrations`), so disable is the last server change; then the session is
 * re-checked. The endpoint removed is the device's subscription found by the lookup (the only one
 * that can still deliver, whatever the marker names), else the marker's read after the lookup.
 * Registrations still running at the deadline, or a session that left during
 * that wait, mean no removal is sent. The removal, wait included, is tracked by
 * `trackPushRemoval` from the start, so an enable right after waits for it before registering. Off
 * as soon as EITHER side confirms (the device unsubscribed, or the server removed the
 * subscription); the other keeps running in the background. When both have failed, or neither has
 * confirmed by the deadline, the marker stays and the switch stays on with an error. A side with
 * nothing to do counts as done (no subscription after a lookup that worked; no endpoint to remove).
 * The marker is cleared only when this server's marker was read after the lookup, the session still
 * matches and the marker still names that endpoint or the device's — a later enable's marker
 * survives.
 */
export async function disableDevicePush(
  apiClient: ApiClient,
  userId: string,
): Promise<DevicePushOutcome> {
  if (!sessionMatches(userId, apiClient)) return OFF;
  const deadline = Date.now() + DISABLE_WAIT_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), DISABLE_WAIT_MS);
  });
  try {
    return await disableBefore(apiClient, userId, expired, deadline);
  } finally {
    clearTimeout(timer);
  }
}

/** The disable itself; `expired` resolves at `deadline` (epoch ms), the one limit shared by the
 *  lookup, the outcome and the removal's wait for running registrations. */
async function disableBefore(
  apiClient: ApiClient,
  userId: string,
  expired: Promise<null>,
  deadline: number,
): Promise<DevicePushOutcome> {
  const lookup = await Promise.race([lookupSubscription(), expired]);
  if (lookup === null) return STILL_ON;
  if (!sessionMatches(userId, apiClient)) return OFF;
  const seenEndpoint = readPushMarker(
    userId,
    apiClient.getEndpoint(),
  )?.endpoint;
  // No await before this call: Chrome unsubscribes the registration's current subscription,
  // whatever object it is called on.
  const released = lookup.failed ? Promise.resolve(false) : release(lookup.sub);
  const owned = ownedEndpoints(seenEndpoint, lookup.sub);
  // One subscription per registration: an older marked endpoint can no longer deliver.
  const endpoint = lookup.sub?.endpoint ?? seenEndpoint;
  const removed = endpoint
    ? startRemoval(apiClient, userId, endpoint, deadline)
    : Promise.resolve(true);
  if (!(await firstSuccess(released, removed, expired))) return STILL_ON;
  if (stillMarked(userId, apiClient, owned)) clearPushMarker(userId);
  return OFF;
}

/** The device's subscription; never rejects (a lookup that throws reads as `failed`). */
function lookupSubscription(): Promise<Lookup> {
  return getDeviceSubscription().then(
    (sub) => ({ sub, failed: false }),
    () => ({ sub: null, failed: true }),
  );
}

/** None without a marker; else the marker's endpoint and the device's, which a resync may mark. */
function ownedEndpoints(
  seenEndpoint: string | undefined,
  sub: PushSubscription | null,
): readonly string[] {
  if (seenEndpoint === undefined) return [];
  return sub ? [seenEndpoint, sub.endpoint] : [seenEndpoint];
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

/** Start the server removal and track it, wait included, so an enable right after waits for it. */
function startRemoval(
  apiClient: ApiClient,
  userId: string,
  endpoint: string,
  deadline: number,
): Promise<boolean> {
  const removed = removeAfterRegistrations(
    apiClient,
    userId,
    endpoint,
    deadline,
  );
  trackPushRemoval(userId, removed);
  return removed;
}

/** Remove on the server once no registration runs (sent at once when none does): true once
 *  removed, false on any failure, at the deadline or when the session left. Never rejects. */
async function removeAfterRegistrations(
  apiClient: ApiClient,
  userId: string,
  endpoint: string,
  deadline: number,
): Promise<boolean> {
  try {
    if (hasPushRegistrations(userId)) {
      const left = deadline - Date.now();
      if (!(await waitForPushRegistrations(userId, left))) return false;
      if (!sessionMatches(userId, apiClient)) return false;
    }
    await apiClient.push.remove(userId, endpoint);
    return true;
  } catch {
    return false;
  }
}

/** The session still matches `userId` on `apiClient`'s server and that server's marker names one of
 *  `owned` (none when no marker was read after the lookup). */
function stillMarked(
  userId: string,
  apiClient: ApiClient,
  owned: readonly string[],
): boolean {
  if (owned.length === 0 || !sessionMatches(userId, apiClient)) return false;
  const marked = readPushMarker(userId, apiClient.getEndpoint())?.endpoint;
  return marked !== undefined && owned.includes(marked);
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
