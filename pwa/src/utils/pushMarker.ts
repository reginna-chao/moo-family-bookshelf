/** The local mark that THIS user turned borrow notifications on on THIS device for ONE server — the
 *  only proof of that choice: only `enableDevicePush` creates it; `usePushResync` only refreshes it. */

import { namespacedKey } from "../hooks/authStorage";

export interface PushMarker {
  /** The endpoint last registered with the server. */
  endpoint: string;
  /** When it was registered (epoch ms); a resync re-registers once it is a week old. */
  at: number;
  /** The API server it was registered with (`apiClient.getEndpoint()`). */
  server: string;
}

/** Suffix shared with `removeUserKeys` in `hooks/authStorage.ts`, which clears it on logout. */
function markerKey(userId: string): string {
  return namespacedKey(userId, "pushEndpoint");
}

/** The stored marker when it was written for `server`; anything unreadable, a marker without a
 *  server (older format) or another server's marker counts as none. The server is part of the
 *  marker because the same email on another server has the same userId (and storage key). */
export function readPushMarker(
  userId: string,
  server: string,
): PushMarker | null {
  try {
    const raw = localStorage.getItem(markerKey(userId));
    if (raw === null) return null;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return null;
    const fields = parsed as Record<string, unknown>;
    const { endpoint, at } = fields;
    if (typeof endpoint !== "string" || endpoint === "") return null;
    if (typeof at !== "number" || !Number.isFinite(at)) return null;
    if (typeof fields.server !== "string" || fields.server !== server) {
      return null;
    }
    return { endpoint, at, server };
  } catch {
    return null;
  }
}

/** Throws when storage refuses the write, so `enable` fails instead of leaving an unmarked
 *  subscription. Returns the marker written, so a caller can later tell whether it is still there. */
export function writePushMarker(
  userId: string,
  server: string,
  endpoint: string,
  at: number = Date.now(),
): PushMarker {
  const marker: PushMarker = { endpoint, at, server };
  localStorage.setItem(markerKey(userId), JSON.stringify(marker));
  return marker;
}

/** True while the stored marker is exactly `marker` (same server, endpoint and time). */
export function isStoredPushMarker(
  userId: string,
  marker: PushMarker,
): boolean {
  const stored = readPushMarker(userId, marker.server);
  return stored?.endpoint === marker.endpoint && stored.at === marker.at;
}

/** Drops whatever marker `userId` has, whichever server it names; a caller that must spare another
 *  server's (or a newer) marker checks it with `readPushMarker` / `isStoredPushMarker` first. */
export function clearPushMarker(userId: string): void {
  localStorage.removeItem(markerKey(userId));
}
