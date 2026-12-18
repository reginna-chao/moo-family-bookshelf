import { useEffect } from "react";
import type { ApiClient } from "@/api/client";
import {
  getDeviceSubscription,
  getPushSupport,
  subscriptionUsesKey,
  toWireSubscription,
  type WirePushSubscription,
} from "@/utils/devicePush";
import { trackPushRegistration } from "@/utils/pendingPushRegistration";
import { hasPushRemoval } from "@/utils/pendingPushRemoval";
import {
  clearPushMarker,
  isStoredPushMarker,
  readPushMarker,
  writePushMarker,
  type PushMarker,
} from "@/utils/pushMarker";
import { sessionMatches } from "./pushSession";

/** A marked subscription is registered again once its mark is this old, so the server keeps it. */
const RESYNC_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Keep this device's borrow-notification subscription in step with the server
 * on every session start (rules in order): no session / token / push support →
 * nothing; permission not granted → drop the marker; once the subscription
 * lookup returns, a session that no longer matches (`sessionMatches`: same
 * userId AND the stored session's server is `apiClient`'s) → nothing; no
 * subscription → drop the marker; a subscription without this user's marker
 * for `apiClient`'s server (none, an older-format one, another server's) →
 * unsubscribe (never register it); a mark changed while the server's key is
 * read → nothing; a marked one made with another server key →
 * unsubscribe and drop the marker; otherwise, while the session still matches
 * after reading the server's key, register again when the endpoint changed or
 * the mark is a week old — unless a disable's server removal for this user is
 * pending (`hasPushRemoval`), then nothing — and refresh the mark only while
 * the session still matches and the stored mark is still the one read before
 * (a disable or an enable meanwhile owns it). That registration, mark refresh
 * included, is tracked (`trackPushRegistration`) until it settles, so a
 * disable sends its server removal only after it.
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
    if (isCancelled() || !sessionMatches(userId, apiClient)) return;
    const server = apiClient.getEndpoint();
    if (!sub) {
      // Nothing on the device to deliver to, so no marker of any server holds.
      clearPushMarker(userId);
      return;
    }
    const marker = readPushMarker(userId, server);
    // Acts on the judged `sub` only: a re-read could pick up one an enable made meanwhile.
    if (!marker) {
      await sub.unsubscribe().catch(() => false);
      return;
    }
    const config = await apiClient.push.getConfig(userId);
    if (isCancelled() || !config || !sessionMatches(userId, apiClient)) return;
    // A disable or an enable during the GET owns the subscription now: never register or cancel it.
    if (!isStoredPushMarker(userId, marker)) return;
    if (!subscriptionUsesKey(sub, config.vapidPublicKey)) {
      await sub.unsubscribe().catch(() => false);
      // An enable that ran meanwhile rewrote the marker for its new subscription: keep that one.
      if (readPushMarker(userId, server)?.endpoint === marker.endpoint) {
        clearPushMarker(userId);
      }
      return;
    }
    const fresh = Date.now() - marker.at < RESYNC_AFTER_MS;
    if (sub.endpoint === marker.endpoint && fresh) return;
    const wire = toWireSubscription(sub);
    if (!wire) return;
    // A disable's removal is pending: it must be the last server change, so neither PUT nor mark.
    if (hasPushRemoval(userId)) return;
    const registered = registerAndMark(
      apiClient,
      userId,
      marker,
      wire,
      isCancelled,
    );
    // A disable meanwhile sends its server removal only once this (marker write included) settles.
    trackPushRegistration(userId, registered);
    await registered;
  } catch {
    // Offline, refused or rate-limited: the next session start tries again.
  }
}

/** Register `wire` again, then refresh the mark under the rules of `usePushResync`; rejects when
 *  the registration fails. */
async function registerAndMark(
  apiClient: ApiClient,
  userId: string,
  marker: PushMarker,
  wire: WirePushSubscription,
  isCancelled: () => boolean,
): Promise<void> {
  await apiClient.push.register(userId, wire);
  // A login on another server meanwhile may have written its own marker: never overwrite it.
  if (isCancelled() || !sessionMatches(userId, apiClient)) return;
  // A disable (marker cleared) or a new enable (marker rewritten) during the PUT owns it now.
  if (!isStoredPushMarker(userId, marker)) return;
  writePushMarker(userId, apiClient.getEndpoint(), wire.endpoint);
}
