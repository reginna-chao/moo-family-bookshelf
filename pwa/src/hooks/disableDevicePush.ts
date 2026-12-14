import type { ApiClient } from "@/api/client";
import { DISABLE_FAILED } from "@/utils/borrowNotificationMessages";
import { getDeviceSubscription } from "@/utils/devicePush";
import { trackPushRemoval } from "@/utils/pendingPushRemoval";
import { clearPushMarker, readPushMarker } from "@/utils/pushMarker";
import { sessionBelongsTo, type DevicePushOutcome } from "./enableDevicePush";

const OFF: DevicePushOutcome = { status: "off", error: "" };

/**
 * Unsubscribe this device and tell the server. A session that no longer belongs to `userId` — at the
 * click, or once the subscription lookup returns — touches nothing (its logout already cleaned up,
 * and another account's enable must never be undone). For the same account the marker is read once,
 * right after the lookup: the endpoint it names (else the device's) is the one removed, so a marker a
 * resync rotated meanwhile is still honoured. Nothing awaits between that read and the unsubscribe.
 * Off as soon as the device has unsubscribed; the server call then finishes in the background,
 * tracked by `trackPushRemoval` so an enable right after waits for it before registering. When the
 * device could not unsubscribe, the server decides: off once it removed the subscription, else the
 * marker stays and the switch stays on with an error. The marker is cleared only while the session
 * is still this user's and it still names the endpoint read after the lookup — a later enable's
 * marker survives.
 */
export async function disableDevicePush(
  apiClient: ApiClient,
  userId: string,
): Promise<DevicePushOutcome> {
  if (!sessionBelongsTo(userId)) return OFF;
  let sub: PushSubscription | null = null;
  let lookupFailed = false;
  try {
    sub = await getDeviceSubscription();
  } catch {
    lookupFailed = true;
  }
  if (!sessionBelongsTo(userId)) return OFF;
  const seenEndpoint = readPushMarker(userId)?.endpoint;
  const endpoint = seenEndpoint ?? sub?.endpoint;
  // Keep the unsubscribe ahead of the first network await: Chrome unsubscribes the registration's
  // current subscription, whatever object it is called on.
  const removed = endpoint
    ? removeOnServer(apiClient, userId, endpoint)
    : Promise.resolve(true);
  const released = lookupFailed ? Promise.resolve(false) : release(sub);
  if (!(await released) && !(await removed)) {
    return { status: "on", error: DISABLE_FAILED };
  }
  if (stillMarked(userId, seenEndpoint)) clearPushMarker(userId);
  return OFF;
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

/** The session still belongs to `userId` and its marker still names `seenEndpoint`. */
function stillMarked(
  userId: string,
  seenEndpoint: string | undefined,
): boolean {
  return (
    sessionBelongsTo(userId) &&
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
