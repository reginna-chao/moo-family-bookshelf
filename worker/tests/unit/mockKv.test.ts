/**
 * Unit tests for the KV mock itself (`tests/helpers/mockKv.ts`).
 *
 * The mock is test INFRASTRUCTURE, but it is also the only place the whole
 * worker suite can catch a TTL that real Cloudflare KV would refuse: KV rejects
 * any `expirationTtl` below 60 seconds, and production computes some TTLs
 * dynamically (the `public:{shareToken}` snapshot in `src/services/publicShelf.ts`
 * and the per-userId counter in `src/middleware/rateLimit.ts`). If the mock accepted such a
 * value, a regression there would pass every unit test and only surface against
 * the real platform. These tests pin that guard — including which of its two
 * rejection reasons fires, since only the sub-60 floor mirrors the platform
 * while the integer requirement is deliberately stricter (real KV truncates) —
 * and pin the boundary of what the mock deliberately does NOT do (it never
 * simulates expiry).
 *
 * Rejection reasons (`expectRejectedPut`): asserts the put was rejected by the
 * guard named in `reason`, not by some other error. The two guards carry
 * different messages on purpose: the sub-60 floor mirrors real KV ("must be at
 * least 60"), while the integer rule is the mock being stricter than the
 * platform ("must be an integer").
 *
 * Miniflare message parity: Miniflare's own message ("Invalid expiration_ttl
 * of 30. Expiration TTL must be at least 60.") contains the same two substrings
 * the sub-60 test asserts on, so a suite asserting on them keeps passing if
 * this mock is swapped for Miniflare — for positive sub-60 TTLs only;
 * 0 / negative / NaN get a different Miniflare message (see the guard's
 * comment in helpers/mockKv.ts).
 *
 * Absolute `expiration`: the test pins the MOCK's documented behavior, NOT the
 * platform's — only `expirationTtl` is understood, so an absolute `expiration`
 * (epoch seconds) is neither validated nor recorded. Real Cloudflare KV does
 * validate it — `expiration` must be at least 60s in the future, so
 * `expiration: 1` would come back a 400. The mock deliberately models none of
 * that because no production code passes an absolute `expiration`; if that
 * changes, this gap has to close before the caller can be trusted.
 *
 * `get` types: `"stream"` must hand back a real, unread `ReadableStream`, or
 * `null` for a missing key. Production uses it as an existence check that cancels
 * the stream, so a string here would throw on `.cancel()` in every caller.
 *
 * `list` paging (#431): revoke-all lists `tokenidx:{userId}:` and deletes every
 * hash it names, so a mock `list` that ignored `prefix` would hand production
 * another account's (or another family's) keys and let a test go green while
 * deleting the wrong things. The `list` cases pin prefix filtering, the
 * lexicographic order real KV returns, `limit` paging with the offset cursor,
 * and that `cursor` is present ONLY while another page exists — the shape the
 * production paging guards (`listAuthTokenIndexHashes`, `listSavedKeys`)
 * check. The no-argument case is the positive control that every key is
 * still returned, so a filter cannot pass by returning nothing.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { createMockKV, getPutTtl } from "../helpers/mockKv";

const KEY = "verifyfail:alice:join";
const OTHER_KEY = "otp:alice";

let kv: KVNamespace;

beforeEach(() => {
  // A fresh mock per test: state lives entirely on the instance (the TTL
  // registry is a WeakMap keyed by it), so nothing leaks between tests.
  kv = createMockKV();
});

afterEach(() => {
  vi.useRealTimers();
});

/** Resolves with the rejection reason, or fails if the promise resolved. */
async function captureRejection(put: Promise<unknown>): Promise<Error> {
  const error: unknown = await put.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(Error);
  return error as Error;
}

// Asserts the put was rejected by the guard named in `reason`, not by another error.
// See the header → "Rejection reasons (`expectRejectedPut`)".
async function expectRejectedPut(
  put: Promise<unknown>,
  reason: string,
): Promise<void> {
  const error = await captureRejection(put);
  expect(error.message).toContain(reason);
}

