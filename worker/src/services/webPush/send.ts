/** One Web Push delivery (RFC 8030 §5) of an already-encrypted body. Writes no log: the caller summarizes. */
import type { PushSubscriptionEntry } from "../../kv/schema";

/** Seconds the push service may hold the message for an offline device. */
const PUSH_TTL_SECONDS = 86400;
const PUSH_TIMEOUT_MS = 5000;

/** `gone` = the push service says the subscription no longer exists (404 / 410) and may be pruned. */
export type PushDeliveryOutcome = "ok" | "gone" | "failed";

/**
 * POST the `aes128gcm` body to the subscription's endpoint with a 5-second
 * timeout. 2xx ⇒ `ok`; 404 / 410 ⇒ `gone`; everything else ⇒ `failed`,
 * including 401 / 403 (most likely our own VAPID setup, which must not prune
 * every subscription at once) and a thrown fetch. A redirect is never
 * followed (`redirect: "manual"`), so a 3xx counts as `failed` and the push-host
 * allowlist cannot be bypassed through one. Never rejects.
 */
export async function sendWebPush(
  entry: PushSubscriptionEntry,
  body: Uint8Array,
  authorization: string,
  fetchFn: typeof fetch = fetch,
): Promise<PushDeliveryOutcome> {
  let response: Response;
  try {
    response = await fetchFn(entry.endpoint, {
      method: "POST",
      headers: {
        TTL: String(PUSH_TTL_SECONDS),
        Urgency: "normal",
        "Content-Encoding": "aes128gcm",
        "Content-Type": "application/octet-stream",
        Authorization: authorization,
      },
      body,
      redirect: "manual",
      signal: AbortSignal.timeout(PUSH_TIMEOUT_MS),
    });
  } catch {
    return "failed";
  }
  // Release the connection: an invocation has few simultaneous connections and the body is unused.
  try {
    await response.body?.cancel();
  } catch {
    // Nothing to release.
  }
  if (response.status >= 200 && response.status < 300) return "ok";
  if (response.status === 404 || response.status === 410) return "gone";
  return "failed";
}
