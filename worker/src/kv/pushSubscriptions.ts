/** Thin data access for `push:{userId}` — the account's browser push subscriptions. Writers: `routes/userPush.ts`,
 *  `services/borrowNotify.ts`, the account teardown. Rationale: .claude/rules/backend.md → KV Key Patterns. */
import { toPushSubscriptionRecord } from "../services/pushSubscription";
import {
  kvKeys,
  PUSH_SUBSCRIPTION_MAX_AGE_SEC,
  type PushSubscriptionRecord,
} from "./schema";

/**
 * Read `push:{userId}` as text and rebuild it (`toPushSubscriptionRecord`): a
 * missing key, unparseable JSON or a non-array `subscriptions` reads as empty; a
 * malformed or 30-day-stale entry is dropped alone. A KV failure still throws.
 */
export async function readPushSubscriptions(
  kv: KVNamespace,
  userId: string,
  nowMs: number,
): Promise<PushSubscriptionRecord> {
  const raw = await kv.get(kvKeys.pushSubscriptions(userId));
  if (raw === null) return { subscriptions: [] };
  try {
    return toPushSubscriptionRecord(JSON.parse(raw), nowMs);
  } catch {
    return { subscriptions: [] };
  }
}

/**
 * Write `push:{userId}` with `expirationTtl` = 30 days, so an account whose
 * devices all go quiet expires on its own. An empty list deletes the key instead.
 */
export async function putPushSubscriptions(
  kv: KVNamespace,
  userId: string,
  record: PushSubscriptionRecord,
): Promise<void> {
  const key = kvKeys.pushSubscriptions(userId);
  if (record.subscriptions.length === 0) {
    await kv.delete(key);
    return;
  }
  await kv.put(key, JSON.stringify(record), {
    expirationTtl: PUSH_SUBSCRIPTION_MAX_AGE_SEC,
  });
}

/** Delete `push:{userId}` — whole-account teardown. */
export async function deletePushSubscriptions(
  kv: KVNamespace,
  userId: string,
): Promise<void> {
  await kv.delete(kvKeys.pushSubscriptions(userId));
}