describe("createMockKV put", () => {
  it.each([
    ["one second below the 60s minimum", 59, "must be at least 60"],
    ["zero", 0, "must be at least 60"],
    ["a negative TTL", -1, "must be at least 60"],
    ["a non-integer TTL below the minimum", 59.5, "must be an integer"],
    ["a non-integer TTL above the minimum", 120.5, "must be an integer"],
    ["NaN", Number.NaN, "must be an integer"],
  ])("rejects an expirationTtl of %s", async (_desc, ttl, reason) => {
    await expectRejectedPut(
      kv.put(KEY, "value", { expirationTtl: ttl }),
      reason,
    );
  });

  it("reports a sub-minimum TTL the way real KV reports it", async () => {
    const error = await captureRejection(
      kv.put(KEY, "value", { expirationTtl: 30 }),
    );

    // Miniflare's own message carries these two substrings too (positive sub-60 TTLs only).
    // See the header → "Miniflare message parity".
    expect(error.message).toContain("Invalid expiration_ttl");
    expect(error.message).toContain("must be at least 60");
    expect(error.message).toContain(KEY);
    expect(error.message).toContain("30");
  });

  it("reports a non-integer TTL as the mock's own stricter rule", async () => {
    const error = await captureRejection(
      kv.put(KEY, "value", { expirationTtl: 120.5 }),
    );

    // NOT a platform message: real KV would parseInt() 120.5 to 120 and accept
    // it, so this rejection must not claim the floor was the problem.
    expect(error.message).toContain("must be an integer");
    expect(error.message).not.toContain("Invalid expiration_ttl");
    expect(error.message).toContain(KEY);
    expect(error.message).toContain("120.5");
  });

  // Both guards run before any mutation, so each rejection reason is checked
  // against the same state-untouched expectations.
  it.each([
    ["a sub-minimum TTL", 30, "must be at least 60"],
    ["a non-integer TTL", 59.5, "must be an integer"],
  ])(
    "leaves the mock untouched when a put is rejected for %s",
    async (_desc, ttl, reason) => {
      await expectRejectedPut(
        kv.put(KEY, "value", { expirationTtl: ttl }),
        reason,
      );

      expect(await kv.get(KEY)).toBeNull();
      expect(getPutTtl(kv, KEY)).toBeUndefined();
      expect((await kv.list()).keys).toHaveLength(0);
    },
  );

  it.each([
    ["a sub-minimum TTL", 59, "must be at least 60"],
    ["a non-integer TTL", 120.5, "must be an integer"],
  ])(
    "keeps the previous value and recorded TTL when a put rejected for %s overwrites an existing key",
    async (_desc, ttl, reason) => {
      await kv.put(KEY, "original", { expirationTtl: 900 });

      await expectRejectedPut(
        kv.put(KEY, "overwritten", { expirationTtl: ttl }),
        reason,
      );

      expect(await kv.get(KEY)).toBe("original");
      expect(getPutTtl(kv, KEY)).toBe(900);
    },
  );

  it("does not affect other keys when a put is rejected", async () => {
    await kv.put(OTHER_KEY, "kept", { expirationTtl: 300 });

    await expectRejectedPut(
      kv.put(KEY, "value", { expirationTtl: 1 }),
      "must be at least 60",
    );

    expect(await kv.get(OTHER_KEY)).toBe("kept");
    expect(getPutTtl(kv, OTHER_KEY)).toBe(300);
  });

  it.each([
    ["exactly the 60s minimum", 60],
    ["just above the minimum", 120],
    ["a seven-day TTL", 7 * 86_400],
  ])("stores the value and records an expirationTtl of %s", async (_d, ttl) => {
    await kv.put(KEY, "value", { expirationTtl: ttl });

    expect(await kv.get(KEY)).toBe("value");
    expect(getPutTtl(kv, KEY)).toBe(ttl);
  });

  it("stores the value with no recorded TTL when no options are passed", async () => {
    await kv.put(KEY, "value");

    expect(await kv.get(KEY)).toBe("value");
    expect(getPutTtl(kv, KEY)).toBeUndefined();
  });

  it("stores the value with no recorded TTL when expirationTtl is undefined", async () => {
    await kv.put(KEY, "value", { expirationTtl: undefined });

    expect(await kv.get(KEY)).toBe("value");
    expect(getPutTtl(kv, KEY)).toBeUndefined();
  });

  it("ignores an absolute expiration instead of validating it", async () => {
    // Pins the MOCK's behavior, NOT the platform's (real KV would 400 `expiration: 1`).
    // See the header → "Absolute `expiration`".
    await kv.put(KEY, "value", { expiration: 1 });

    expect(await kv.get(KEY)).toBe("value");
    expect(getPutTtl(kv, KEY)).toBeUndefined();
  });
});

describe("createMockKV TTL recording", () => {
  it("clears both the value and the recorded TTL on delete", async () => {
    await kv.put(KEY, "value", { expirationTtl: 900 });

    await kv.delete(KEY);

    expect(await kv.get(KEY)).toBeNull();
    expect(getPutTtl(kv, KEY)).toBeUndefined();
  });

  it("records the TTL of the most recent put", async () => {
    await kv.put(KEY, "first", { expirationTtl: 900 });
    await kv.put(KEY, "second", { expirationTtl: 60 });

    expect(await kv.get(KEY)).toBe("second");
    expect(getPutTtl(kv, KEY)).toBe(60);
  });

  it("keeps an accepted key readable past its TTL — expiry is never simulated", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await kv.put(KEY, "value", { expirationTtl: 60 });

    vi.setSystemTime(Date.now() + 365 * 86_400_000);

    expect(await kv.get(KEY)).toBe("value");
    expect(getPutTtl(kv, KEY)).toBe(60);
  });
});

