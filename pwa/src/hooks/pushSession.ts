import { ApiClient } from "@/api/client";
import { namespacedKey, safeApiHost, USER_ID_KEY } from "./authStorage";

/** The session this device has stored: its userId and the server its stored API host resolves to. */
export interface StoredPushSession {
  userId: string;
  server: string;
}

/**
 * The stored session (`StoredPushSession`): the stored userId, and the stored API host (absent ⇒
 * the default server) resolved through `new ApiClient` to an endpoint. Null when no userId is
 * stored, the client refuses the stored host, or a storage read throws.
 */
export function storedPushSession(): StoredPushSession | null {
  try {
    const userId = localStorage.getItem(USER_ID_KEY);
    if (!userId) return null;
    const raw = localStorage.getItem(namespacedKey(userId, "apiHost"));
    const apiHost = raw ? safeApiHost(raw) : null;
    if (raw && apiHost === null) return null;
    return {
      userId,
      server: new ApiClient(apiHost ?? undefined).getEndpoint(),
    };
  } catch {
    return null;
  }
}

/**
 * True while this device's stored session is `userId`'s on the server `apiClient` talks to: the
 * stored userId matches AND the stored API host (absent ⇒ the default server) resolves, through
 * `new ApiClient`, to `apiClient.getEndpoint()`. The same email on another server has the same
 * userId, so a tab still bound to the old server must not touch the new login's push state. The
 * family is not compared (push records are per account per server). A stored host the client
 * refuses, or a storage read that throws, is false.
 */
export function sessionMatches(userId: string, apiClient: ApiClient): boolean {
  const stored = storedPushSession();
  if (stored?.userId !== userId) return false;
  try {
    return stored.server === apiClient.getEndpoint();
  } catch {
    return false;
  }
}
