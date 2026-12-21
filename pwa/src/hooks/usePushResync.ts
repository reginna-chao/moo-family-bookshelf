import { useEffect } from "react";
import type { ApiClient } from "@/api/client";
import {
  getDeviceSubscription,
  getPushSupport,
  subscriptionUsesKey,
  toWireSubscription,
  type WirePushSubscription,
} from "@/utils/devicePush";
import {
  trackPushRegistration,
  waitForPushRegistrations,
} from "@/utils/pendingPushRegistration";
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

/** How much of the auth token a mark keeps: enough to tell one login from another. */
const TOKEN_TAG_LENGTH = 16;

/** Longest wait for this user's registrations already running: the transport has no timeout. */
const RUNNING_REGISTRATION_WAIT_MS = 10_000;

/**
 * Keep this device's borrow-notification subscription in step with the server
 * on every session start and every change of login (rules in order): no
 * session / token / push support → nothing; permission not granted → drop the
 * marker; once the subscription lookup returns, a session that no longer
 * matches (`sessionMatches`: same userId AND the stored session's server is
 * `apiClient`'s) → nothing; no subscription → drop the marker; a subscription
 * without this user's marker for `apiClient`'s server (none, an older-format
 * one, another server's) → unsubscribe (never register it); a mark changed
 * while the server's key is read → nothing; a marked one made with another
 * server key → unsubscribe and drop the marker; otherwise, while the session
 * still matches after reading the server's key, register again when the
 * endpoint changed, the mark is a week old, or the mark's `tokenTag` is not the current login's
 * (the server stops sending to a subscription once the login that registered
 * it is revoked; a mark without a tag counts as another login). The server
 * keeps the login of the last registration, so before sending, wait (at most
 * `RUNNING_REGISTRATION_WAIT_MS`) for this user's registrations still running
 * in this tab, an earlier resync's or an enable's. Not settled in time, or
 * afterwards the session left, the stored mark is no longer the one read, or a
 * disable's server removal is pending (`hasPushRemoval`) → nothing, the mark
 * left as it is for the next session start to judge. After registering, refresh
 * the mark, current login's tag included, only while the session still matches
 * and the stored mark is still the one read (a disable or an enable meanwhile
 * owns it). The registration, mark refresh included, is tracked
 * (`trackPushRegistration`) until it settles, so a disable's server removal and
 * the next resync go out only after it; the wait before it is not tracked.
 */
export function usePushResync(
  apiClient: ApiClient,
  userId: string | null,
  authToken: string | null,
): void {
  useEffect(() => {
    if (!userId || !authToken || getPushSupport() !== "supported") return;
    let cancelled = false;
    void resyncPush(apiClient, userId, authToken, () => cancelled);
    return () => {
      cancelled = true;
    };
  }, [apiClient, userId, authToken]);
}

/** Never throws: a failed step leaves everything as it was until the next session start or login. */
async function resyncPush(
  apiClient: ApiClient,
  userId: string,
  authToken: string,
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
    const tokenTag = authToken.slice(0, TOKEN_TAG_LENGTH);
    const sameLogin = marker.tokenTag === tokenTag;
    if (sub.endpoint === marker.endpoint && fresh && sameLogin) return;
    const wire = toWireSubscription(sub);
    if (!wire) return;
    // The server keeps the login of the LAST registration, so an older one must land first.
    if (
      !(await waitForPushRegistrations(userId, RUNNING_REGISTRATION_WAIT_MS))
    ) {
      return;
    }
    // No await from here to the PUT.
    if (isCancelled() || !sessionMatches(userId, apiClient)) return;
    if (!isStoredPushMarker(userId, marker)) return;
    // A disable's removal is pending: it must be the last server change, so neither PUT nor mark.
    if (hasPushRemoval(userId)) return;
    const registered = registerAndMark(
      apiClient,
      userId,
      marker,
      wire,
      tokenTag,
      isCancelled,
    );
    // A disable meanwhile sends its server removal only once this (marker write included) settles.
    trackPushRegistration(userId, registered);
    await registered;
  } catch {
    // Offline, refused or rate-limited: the next session start or login tries again.
  }
}

/** Register `wire` again, then refresh the mark under the rules of `usePushResync`; rejects when
 *  the registration fails. */
async function registerAndMark(
  apiClient: ApiClient,
  userId: string,
  marker: PushMarker,
  wire: WirePushSubscription,
  tokenTag: string,
  isCancelled: () => boolean,
): Promise<void> {
  await apiClient.push.register(userId, wire);
  // A login on another server meanwhile may have written its own marker: never overwrite it.
  if (isCancelled() || !sessionMatches(userId, apiClient)) return;
  // A disable (marker cleared) or a new enable (marker rewritten) during the PUT owns it now.
  if (!isStoredPushMarker(userId, marker)) return;
  const server = apiClient.getEndpoint();
  writePushMarker(userId, server, wire.endpoint, undefined, tokenTag);
}
