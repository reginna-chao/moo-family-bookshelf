import type { ApiClient } from "@/api/client";
import { DISABLE_FAILED } from "@/utils/borrowNotificationMessages";
import { getDeviceSubscription } from "@/utils/devicePush";
import { clearPushMarker, readPushMarker } from "@/utils/pushMarker";
import { sessionBelongsTo, type DevicePushOutcome } from "./enableDevicePush";

const OFF: DevicePushOutcome = { status: "off", error: "" };

/**
 * Tell the server and unsubscribe this device side by side. An account no longer signed in here
 * touches nothing (its logout already cleaned up), and the unsubscribe is issued before any
 * network await, so a later enable — another account's included — is never undone.
 * Off once either side worked; when both fail the marker stays and the switch stays on with an error.
 */
export async function disableDevicePush(
  apiClient: ApiClient,
  userId: string,
): Promise<DevicePushOutcome> {
  if (!sessionBelongsTo(userId)) return OFF;
  const markerEndpoint = readPushMarker(userId)?.endpoint;
  let sub: PushSubscription | null = null;
  let lookupFailed = false;
  try {
    sub = await getDeviceSubscription();
  } catch {
    lookupFailed = true;
  }
  const endpoint = markerEndpoint ?? sub?.endpoint;
  // Keep the unsubscribe ahead of the first network await: Chrome unsubscribes the registration's
  // current subscription, whatever object it is called on.
  const [removed, released] = await Promise.allSettled([
    endpoint ? apiClient.push.remove(userId, endpoint) : undefined,
    lookupFailed ? Promise.reject(new Error("no subscription")) : release(sub),
  ]);
  if (removed.status === "rejected" && released.status === "rejected") {
    return { status: "on", error: DISABLE_FAILED };
  }
  // Only the marker seen at the click goes: an enable meanwhile has written a new one.
  if (
    sessionBelongsTo(userId) &&
    readPushMarker(userId)?.endpoint === markerEndpoint
  ) {
    clearPushMarker(userId);
  }
  return OFF;
}

/** Unsubscribe the held subscription; the browser answering `false` counts as a failure. */
async function release(sub: PushSubscription | null): Promise<void> {
  if (sub && !(await sub.unsubscribe())) {
    throw new Error("unsubscribe refused");
  }
}
