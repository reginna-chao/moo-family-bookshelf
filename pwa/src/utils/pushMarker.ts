/** The local mark that THIS user turned borrow notifications on on THIS device — the only proof of
 *  that choice: only `enableDevicePush` creates it; `usePushResync` only refreshes an existing one. */

import { namespacedKey } from "../hooks/authStorage";

export interface PushMarker {
  /** The endpoint last registered with the server. */
  endpoint: string;
  /** When it was registered (epoch ms); a resync re-registers once it is a week old. */
  at: number;
}

/** Suffix shared with `removeUserKeys` in `hooks/authStorage.ts`, which clears it on logout. */
function markerKey(userId: string): string {
  return namespacedKey(userId, "pushEndpoint");
}

/** The stored marker; anything unreadable counts as none. */
export function readPushMarker(userId: string): PushMarker | null {
  try {
    const raw = localStorage.getItem(markerKey(userId));
    if (raw === null) return null;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return null;
    const { endpoint, at } = parsed as Record<string, unknown>;
    if (typeof endpoint !== "string" || endpoint === "") return null;
    if (typeof at !== "number" || !Number.isFinite(at)) return null;
    return { endpoint, at };
  } catch {
    return null;
  }
}

/** Throws when storage refuses the write, so `enable` fails instead of leaving an unmarked subscription. */
export function writePushMarker(
  userId: string,
  endpoint: string,
  at: number = Date.now(),
): void {
  const marker: PushMarker = { endpoint, at };
  localStorage.setItem(markerKey(userId), JSON.stringify(marker));
}

export function clearPushMarker(userId: string): void {
  localStorage.removeItem(markerKey(userId));
}
