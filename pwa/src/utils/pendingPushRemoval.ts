/** The latest server removal of a push subscription still running after the switch went off, per
 *  userId: an enable right after waits for it, or the removal could overwrite its registration. */

const pending = new Map<string, Promise<void>>();

/** Track `removal` as `userId`'s latest one; its entry goes once it settles, unless replaced. */
export function trackPushRemoval(
  userId: string,
  removal: Promise<unknown>,
): void {
  const forget = (): void => {
    if (pending.get(userId) === settled) pending.delete(userId);
  };
  const settled = removal.then(forget, forget);
  pending.set(userId, settled);
}

/** True while a removal for `userId` is pending. */
export function hasPushRemoval(userId: string): boolean {
  return pending.has(userId);
}

/** Wait for `userId`'s pending removal, if any, but never longer than `maxMs`. Never rejects. */
export async function waitForPushRemoval(
  userId: string,
  maxMs: number,
): Promise<void> {
  const removal = pending.get(userId);
  if (!removal) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, maxMs);
  });
  try {
    await Promise.race([removal, timeout]);
  } finally {
    clearTimeout(timer);
  }
}
