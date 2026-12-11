/** The PWA-only push-subscription requests (`/api/user/:id/push`), exposed as `ApiClient.push`.
 *  Must not import `./client`: the client imports this file. */

import { assertHexId } from "moo-family-bookshelf-shared/api/hexId";
import type { WirePushSubscription } from "../utils/devicePush";
import { unwrap, unwrapVoid } from "./envelopeHelpers";
import type { HttpVerbs } from "./httpVerbs";

export interface PushConfig {
  vapidPublicKey: string;
}

export interface PushSubscriptionApi {
  /** The server's public key; null when the server has no notifications set up. */
  getConfig(userId: string): Promise<PushConfig | null>;
  register(userId: string, sub: WirePushSubscription): Promise<void>;
  /** Idempotent: an endpoint the server does not hold still succeeds. */
  remove(userId: string, endpoint: string): Promise<void>;
}

/** `NOT_FOUND`: a self-hosted Worker older than this feature has no such route. */
const NOT_CONFIGURED_CODES = new Set(["PUSH_NOT_CONFIGURED", "NOT_FOUND"]);

/** An uncompressed P-256 key is 87 base64url characters; anything far longer is not a key. */
const MAX_PUBLIC_KEY_LENGTH = 128;
const BASE64URL = /^[A-Za-z0-9_-]+$/;

function pushPath(userId: string): string {
  assertHexId(userId, "userId");
  return `/api/user/${userId}/push`;
}

/** The `vapidPublicKey` of a reply's `data`, or null when it is not a usable base64url string. */
function readPublicKey(data: unknown): string | null {
  if (typeof data !== "object" || data === null) return null;
  const key = (data as Record<string, unknown>).vapidPublicKey;
  if (typeof key !== "string" || key.length > MAX_PUBLIC_KEY_LENGTH) {
    return null;
  }
  return BASE64URL.test(key) ? key : null;
}

/** Bind the three push requests to an `ApiClient`'s HTTP verbs. A malformed userId rejects. */
export function pushSubscriptionApi(
  http: Pick<HttpVerbs, "get" | "put" | "post">,
): PushSubscriptionApi {
  return {
    async getConfig(userId) {
      const res = await http.get<unknown>(pushPath(userId));
      if (res.error && NOT_CONFIGURED_CODES.has(res.error.code)) return null;
      const vapidPublicKey = readPublicKey(unwrap(res));
      if (vapidPublicKey === null) {
        console.warn(
          "[pushSubscriptionApi] ignored a push config without a usable public key",
        );
        return null;
      }
      return { vapidPublicKey };
    },
    async register(userId, sub) {
      unwrapVoid(await http.put(pushPath(userId), sub));
    },
    async remove(userId, endpoint) {
      unwrapVoid(await http.post(`${pushPath(userId)}/remove`, { endpoint }));
    },
  };
}
