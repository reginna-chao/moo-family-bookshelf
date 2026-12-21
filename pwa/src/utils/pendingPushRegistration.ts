/** Push-subscription registrations (a resync's or an enable's) still running in this tab, per
 *  userId: a disable's removal and the next resync go out only after they settle. */

const pending = new Map<string, Set<Promise<void>>>();

/** Track `registration` as one of `userId`'s running ones (all are kept, not just the latest: an
 *  enable does not wait for a resync's still in flight, so two can overlap). Its entry goes once it
 *  settles, before anything waiting on it resumes. */
export function trackPushRegistration(
  userId: string,
  registration: Promise<unknown>,
): void {
  const forget = (): void => {
    const running = pending.get(userId);
    running?.delete(settled);
    if (running?.size === 0) pending.delete(userId);
  };
  const settled = registration.then(forget, forget);
  const running = pending.get(userId) ?? new Set<Promise<void>>();
  running.add(settled);
  pending.set(userId, running);
}

/** True while `userId` has a running registration. */
export function hasPushRegistrations(userId: string): boolean {
  return pending.has(userId);
}

/**
 * Wait until `userId` has no running registration — one tracked while waiting is waited for too —
 * but never longer than `maxMs`. True once none is left, false at the time limit. Never rejects.
 */
export async function waitForPushRegistrations(
  userId: string,
  maxMs: number,
): Promise<boolean> {
  if (!pending.has(userId)) return true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), Math.max(0, maxMs));
  });
  try {
    return await Promise.race([allSettled(userId), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** True once `userId` has no set left; every tracked promise leaves its set before it settles, so
 *  each round only waits again for ones tracked meanwhile. */
async function allSettled(userId: string): Promise<boolean> {
  let running = pending.get(userId);
  while (running) {
    await Promise.all(running);
    running = pending.get(userId);
  }
  return true;
}
