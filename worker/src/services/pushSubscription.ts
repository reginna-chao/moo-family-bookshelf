/** Pure rules for `push:{userId}`: endpoint allowlist, body parsing, stored-record rebuild and list edits.
 *  No I/O. Design: docs/architecture.md → 借閱推播通知. */
import {
  MAX_PUSH_SUBSCRIPTIONS,
  PUSH_SUBSCRIPTION_MAX_AGE_SEC,
  type PushSubscriptionEntry,
  type PushSubscriptionRecord,
} from "../kv/schema";
import { HEX_64 } from "./authRecord";
import { decodeBase64Url } from "./webPush/base64url";

/** Longest endpoint accepted (and the longest one `remove` will look for). */
export const PUSH_ENDPOINT_MAX_LENGTH = 2048;

/** What a device sends; the stored entry adds the login's `tokenHash` and the two timestamps. */
export type PushSubscriptionKeys = Pick<
  PushSubscriptionEntry,
  "endpoint" | "p256dh" | "auth"
>;

/** A device's keys plus the hash of the login that registers them (from the bearer, never the body). */
export type PushRegistration = PushSubscriptionKeys &
  Pick<PushSubscriptionEntry, "tokenHash">;

const EXACT_PUSH_HOSTS: ReadonlySet<string> = new Set([
  "fcm.googleapis.com",
  "updates.push.services.mozilla.com",
]);
const PUSH_HOST_SUFFIXES = [".push.apple.com", ".notify.windows.com"];

/**
 * Whether a push endpoint's host belongs to a known browser push service, so the
 * Worker never POSTs to an arbitrary URL. Source: the community list
 * pushpad/known-push-services; the Apple and Windows suffixes are unverified
 * until a real device registers.
 */
export function isAllowedPushHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (EXACT_PUSH_HOSTS.has(host)) return true;
  return PUSH_HOST_SUFFIXES.some(
    (suffix) => host.endsWith(suffix) && host.length > suffix.length,
  );
}

function isValidEndpointString(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= PUSH_ENDPOINT_MAX_LENGTH
  );
}

