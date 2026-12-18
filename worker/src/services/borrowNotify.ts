/** Borrow-event Web Push: encrypt `{"type": …}` for each of the target's subscriptions, send, then prune / refresh
 *  in at most one write. Design and residuals: docs/architecture.md → 借閱推播通知. */
import { getVapidConfig, type Env, type VapidConfig } from "../utils/env";
import { summarizeErrorForLog } from "../utils/errorLog";
import {
  BorrowStatus,
  type PushSubscriptionEntry,
  type PushSubscriptionRecord,
} from "../kv/schema";
import {
  putPushSubscriptions,
  readPushSubscriptions,
} from "../kv/pushSubscriptions";
import { dropEndpoints, touchEndpoints } from "./pushSubscription";
import { decodeBase64Url } from "./webPush/base64url";
import { encryptPushPayload } from "./webPush/encrypt";
import { buildVapidAuthorization } from "./webPush/vapid";
import { sendWebPush, type PushDeliveryOutcome } from "./webPush/send";

export type BorrowNotifyType =
  "borrow-request" | "borrow-lent" | "borrow-rejected";

/** A delivered subscription whose `refreshedAt` is older than this is refreshed, so an owner who never opens the PWA keeps it. */
const PUSH_REFRESH_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

const encoder = new TextEncoder();

/** The notification a PATCH to `status` sends the borrower: LENT and REJECTED only. */
export function borrowNotifyTypeForStatus(
  status: BorrowStatus,
): BorrowNotifyType | null {
  if (status === BorrowStatus.LENT) return "borrow-lent";
  if (status === BorrowStatus.REJECTED) return "borrow-rejected";
  return null;
}

/** One VAPID signature per push-service origin per call, shared by concurrent sends to that origin. */
function vapidSigner(
  config: VapidConfig,
  nowSec: number,
): (endpoint: string) => Promise<string> {
  const byOrigin = new Map<string, Promise<string>>();
  return (endpoint) => {
    const origin = new URL(endpoint).origin;
    let authorization = byOrigin.get(origin);
    if (!authorization) {
      authorization = buildVapidAuthorization(origin, config, nowSec);
      byOrigin.set(origin, authorization);
    }
    return authorization;
  };
}

async function deliver(
  entry: PushSubscriptionEntry,
  plaintext: Uint8Array,
  authorizationFor: (endpoint: string) => Promise<string>,
  fetchFn: typeof fetch,
): Promise<PushDeliveryOutcome> {
  const uaPublic = decodeBase64Url(entry.p256dh);
  const authSecret = decodeBase64Url(entry.auth);
  if (!uaPublic || !authSecret) return "failed";
  const [body, authorization] = await Promise.all([
    encryptPushPayload(plaintext, uaPublic, authSecret),
    authorizationFor(entry.endpoint),
  ]);
  return sendWebPush(entry, body, authorization, fetchFn);
}

function hostOf(endpoint: string): string {
  try {
    return new URL(endpoint).hostname;
  } catch {
    return "invalid";
  }
}

/** The single write-back: gone entries dropped, stale delivered ones refreshed; `null` = nothing to write. */
function nextRecord(
  record: PushSubscriptionRecord,
  outcomes: readonly PushDeliveryOutcome[],
  nowMs: number,
): PushSubscriptionRecord | null {
  const gone = new Set<string>();
  const stale = new Set<string>();
  record.subscriptions.forEach((entry, i) => {
    if (outcomes[i] === "gone") gone.add(entry.endpoint);
    const age = nowMs - Date.parse(entry.refreshedAt);
    if (outcomes[i] === "ok" && age > PUSH_REFRESH_AFTER_MS) {
      stale.add(entry.endpoint);
    }
  });
  if (gone.size === 0 && stale.size === 0) return null;
  const nowIso = new Date(nowMs).toISOString();
  return touchEndpoints(dropEndpoints(record, gone), stale, nowIso);
}

async function notifySubscriptions(
  kv: KVNamespace,
  config: VapidConfig,
  targetUserId: string,
  type: BorrowNotifyType,
  fetchFn: typeof fetch,
): Promise<void> {
  const nowMs = Date.now();
  const record = await readPushSubscriptions(kv, targetUserId, nowMs);
  if (record.subscriptions.length === 0) return;

  const plaintext = encoder.encode(JSON.stringify({ type }));
  const authorizationFor = vapidSigner(config, Math.floor(nowMs / 1000));
  const settled = await Promise.allSettled(
    record.subscriptions.map((entry) =>
      deliver(entry, plaintext, authorizationFor, fetchFn),
    ),
  );
  const outcomes = settled.map((r): PushDeliveryOutcome =>
    r.status === "fulfilled" ? r.value : "failed",
  );

  const failedHosts = record.subscriptions
    .filter((_, i) => outcomes[i] === "failed")
    .map((entry) => hostOf(entry.endpoint));
  if (failedHosts.length > 0) {
    // Host and count only: an endpoint is a device-bound capability URL.
    console.warn("PUSH_NOTIFY_PARTIAL_FAILURE", {
      failed: failedHosts.length,
      hosts: [...new Set(failedHosts)],
    });
  }

  const next = nextRecord(record, outcomes, nowMs);
  if (next) await putPushSubscriptions(kv, targetUserId, next);
}

/**
 * Push one borrow event to every subscription of `targetUserId`. With no VAPID
 * configuration it returns at once and performs no KV operation. Otherwise one
 * `push:` read, one send per subscription, and at most one write (404 / 410
 * pruned; delivered entries older than 7 days refreshed). Never rejects: any
 * other error is logged as `PUSH_NOTIFY_FAILED` (summary only) and swallowed.
 */
export async function notifyBorrowEvent(
  env: Env,
  targetUserId: string,
  type: BorrowNotifyType,
  fetchFn: typeof fetch = fetch,
): Promise<void> {
  const config = getVapidConfig(env);
  if (!config) return;
  try {
    await notifySubscriptions(env.KV, config, targetUserId, type, fetchFn);
  } catch (e) {
    console.error("PUSH_NOTIFY_FAILED", { err: summarizeErrorForLog(e) });
  }
}
