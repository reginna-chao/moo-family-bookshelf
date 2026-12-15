import { ApiClient } from "@/api/client";
import { namespacedKey, safeApiHost, USER_ID_KEY } from "./authStorage";

/**
 * True while this device's stored session is `userId`'s on the server `apiClient` talks to: the
 * stored userId matches AND the stored API host (absent ⇒ the default server) resolves, through
 * `new ApiClient`, to `apiClient.getEndpoint()`. The same email on another server has the same
 * userId, so a tab still bound to the old server must not touch the new login's push state. The
 * family is not compared (push records are per account per server). A stored host the client
 * refuses, or a storage read that throws, is false.
 */
export function sessionMatches(userId: string, apiClient: ApiClient): boolean {
  try {
    if (localStorage.getItem(USER_ID_KEY) !== userId) return false;
    const raw = localStorage.getItem(namespacedKey(userId, "apiHost"));
    const apiHost = raw ? safeApiHost(raw) : null;
    if (raw && apiHost === null) return false;
    const stored = new ApiClient(apiHost ?? undefined).getEndpoint();
    return stored === apiClient.getEndpoint();
  } catch {
    return false;
  }
}