function isAllowedEndpointUrl(endpoint: string): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  return (
    url.protocol === "https:" &&
    url.username === "" &&
    url.password === "" &&
    url.port === "" &&
    isAllowedPushHost(url.hostname)
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isValidP256dh(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const bytes = decodeBase64Url(value);
  return bytes?.length === 65 && bytes[0] === 0x04;
}

function isValidAuthSecret(value: unknown): value is string {
  return typeof value === "string" && decodeBase64Url(value)?.length === 16;
}

/**
 * Classify a `PUT /api/user/:id/push` body already narrowed to an object. A
 * missing, non-string or over-long `endpoint`, a non-object `keys`, or keys that
 * are not a 65-byte uncompressed P-256 point and a 16-byte secret ⇒
 * `INVALID_FIELDS`; an endpoint that is not a plain `https:` URL on an allowed
 * push-service host (no credentials, default port) ⇒ `INVALID_PUSH_ENDPOINT`.
 */
export function parsePushSubscriptionBody(
  body: Record<string, unknown>,
):
  | { ok: true; value: PushSubscriptionKeys }
  | { ok: false; code: "INVALID_FIELDS" | "INVALID_PUSH_ENDPOINT" } {
  const { endpoint, keys } = body;
  if (!isValidEndpointString(endpoint)) {
    return { ok: false, code: "INVALID_FIELDS" };
  }
  if (!isAllowedEndpointUrl(endpoint)) {
    return { ok: false, code: "INVALID_PUSH_ENDPOINT" };
  }
  if (!isRecord(keys)) return { ok: false, code: "INVALID_FIELDS" };
  const { p256dh, auth } = keys;
  if (!isValidP256dh(p256dh) || !isValidAuthSecret(auth)) {
    return { ok: false, code: "INVALID_FIELDS" };
  }
  return { ok: true, value: { endpoint, p256dh, auth } };
}

/** Classify a `POST /api/user/:id/push/remove` body: `endpoint`, 1–2048 chars. No allowlist — removal sends nothing. */
export function parseRemoveBody(
  body: Record<string, unknown>,
): { ok: true; endpoint: string } | { ok: false } {
  const { endpoint } = body;
  return isValidEndpointString(endpoint)
    ? { ok: true, endpoint }
    : { ok: false };
}

function isTimestamp(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

function toEntry(value: unknown): PushSubscriptionEntry | null {
  if (!isRecord(value)) return null;
  const { endpoint, p256dh, auth, tokenHash, createdAt, refreshedAt } = value;
  if (
    typeof endpoint !== "string" ||
    endpoint === "" ||
    typeof p256dh !== "string" ||
    typeof auth !== "string" ||
    typeof tokenHash !== "string" ||
    !HEX_64.test(tokenHash) ||
    !isTimestamp(createdAt) ||
    !isTimestamp(refreshedAt)
  ) {
    return null;
  }
  return { endpoint, p256dh, auth, tokenHash, createdAt, refreshedAt };
}

/**
 * Rebuild a stored `push:{userId}` value: anything but an object with a
 * `subscriptions` array reads as empty; a malformed entry is dropped alone, and
 * so is one whose `refreshedAt` is more than 30 days before `nowMs`.
 */
export function toPushSubscriptionRecord(
  raw: unknown,
  nowMs: number,
): PushSubscriptionRecord {
  if (!isRecord(raw) || !Array.isArray(raw.subscriptions)) {
    return { subscriptions: [] };
  }
  const oldest = nowMs - PUSH_SUBSCRIPTION_MAX_AGE_SEC * 1000;
  const subscriptions: PushSubscriptionEntry[] = [];
  for (const item of raw.subscriptions) {
    const entry = toEntry(item);
    if (entry && Date.parse(entry.refreshedAt) >= oldest) {
      subscriptions.push(entry);
    }
  }
  return { subscriptions };
}

/**
 * Add or refresh one subscription. A known endpoint gets the new keys, the new
 * `tokenHash` (so it follows the login registering it now) and `refreshedAt` =
 * `nowIso` (`createdAt` kept); a new one gets both timestamps.
 * Past `MAX_PUSH_SUBSCRIPTIONS` the least recently refreshed entries go.
 */
export function upsertSubscription(
  record: PushSubscriptionRecord,
  entry: PushRegistration,
  nowIso: string,
): PushSubscriptionRecord {
  const existing = record.subscriptions.find(
    (sub) => sub.endpoint === entry.endpoint,
  );
  const others = record.subscriptions.filter(
    (sub) => sub.endpoint !== entry.endpoint,
  );
  const next: PushSubscriptionEntry = {
    ...entry,
    createdAt: existing?.createdAt ?? nowIso,
    refreshedAt: nowIso,
  };
  const subscriptions = [...others, next];
  if (subscriptions.length <= MAX_PUSH_SUBSCRIPTIONS) return { subscriptions };
  const newestFirst = [...subscriptions].sort(
    (a, b) => Date.parse(b.refreshedAt) - Date.parse(a.refreshedAt),
  );
  return { subscriptions: newestFirst.slice(0, MAX_PUSH_SUBSCRIPTIONS) };
}

/** Drop the subscription with this endpoint, if any. */
export function removeSubscription(
  record: PushSubscriptionRecord,
  endpoint: string,
): PushSubscriptionRecord {
  return dropEndpoints(record, new Set([endpoint]));
}

/** Drop every subscription whose endpoint is in `endpoints`. */
export function dropEndpoints(
  record: PushSubscriptionRecord,
  endpoints: ReadonlySet<string>,
): PushSubscriptionRecord {
  return {
    subscriptions: record.subscriptions.filter(
      (sub) => !endpoints.has(sub.endpoint),
    ),
  };
}

/** Set `refreshedAt` = `nowIso` on every subscription whose endpoint is in `endpoints`. */
export function touchEndpoints(
  record: PushSubscriptionRecord,
  endpoints: ReadonlySet<string>,
  nowIso: string,
): PushSubscriptionRecord {
  return {
    subscriptions: record.subscriptions.map((sub) =>
      endpoints.has(sub.endpoint) ? { ...sub, refreshedAt: nowIso } : sub,
    ),
  };
}