describe("getPutTtl", () => {
  it("returns undefined for a key that was never written", () => {
    expect(getPutTtl(kv, "never:written")).toBeUndefined();
  });

  it("does not report TTLs recorded on a different mock instance", async () => {
    const otherKv = createMockKV();

    await otherKv.put(KEY, "value", { expirationTtl: 900 });

    expect(getPutTtl(kv, KEY)).toBeUndefined();
    expect(getPutTtl(otherKv, KEY)).toBe(900);
  });
});

describe("createMockKV get", () => {
  const VALUE = JSON.stringify({ title: "我的公開書櫃" });

  it.each([
    ["no type", undefined, VALUE],
    ["text", "text", VALUE],
    ["json", "json", { title: "我的公開書櫃" }],
    ["{ type: json }", { type: "json" }, { title: "我的公開書櫃" }],
  ])("returns the stored value for %s", async (_label, type, expected) => {
    await kv.put(KEY, VALUE);

    expect(await kv.get(KEY, type as "text")).toEqual(expected);
  });

  it.each([["stream" as const], [{ type: "stream" as const }]])(
    "returns an unread, cancellable stream of the value for %j",
    async (type) => {
      await kv.put(KEY, VALUE);

      const stream = await kv.get(KEY, type as "stream");
      expect(stream).toBeInstanceOf(ReadableStream);
      expect(await new Response(stream).text()).toBe(VALUE);

      // A second read is a fresh stream, and cancelling it leaves the value alone.
      const again = await kv.get(KEY, type as "stream");
      await again?.cancel();
      expect(await kv.get(KEY)).toBe(VALUE);
    },
  );

  it.each(["text", "json", "stream"])(
    "returns null for a missing key read as %s",
    async (type) => {
      expect(await kv.get(OTHER_KEY, type as "text")).toBeNull();
    },
  );
});

describe("createMockKV list", () => {
  // Inserted out of order on purpose, so lexicographic sorting is observable.
  const SEEDED = [
    "user:b",
    "tokenidx:u1:bb",
    "auth:u1",
    "tokenidx:u1:aa",
    "tokenidx:u10:cc",
  ];

  beforeEach(async () => {
    for (const key of SEEDED) await kv.put(key, "1");
  });

  it("returns every key in lexicographic order when called without options", async () => {
    const page = await kv.list();

    expect(page.keys.map((k) => k.name)).toEqual([...SEEDED].sort());
    expect(page.list_complete).toBe(true);
    expect("cursor" in page).toBe(false);
  });

  it.each([
    { prefix: "tokenidx:u1:", expected: ["tokenidx:u1:aa", "tokenidx:u1:bb"] },
    {
      // Code-unit order: "0" (0x30) sorts before ":" (0x3a), so u10 precedes u1.
      prefix: "tokenidx:",
      expected: ["tokenidx:u10:cc", "tokenidx:u1:aa", "tokenidx:u1:bb"],
    },
    { prefix: "user:", expected: ["user:b"] },
    { prefix: "missing:", expected: [] },
  ])("filters by prefix $prefix", async ({ prefix, expected }) => {
    const page = await kv.list({ prefix });

    expect(page.keys.map((k) => k.name)).toEqual(expected);
    expect(page.list_complete).toBe(true);
  });

  it("pages with limit and an offset cursor, which appears only while another page exists", async () => {
    const first = await kv.list({ prefix: "tokenidx:", limit: 2 });
    expect(first.keys.map((k) => k.name)).toEqual([
      "tokenidx:u10:cc",
      "tokenidx:u1:aa",
    ]);
    expect(first.list_complete).toBe(false);
    if (first.list_complete) throw new Error("expected another page");
    expect(first.cursor).toBe("2");

    const second = await kv.list({
      prefix: "tokenidx:",
      limit: 2,
      cursor: first.cursor,
    });
    expect(second.keys.map((k) => k.name)).toEqual(["tokenidx:u1:bb"]);
    expect(second.list_complete).toBe(true);
    expect("cursor" in second).toBe(false);
  });

  it("omits the cursor when a page ends exactly at the last key", async () => {
    const page = await kv.list({ prefix: "tokenidx:u1:", limit: 2 });

    expect(page.keys).toHaveLength(2);
    expect(page.list_complete).toBe(true);
    expect("cursor" in page).toBe(false);
  });

  it("defaults limit to 1000 keys per page", async () => {
    for (let i = 0; i < 1001; i += 1)
      await kv.put(`bulk:${String(i).padStart(4, "0")}`, "1");

    const first = await kv.list({ prefix: "bulk:" });
    expect(first.keys).toHaveLength(1000);
    expect(first.list_complete).toBe(false);
    if (first.list_complete) throw new Error("expected another page");

    const second = await kv.list({ prefix: "bulk:", cursor: first.cursor });
    expect(second.keys.map((k) => k.name)).toEqual(["bulk:1000"]);
    expect(second.list_complete).toBe(true);
  });

  it("does not list a deleted key", async () => {
    await kv.delete("tokenidx:u1:aa");

    const page = await kv.list({ prefix: "tokenidx:u1:" });

    expect(page.keys.map((k) => k.name)).toEqual(["tokenidx:u1:bb"]);
  });
});
