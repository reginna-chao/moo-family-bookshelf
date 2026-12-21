import { describe, it, expect, vi, afterEach } from "vitest";
import {
  hasPushRegistrations,
  trackPushRegistration,
  waitForPushRegistrations,
} from "@/utils/pendingPushRegistration";

/**
 * pendingPushRegistration (PWA): the per-account record of every push-subscription registration (a
 * resync's or an enable's) still running in this tab, so the 借閱通知 switch's disable sends its
 * server removal only after them (a late one would otherwise re-add what the removal dropped), and
 * so does the next resync with its own registration.
 *
 * Every tracked registration counts, not just the latest: `hasPushRegistrations(userId)` stays true
 * until ALL of that account's registrations have settled, resolved or rejected (a rejection never
 * surfaces as an unhandled rejection). `waitForPushRegistrations(userId, maxMs)` resolves true at
 * once, arming no timer, when the account has none; otherwise true once none is left — a
 * registration tracked while it waits is waited for too — or false once `maxMs` passes, leaving no
 * timer behind either way. It never rejects, and another account's registrations never count.
 *
 * Every case runs on fake timers and every registration it holds is settled in `afterEach`, so the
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

/** A registration the case settles by hand; `afterEach` resolves it if the case did not. */
function heldRegistration() {
  const held = { resolve: () => {}, reject: (_e: Error) => {} };
  const promise = new Promise<void>((resolve, reject) => {
    held.resolve = () => resolve();
    held.reject = reject;
  });
  settlers.push(held.resolve);
  return { promise, ...held };
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

/** Tracks whether `work` has settled yet, and with what, without awaiting it. */
function observe(work: Promise<boolean>) {
  const state: { done: boolean; value?: boolean } = { done: false };
  void work.then((value) => {
    state.done = true;
    state.value = value;
  });
  return state;
}

describe("hasPushRegistrations", () => {
  it("is false when nothing was tracked", () => {
    expect(hasPushRegistrations(USER_A)).toBe(false);
  });

  it("is true for the tracked account only", () => {
    trackPushRegistration(USER_A, heldRegistration().promise);

    expect(hasPushRegistrations(USER_A)).toBe(true);
    expect(hasPushRegistrations(USER_B)).toBe(false);
  });

  it.each<[string, (held: ReturnType<typeof heldRegistration>) => void]>([
    ["resolves", (held) => held.resolve()],
    ["rejects", (held) => held.reject(new Error("429"))],
  ])("is false once the registration %s", async (_label, settle) => {
    const held = heldRegistration();
    trackPushRegistration(USER_A, held.promise);

    settle(held);
    await flushMicrotasks();

    expect(hasPushRegistrations(USER_A)).toBe(false);
  });

  it("stays true until every tracked registration settled, the latest settling first included", async () => {
    const first = heldRegistration();
    const second = heldRegistration();
    trackPushRegistration(USER_A, first.promise);
    trackPushRegistration(USER_A, second.promise);

    second.resolve();
    await flushMicrotasks();
    expect(hasPushRegistrations(USER_A)).toBe(true);

    first.resolve();
    await flushMicrotasks();
    expect(hasPushRegistrations(USER_A)).toBe(false);
  });
});

describe("waitForPushRegistrations", () => {
  it("resolves true at once, arming no timer, when nothing is tracked", async () => {
    vi.useFakeTimers();

    const wait = observe(waitForPushRegistrations(USER_A, MAX_MS));
    expect(vi.getTimerCount()).toBe(0);
    await flushMicrotasks();

    expect(wait).toEqual({ done: true, value: true });
  });

  it("never waits for another account's registration", async () => {
    vi.useFakeTimers();
    trackPushRegistration(USER_B, heldRegistration().promise);

    const wait = observe(waitForPushRegistrations(USER_A, MAX_MS));
    await flushMicrotasks();

    expect(wait).toEqual({ done: true, value: true });
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each<[string, (held: ReturnType<typeof heldRegistration>) => void]>([
    ["resolves", (held) => held.resolve()],
    ["rejects", (held) => held.reject(new Error("offline"))],
  ])(
    "resolves true once the tracked registration %s, leaving no timer",
    async (_label, settle) => {
      vi.useFakeTimers();
      const held = heldRegistration();
      trackPushRegistration(USER_A, held.promise);

      const work = waitForPushRegistrations(USER_A, MAX_MS);
      const wait = observe(work);
      await vi.advanceTimersByTimeAsync(MAX_MS - 1);
      await flushMicrotasks();
      expect(wait.done).toBe(false);

      settle(held);
      await flushMicrotasks();

      expect(wait).toEqual({ done: true, value: true });
      await expect(work).resolves.toBe(true);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it("waits for every tracked registration, not only the latest", async () => {
    vi.useFakeTimers();
    const first = heldRegistration();
    const second = heldRegistration();
    trackPushRegistration(USER_A, first.promise);
    trackPushRegistration(USER_A, second.promise);

    const wait = observe(waitForPushRegistrations(USER_A, MAX_MS));
    second.resolve();
    await flushMicrotasks();
    expect(wait.done).toBe(false);

    first.resolve();
    await flushMicrotasks();

    expect(wait).toEqual({ done: true, value: true });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("also waits for a registration tracked while it is already waiting", async () => {
    vi.useFakeTimers();
    const first = heldRegistration();
    trackPushRegistration(USER_A, first.promise);
    const wait = observe(waitForPushRegistrations(USER_A, MAX_MS));
    await flushMicrotasks();

    const late = heldRegistration();
    trackPushRegistration(USER_A, late.promise);
    first.resolve();
    await flushMicrotasks();
    expect(wait.done).toBe(false);

    late.resolve();
    await flushMicrotasks();

    expect(wait).toEqual({ done: true, value: true });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("resolves false once maxMs passes with a registration still running, leaving no timer", async () => {
    vi.useFakeTimers();
    trackPushRegistration(USER_A, heldRegistration().promise);

    const wait = observe(waitForPushRegistrations(USER_A, MAX_MS));
    await vi.advanceTimersByTimeAsync(MAX_MS - 1);
    await flushMicrotasks();
    expect(wait.done).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    await flushMicrotasks();

    expect(wait).toEqual({ done: true, value: false });
    expect(vi.getTimerCount()).toBe(0);
    expect(hasPushRegistrations(USER_A)).toBe(true);
  });

  it("gives up on the next timer tick when the limit has already passed", async () => {
    vi.useFakeTimers();
    trackPushRegistration(USER_A, heldRegistration().promise);

    const wait = observe(waitForPushRegistrations(USER_A, -5));
    await vi.advanceTimersByTimeAsync(0);
    await flushMicrotasks();

    expect(wait).toEqual({ done: true, value: false });
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("trackPushRegistration", () => {
  it("leaves no unhandled rejection behind when the tracked registration rejects", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    try {
      const held = heldRegistration();
      trackPushRegistration(USER_A, held.promise);
      const wait = waitForPushRegistrations(USER_A, MAX_MS);
      held.reject(new Error("server down"));

      await expect(wait).resolves.toBe(true);
      await new Promise((r) => setTimeout(r, 0));
      await new Promise((r) => setTimeout(r, 0));

      expect(unhandled).toEqual([]);
      expect(hasPushRegistrations(USER_A)).toBe(false);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });
});
