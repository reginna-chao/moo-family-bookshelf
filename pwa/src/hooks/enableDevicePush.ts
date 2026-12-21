import { ApiError } from "moo-family-bookshelf-shared/api/types";
import type { ApiClient } from "@/api/client";
import { ENABLE_FAILED } from "@/utils/borrowNotificationMessages";
import {
  getDeviceSubscription,
  subscribeDevice,
  subscriptionUsesKey,
  toWireSubscription,
} from "@/utils/devicePush";
import { trackPushRegistration } from "@/utils/pendingPushRegistration";
import { waitForPushRemoval } from "@/utils/pendingPushRemoval";
import {
  clearPushMarker,
  isStoredPushMarker,
  readPushMarker,
  writePushMarker,
  type PushMarker,
} from "@/utils/pushMarker";
import { buildRetryMessage } from "@/utils/retryMessage";
import { sessionMatches, storedPushSession } from "./pushSession";
import type { BorrowNotificationStatus } from "./useBorrowNotifications";

export interface DevicePushOutcome {
  status: BorrowNotificationStatus;
  error: string;
}

const LEFT_SESSION: DevicePushOutcome = { status: "off", error: "" };
/** Longest wait for a pending removal: the transport has no timeout, and the switch must not hang. */
const PENDING_REMOVAL_WAIT_MS = 10_000;

/**
 * Ask, drop any subscription this user did not make on `apiClient`'s server, subscribe, mark (the
 * marker names that server), then register; a failed registration undoes only its own marker and
 * subscription (`registerSubscription`). After the prompt it first waits (at most
 * `PENDING_REMOVAL_WAIT_MS`) for this user's server removal still running from a recent disable,
 * so that removal cannot land after the registration and drop it;
 * another account's removal is never waited for. The registration is tracked
 * (`trackPushRegistration`) from the start of its PUT until it succeeded or its own marker is
 * cleared, so a resync or a disable's server removal goes out only after it. The session is
 * re-checked (`sessionMatches`: same userId AND the stored session's server is `apiClient`'s)
 * after the prompt, after that wait and after subscribing. A logout, another account, or the same
 * account signed in on another server meanwhile ends it as `off`, with no marker or registration
 * left and the new subscription cancelled — unless the session stored now has its own marker naming
 * it (servers sharing a key get the same subscription back from `subscribe()`), so a tab still bound
 * to the old server never keeps or registers a subscription made with that server's key and never
 * cancels the new session's. It is also re-checked after the subscription lookup, before anything is
 * dropped, and after dropping one, before subscribing.
 */
export async function enableDevicePush(
  apiClient: ApiClient,
  userId: string,
  key: string,
): Promise<DevicePushOutcome> {
  const permission = await Notification.requestPermission();
  if (!sessionMatches(userId, apiClient)) return LEFT_SESSION;
  if (permission === "denied") return { status: "denied", error: "" };
  if (permission !== "granted") return { status: "off", error: "" };
  // A removal still running from a recent disable could land after the PUT and drop it.
  await waitForPushRemoval(userId, PENDING_REMOVAL_WAIT_MS);
  if (!sessionMatches(userId, apiClient)) return LEFT_SESSION;
  let sub: PushSubscription;
  try {
    if (!(await dropForeignSubscription(apiClient, userId, key))) {
      return LEFT_SESSION;
    }
    sub = await subscribeDevice(key);
  } catch {
    return { status: "off", error: ENABLE_FAILED };
  }
  if (!sessionMatches(userId, apiClient)) {
    // Sharing the key, `subscribe()` may have handed back the new session's own subscription.
    if (!claimedByStoredSession(sub)) {
      await sub.unsubscribe().catch(() => false);
    }
    return LEFT_SESSION;
  }
  return registerSubscription(apiClient, userId, sub);
}

/** The session stored now (`storedPushSession`) has a marker for its own server naming `sub`. */
function claimedByStoredSession(sub: PushSubscription): boolean {
  const session = storedPushSession();
  if (!session) return false;
  return (
    readPushMarker(session.userId, session.server)?.endpoint === sub.endpoint
  );
}

/** Register `sub`, tracked until `markAndRegister` settles; the unsubscribe after a failure is
 *  awaited here only, because it has no timeout and must not hold up a resync or a disable. */
async function registerSubscription(
  apiClient: ApiClient,
  userId: string,
  sub: PushSubscription,
): Promise<DevicePushOutcome> {
  const registration = markAndRegister(apiClient, userId, sub);
  trackPushRegistration(userId, registration);
  const { outcome, undone } = await registration;
  await undone;
  return outcome;
}

/** Mark `sub` as this user's on `apiClient`'s server, then register it; a failure undoes only this
 *  call's own marker (cleared once this settles) and subscription (`undone`, still running). */
async function markAndRegister(
  apiClient: ApiClient,
  userId: string,
  sub: PushSubscription,
): Promise<{ outcome: DevicePushOutcome; undone?: Promise<void> }> {
  let written: PushMarker | null = null;
  try {
    const wire = toWireSubscription(sub);
    if (!wire) throw new Error("subscription has no endpoint or keys");
    // Marked before the PUT, so a resync running meanwhile cannot take it for a foreign one.
    written = writePushMarker(userId, apiClient.getEndpoint(), wire.endpoint);
    await apiClient.push.register(userId, wire);
    return { outcome: { status: "on", error: "" } };
  } catch (err) {
    // Not awaited: the marker is cleared in this step, only the unsubscribe keeps running.
    const undone = undoOwnEnable(apiClient, userId, sub, written);
    return { outcome: { status: "off", error: enableErrorText(err) }, undone };
  }
}

/** Chrome's `unsubscribe()` cancels the registration's CURRENT subscription, so it runs only while
 *  this call's marker still stands (or none was written); check, clear and call are synchronous. */
async function undoOwnEnable(
  apiClient: ApiClient,
  userId: string,
  sub: PushSubscription,
  written: PushMarker | null,
): Promise<void> {
  if (written) {
    const ours =
      sessionMatches(userId, apiClient) && isStoredPushMarker(userId, written);
    if (!ours) return;
    clearPushMarker(userId);
  }
  await sub.unsubscribe().catch(() => false);
}

/** A subscription left by another account, by this account on another server, or made with an old
 *  server key, must not be reused. False when the session left before (nothing dropped) or while
 *  dropping it. */
async function dropForeignSubscription(
  apiClient: ApiClient,
  userId: string,
  key: string,
): Promise<boolean> {
  const existing = await getDeviceSubscription();
  // Another tab may have signed in elsewhere and subscribed meanwhile: never cancel that one.
  if (!sessionMatches(userId, apiClient)) return false;
  if (!existing) return true;
  const marker = readPushMarker(userId, apiClient.getEndpoint());
  const ours =
    marker?.endpoint === existing.endpoint &&
    subscriptionUsesKey(existing, key);
  if (ours) return true;
  // `false` means it was already deactivated (Push API spec); a rejection still propagates.
  await existing.unsubscribe();
  // A session that moved meanwhile must not subscribe: it could be handed that session's one.
  return sessionMatches(userId, apiClient);
}

function enableErrorText(err: unknown): string {
  if (err instanceof ApiError && err.code === "RATE_LIMITED") {
    return buildRetryMessage("RATE_LIMITED", err.retryAfter ?? 0);
  }
  return ENABLE_FAILED;
}
