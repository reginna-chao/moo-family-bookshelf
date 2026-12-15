import { ApiError } from "moo-family-bookshelf-shared/api/types";
import type { ApiClient } from "@/api/client";
import { ENABLE_FAILED } from "@/utils/borrowNotificationMessages";
import {
  getDeviceSubscription,
  subscribeDevice,
  subscriptionUsesKey,
  toWireSubscription,
} from "@/utils/devicePush";
import { waitForPushRemoval } from "@/utils/pendingPushRemoval";
import {
  clearPushMarker,
  readPushMarker,
  writePushMarker,
} from "@/utils/pushMarker";
import { buildRetryMessage } from "@/utils/retryMessage";
import { sessionMatches } from "./pushSession";
import type { BorrowNotificationStatus } from "./useBorrowNotifications";

export interface DevicePushOutcome {
  status: BorrowNotificationStatus;
  error: string;
}

const LEFT_SESSION: DevicePushOutcome = { status: "off", error: "" };
/** Longest wait for a pending removal: the transport has no timeout, and the switch must not hang. */
const PENDING_REMOVAL_WAIT_MS = 10_000;

/**
 * Ask, drop any subscription this user did not make, subscribe, mark, then register. After the
 * prompt it first waits (at most `PENDING_REMOVAL_WAIT_MS`) for this user's server removal still
 * running from a recent disable, so that removal cannot land after the registration and drop it;
 * another account's removal is never waited for. The session is re-checked (`sessionMatches`: same
 * userId AND the stored session's server is `apiClient`'s) after the prompt, after that wait and
 * after subscribing. A logout, another account, or the same account signed in on another server
 * meanwhile ends it as `off`, with any new subscription cancelled and no marker or registration left
 * — so a tab still bound to the old server never keeps or registers a subscription made with that
 * server's key.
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
    await dropForeignSubscription(userId, key);
    sub = await subscribeDevice(key);
  } catch {
    return { status: "off", error: ENABLE_FAILED };
  }
  if (!sessionMatches(userId, apiClient)) {
    await sub.unsubscribe().catch(() => false);
    return LEFT_SESSION;
  }
  return registerSubscription(apiClient, userId, sub);
}

/** Mark `sub` as this user's, then register it; a failure unsubscribes and drops the marker. */
async function registerSubscription(
  apiClient: ApiClient,
  userId: string,
  sub: PushSubscription,
): Promise<DevicePushOutcome> {
  try {
    const wire = toWireSubscription(sub);
    if (!wire) throw new Error("subscription has no endpoint or keys");
    // Marked before the PUT, so a resync running meanwhile cannot take it for a foreign one.
    writePushMarker(userId, wire.endpoint);
    await apiClient.push.register(userId, wire);
    return { status: "on", error: "" };
  } catch (err) {
    await sub.unsubscribe().catch(() => false);
    clearPushMarker(userId);
    return { status: "off", error: enableErrorText(err) };
  }
}

/** A subscription left by another account, or made with an old server key, must not be reused. */
async function dropForeignSubscription(
  userId: string,
  key: string,
): Promise<void> {
  const existing = await getDeviceSubscription();
  if (!existing) return;
  const marker = readPushMarker(userId);
  const ours =
    marker?.endpoint === existing.endpoint &&
    subscriptionUsesKey(existing, key);
  if (!ours) await existing.unsubscribe();
}

function enableErrorText(err: unknown): string {
  if (err instanceof ApiError && err.code === "RATE_LIMITED") {
    return buildRetryMessage("RATE_LIMITED", err.retryAfter ?? 0);
  }
  return ENABLE_FAILED;
}
