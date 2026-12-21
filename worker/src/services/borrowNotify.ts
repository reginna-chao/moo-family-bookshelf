/** Borrow-event Web Push: encrypt `{"type": …}` for each of the target's subscriptions whose login is still valid,
 *  send, then prune / refresh in at most one write. Design and residuals: docs/architecture.md → 借閱推播通知. */
import { getVapidConfig, type Env, type VapidConfig } from "../utils/env";
import { summarizeErrorForLog } from "../utils/errorLog";
import {
  BorrowStatus,
  type PushSubscriptionEntry,
  type PushSubscriptionRecord,
} from "../kv/schema";
import { getAuthTokenRecord } from "../kv/auth";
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

/** A delivered subscription whose `refreshedAt` is older than this is refreshed, so a device that keeps receiving does not expire. */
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

/** The subscriptions whose registering login is still a live `token:` record of the target, in stored order.
 *  One read per distinct login; a read that throws rejects, so nothing is sent on an unknown login. */
async function liveSubscriptions(
  kv: KVNamespace,
  targetUserId: string,
  subscriptions: readonly PushSubscriptionEntry[],
): Promise<PushSubscriptionEntry[]> {
  const hashes = [...new Set(subscriptions.map((entry) => entry.tokenHash))];
  const records = await Promise.all(
    hashes.map((hash) => getAuthTokenRecord(kv, hash)),
  );
  const live = new Set(
    hashes.filter((_, i) => records[i]?.userId === targetUserId),
  );
  return subscriptions.filter((entry) => live.has(entry.tokenHash));
}

/** The single write-back: gone entries dropped, stale delivered ones refreshed; `null` = nothing to write.
 *  `outcomes` is keyed by endpoint; an entry without one (its login is dead) is kept unchanged. */
function nextRecord(
  record: PushSubscriptionRecord,
  outcomes: ReadonlyMap<string, PushDeliveryOutcome>,
  nowMs: number,
): PushSubscriptionRecord | null {
  const gone = new Set<string>();
  const stale = new Set<string>();
  for (const { endpoint, refreshedAt } of record.subscriptions) {
    const outcome = outcomes.get(endpoint);
    if (outcome === "gone") gone.add(endpoint);
    const age = nowMs - Date.parse(refreshedAt);
    if (outcome === "ok" && age > PUSH_REFRESH_AFTER_MS) stale.add(endpoint);
  }
  if (gone.size === 0 && stale.size === 0) return null;
  const nowIso = new Date(nowMs).toISOString();
  return touchEndpoints(dropEndpoints(record, gone), stale, nowIso);
}

/** Host and count only: an endpoint is a device-bound capability URL. */
function warnFailedHosts(
  outcomes: ReadonlyMap<string, PushDeliveryOutcome>,
): void {
  const failedHosts = [...outcomes]
    .filter(([, outcome]) => outcome === "failed")
    .map(([endpoint]) => hostOf(endpoint));
  if (failedHosts.length === 0) return;
  console.warn("PUSH_NOTIFY_PARTIAL_FAILURE", {
    failed: failedHosts.length,
    hosts: [...new Set(failedHosts)],
  });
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
  // Skipped, never deleted: a lagging KV read can miss a login that was just issued.
  const live = await liveSubscriptions(kv, targetUserId, record.subscriptions);
  if (live.length === 0) return;

  const plaintext = encoder.encode(JSON.stringify({ type }));
  const authorizationFor = vapidSigner(config, Math.floor(nowMs / 1000));
  const settled = await Promise.allSettled(
    live.map((entry) => deliver(entry, plaintext, authorizationFor, fetchFn)),
  );
  const outcomes = new Map<string, PushDeliveryOutcome>(
    settled.map((r, i) => [
      live[i].endpoint,
      r.status === "fulfilled" ? r.value : "failed",
    ]),
  );
  warnFailedHosts(outcomes);

  const next = nextRecord(record, outcomes, nowMs);
  if (next) await putPushSubscriptions(kv, targetUserId, next);
}

/**
 * Push one borrow event to every subscription of `targetUserId` whose login is
 * still valid. With no VAPID configuration it returns at once and performs no KV
 * operation. Otherwise one `push:` read + one `token:` read per distinct login
 * (none without a subscription), one send per live subscription, and at most one
 * write (404 / 410 pruned; delivered entries older than 7 days refreshed). An
 * entry whose `token:` record is gone or names another user is skipped and kept
 * as is until it expires. Never rejects: any other error, a failed `token:` read
 * included, is logged as `PUSH_NOTIFY_FAILED` (summary only) and swallowed.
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
