import { useEffect } from "react";
import type { ApiClient } from "@/api/client";
import {
  getDeviceSubscription,
  getPushSupport,
  subscriptionUsesKey,
  toWireSubscription,
} from "@/utils/devicePush";
import {
  clearPushMarker,
  readPushMarker,
  writePushMarker,
} from "@/utils/pushMarker";

/** A marked subscription is registered again once its mark is this old, so the server keeps it. */
const RESYNC_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Keep this device's borrow-notification subscription in step with the server
 * on every session start (rules in order): no session / token / push support →
 * nothing; permission not granted or no subscription → drop the marker; a
 * subscription without this user's marker → unsubscribe (never register it);
 * a marked one made with another server key → unsubscribe and drop the marker;
 * otherwise register again when the endpoint changed or the mark is a week old.
 */
export function usePushResync(
  apiClient: ApiClient,
  userId: string | null,
  authToken: string | null,
): void {
  useEffect(() => {
    if (!userId || !authToken || getPushSupport() !== "supported") return;
    let cancelled = false;
    void resyncPush(apiClient, userId, () => cancelled);
    return () => {
      cancelled = true;
    };
  }, [apiClient, userId, authToken]);
}

/** Never throws: a failed step leaves everything as it was until the next session start. */
async function resyncPush(
  apiClient: ApiClient,
  userId: string,
  isCancelled: () => boolean,
): Promise<void> {
  try {
    if (Notification.permission !== "granted") {
      clearPushMarker(userId);
      return;
    }
    const sub = await getDeviceSubscription();
    if (isCancelled()) return;
    const marker = readPushMarker(userId);
    if (!sub) {
      if (marker) clearPushMarker(userId);
      return;
    }
    // Acts on the judged `sub` only: a re-read could pick up one an enable made meanwhile.
    if (!marker) {
      await sub.unsubscribe().catch(() => false);
      return;
    }
    const config = await apiClient.push.getConfig(userId);
    if (isCancelled() || !config) return;
    if (!subscriptionUsesKey(sub, config.vapidPublicKey)) {
      await sub.unsubscribe().catch(() => false);
      // An enable that ran meanwhile rewrote the marker for its new subscription: keep that one.
      if (readPushMarker(userId)?.endpoint === marker.endpoint) {
        clearPushMarker(userId);
      }
      return;
    }
    const fresh = Date.now() - marker.at < RESYNC_AFTER_MS;
    if (sub.endpoint === marker.endpoint && fresh) return;
    const wire = toWireSubscription(sub);
    if (!wire) return;
    await apiClient.push.register(userId, wire);
    if (!isCancelled()) writePushMarker(userId, wire.endpoint);
  } catch {
    // Offline, refused or rate-limited: the next session start tries again.
  }
}
