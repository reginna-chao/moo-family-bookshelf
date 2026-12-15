import { describe, it, expect, vi, afterEach } from "vitest";
import {
  hasPushRemoval,
  trackPushRemoval,
  waitForPushRemoval,
} from "@/utils/pendingPushRemoval";

/**
 * pendingPushRemoval (PWA): the per-account record of a push-subscription removal still running on
 * the server after the 借閱通知 switch went off, so an enable right after can wait for it.
 *
 * `waitForPushRemoval(userId, maxMs)` returns at once when `userId` has nothing tracked (another
 * account's removal is never waited for); otherwise it waits until the latest tracked removal
 * settles — resolved or rejected, it never rejects itself — or `maxMs` passes, whichever comes
 * first, and leaves no timer behind either way. A later `trackPushRemoval` for the same account
 * replaces the entry: the older removal settling must not drop the newer one.
 *
 * `hasPushRemoval(userId)` (a resync skips its registration while it is true) reads true from the
 * track until that account's latest removal settles, resolved or rejected, and never for another
 * account.
 *
 * Every case runs on fake timers, and every removal a case holds is settled in `afterEach`, so the
 * module-level record is empty again before the next case (the module has no reset export).
 */

const USER_A = "a".repeat(64);
const USER_B = "b".repeat(64);
const MAX_MS = 10_000;

const settlers: (() => void)[] = [];

afterEach(async () => {
  for (const settle of settlers.splice(0)) settle();
  await flushMicrotasks();
  vi.useRealTimers();
});

/** A removal the case settles by hand; `afterEach` resolves it if the case did not. */
function heldRemoval() {
  const held = { resolve: () => {}, reject: (_e: Error) => {} };
  const promise = new Promise<boolean>((resolve, reject) => {
    held.resolve = () => resolve(true);
    held.reject = reject;
  });
  settlers.push(held.resolve);
  return { promise, ...held };
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

/** Tracks whether `work` has settled yet, without awaiting it. */
function observe(work: Promise<void>) {
  const state = { done: false };
  void work.then(() => {
    state.done = true;
  });
  return state;
}

describe("waitForPushRemoval", () => {
  it("returns at once, arming no timer, when nothing is tracked", async () => {
    vi.useFakeTimers();

    const wait = observe(waitForPushRemoval(USER_A, MAX_MS));
    expect(vi.getTimerCount()).toBe(0);
    await flushMicrotasks();

    expect(wait.done).toBe(true);
  });

  it("never waits for another account's removal", async () => {
    vi.useFakeTimers();
    trackPushRemoval(USER_B, heldRemoval().promise);

    const wait = observe(waitForPushRemoval(USER_A, MAX_MS));
    await flushMicrotasks();

    expect(wait.done).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each<[string, (held: ReturnType<typeof heldRemoval>) => void]>([
    ["resolves", (held) => held.resolve()],
    ["rejects", (held) => held.reject(new Error("server down"))],
  ])(
    "waits until the tracked removal %s, then leaves no timer behind",
    async (_label, settle) => {
      vi.useFakeTimers();
      const held = heldRemoval();
      trackPushRemoval(USER_A, held.promise);

      const work = waitForPushRemoval(USER_A, MAX_MS);
      const wait = observe(work);
      await vi.advanceTimersByTimeAsync(MAX_MS - 1);
      await flushMicrotasks();
      expect(wait.done).toBe(false);

      settle(held);
      await flushMicrotasks();

      expect(wait.done).toBe(true);
      await expect(work).resolves.toBeUndefined();
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it("gives up once maxMs passes while the removal is still running", async () => {
    vi.useFakeTimers();
    trackPushRemoval(USER_A, heldRemoval().promise);

    const wait = observe(waitForPushRemoval(USER_A, MAX_MS));
    await vi.advanceTimersByTimeAsync(MAX_MS - 1);
    await flushMicrotasks();
    expect(wait.done).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    await flushMicrotasks();

    expect(wait.done).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("returns at once once the tracked removal has settled", async () => {
    vi.useFakeTimers();
    const held = heldRemoval();
    trackPushRemoval(USER_A, held.promise);
    held.resolve();
    await flushMicrotasks();

    const wait = observe(waitForPushRemoval(USER_A, MAX_MS));
    await flushMicrotasks();

    expect(wait.done).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("hasPushRemoval", () => {
  it("is false when nothing was tracked", () => {
    expect(hasPushRemoval(USER_A)).toBe(false);
  });

  it("is true right after the track, for the tracked account only", () => {
    trackPushRemoval(USER_A, heldRemoval().promise);

    expect(hasPushRemoval(USER_A)).toBe(true);
    expect(hasPushRemoval(USER_B)).toBe(false);
  });

  it.each<[string, (held: ReturnType<typeof heldRemoval>) => void]>([
    ["resolves", (held) => held.resolve()],
    ["rejects", (held) => held.reject(new Error("server down"))],
  ])("is false once the tracked removal %s", async (_label, settle) => {
    const held = heldRemoval();
    trackPushRemoval(USER_A, held.promise);
    await flushMicrotasks();
    expect(hasPushRemoval(USER_A)).toBe(true);

    settle(held);
    await flushMicrotasks();

    expect(hasPushRemoval(USER_A)).toBe(false);
  });

  it("stays true while a newer removal runs after the older one settled", async () => {
    const first = heldRemoval();
    const second = heldRemoval();
    trackPushRemoval(USER_A, first.promise);
    trackPushRemoval(USER_A, second.promise);

    first.resolve();
    await flushMicrotasks();
    expect(hasPushRemoval(USER_A)).toBe(true);

    second.resolve();
    await flushMicrotasks();
    expect(hasPushRemoval(USER_A)).toBe(false);
  });
});

describe("trackPushRemoval", () => {
  it("replaces the account's entry: the older removal settling keeps the newer one waited for", async () => {
    vi.useFakeTimers();
    const first = heldRemoval();
    const second = heldRemoval();
    trackPushRemoval(USER_A, first.promise);
    trackPushRemoval(USER_A, second.promise);

    first.resolve();
    await flushMicrotasks();
    const wait = observe(waitForPushRemoval(USER_A, MAX_MS));
    await flushMicrotasks();
    expect(wait.done).toBe(false);

    second.resolve();
    await flushMicrotasks();

    expect(wait.done).toBe(true);
  });

  it("leaves no unhandled rejection behind when the tracked removal rejects", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    try {
      const held = heldRemoval();
      trackPushRemoval(USER_A, held.promise);
      held.reject(new Error("server down"));
      await new Promise((r) => setTimeout(r, 0));
      await new Promise((r) => setTimeout(r, 0));

      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });
});
