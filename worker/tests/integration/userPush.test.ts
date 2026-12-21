import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { Hono } from "hono";
import app from "../../src/index";
import { userPushRoutes } from "../../src/routes/userPush";
import type { Env } from "../../src/utils/env";
import { hashAuthToken } from "../../src/utils/crypto";
import {
  BoolFlag,
  kvKeys,
  MAX_PUSH_SUBSCRIPTIONS,
  PUSH_SUBSCRIPTION_MAX_AGE_SEC,
  type PushSubscriptionEntry,
} from "../../src/kv/schema";
import { createMockKV, getPutTtl } from "../helpers/mockKv";
import { watchKvOps } from "../helpers/kvOps";
import { authTokenKey, seedAuthToken } from "../helpers/auth";
import { rateLimitBindings } from "../helpers/rateLimitBindings";
import { USER1, USER2 } from "../helpers/ids";
import { fcmEndpoint, pushEntry, RFC8291, vapidEnv } from "../helpers/push";

/**
 * `GET` / `PUT /api/user/:id/push` and `POST /api/user/:id/push/remove`
 * (`routes/userPush.ts`) — the caller's browser push subscriptions for borrow
 * notifications, stored in `push:{userId}`.
 *
 * GET order: 401 → 403 (another user's id) → 404 `PUSH_NOT_CONFIGURED` (no
 * usable VAPID keys) → `200 { data: { vapidPublicKey } }`. No KV read beyond the
 * auth middleware's token read; no endpoint is ever returned.
 *
 * PUT order: 401 → 403 → 404 `PUSH_NOT_CONFIGURED` — zero I/O, BEFORE the
 * charge, so an unconfigured server spends nobody's quota → the hourly
 * `push-subscription` ceiling (10, charged to the caller before parsing,
 * SHARED with remove) → 400 `INVALID_JSON` → 400 `INVALID_PAYLOAD` → 400
 * `INVALID_FIELDS` / `INVALID_PUSH_ENDPOINT` (the split is pinned per input in
 * `tests/unit/pushSubscription.test.ts`; here one row of each proves the route
 * maps both codes and their messages) → read → upsert → one put →
 * `200 { data: { registered: 1 } }`. The stored entry's `tokenHash` is the hash
 * of the bearer that sent the PUT (#514), never anything from the body, and no
 * response returns it.
 *
 * REMOVE order: 401 → 403 → the same charge → `INVALID_JSON` /
 * `INVALID_PAYLOAD` / `INVALID_FIELDS` → read → a write ONLY when the endpoint
 * was listed → `200 { data: { removed: 1 } }` either way (idempotent). It needs
 * no VAPID keys (a user can still clear their data after the keys are removed)
 * and checks no host allowlist (removal sends nothing anywhere).
 *
 * Request helpers: `request` sends DEV_MODE (no rate limit, so a write trail is
 * the handler's own) and, unless `vapid: false`, the VAPID keys. `prodRequest`
 * sends no DEV_MODE, the Rate Limiting binding stubs and a unique
 * `cf-connecting-ip` per call, so only the hourly per-user KV counter can
 * answer 429.
 *
 * THE HANDLERS' OWN 401: through the real app the global `authMiddleware`
 * answers a token-less request first; the "handler guard" cases mount
 * `userPushRoutes` alone to pin each handler's own check.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

const PATH = `/api/user/${USER1}/push`;
const REMOVE_PATH = `/api/user/${USER1}/push/remove`;
const PUSH_KEY = kvKeys.pushSubscriptions(USER1);
const KEYS = { p256dh: RFC8291.uaPublic, auth: RFC8291.authSecret };
const LIMIT = 10;
const DAY_MS = 24 * 60 * 60 * 1000;
const NOT_CONFIGURED = {
  error: {
    code: "PUSH_NOT_CONFIGURED",
    message: "Push notifications are not configured on this server",
  },
};

let kv: KVNamespace;
let ipCounter = 0;

interface SendOpts {
  raw?: string;
  body?: unknown;
  token?: string;
  vapid?: boolean;
}

function buildInit(method: string, opts: SendOpts): RequestInit {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (opts.token) headers["Authorization"] = `Bearer ${opts.token}`;
  ipCounter += 1;
  headers["cf-connecting-ip"] =
    `10.47.${Math.floor(ipCounter / 250)}.${ipCounter % 250}`;
  const init: RequestInit = { method, headers };
  if (opts.raw !== undefined) init.body = opts.raw;
  else if (opts.body !== undefined) init.body = JSON.stringify(opts.body);
  return init;
}

function vapidOf(opts: SendOpts) {
  return opts.vapid === false ? {} : vapidEnv();
}

/** DEV_MODE request. See the header → "Request helpers". */
function request(method: string, path: string, opts: SendOpts = {}) {
  return app.request(path, buildInit(method, opts), {
    KV: kv,
    DEV_MODE: "1",
    ...vapidOf(opts),
  });
}

/** Production-shaped request. See the header → "Request helpers". */
function prodRequest(method: string, path: string, opts: SendOpts = {}) {
  return app.request(path, buildInit(method, opts), {
    KV: kv,
    ...rateLimitBindings(),
    ...vapidOf(opts),
  });
}

function register(token: string, endpoint: string, opts: SendOpts = {}) {
  return request("PUT", PATH, {
    body: { endpoint, keys: KEYS },
    token,
    ...opts,
  });
}

function remove(token: string, endpoint: unknown, opts: SendOpts = {}) {
  return request("POST", REMOVE_PATH, { body: { endpoint }, token, ...opts });
}

async function stored(): Promise<PushSubscriptionEntry[] | null> {
  const raw = await kv.get(PUSH_KEY);
  return raw === null
    ? null
    : (JSON.parse(raw) as { subscriptions: PushSubscriptionEntry[] })
        .subscriptions;
}

async function seedStored(entries: PushSubscriptionEntry[]): Promise<void> {
  await kv.put(PUSH_KEY, JSON.stringify({ subscriptions: entries }));
}

async function errorOf(res: Response): Promise<Json> {
  return ((await res.json()) as Json).error;
}

function perUserCounterKeys(keys: string[]): string[] {
  return keys.filter((k) => k.startsWith("ratelimit:user:"));
}

beforeEach(() => {
  kv = createMockKV();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

// ===== GET =====

describe("GET /api/user/:id/push", () => {
  it("returns the VAPID public key and nothing else", async () => {
    const token = await seedAuthToken(kv, USER1);
    await seedStored([pushEntry(fcmEndpoint(1))]);

    const res = await request("GET", PATH, { token });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual({ data: { vapidPublicKey: RFC8291.asPublic } });
    expect(JSON.stringify(json)).not.toContain(fcmEndpoint(1));
  });

  it("returns the canonical unpadded key when the configured public key is padded", async () => {
    const token = await seedAuthToken(kv, USER1);

    const res = await app.request(PATH, buildInit("GET", { token }), {
      KV: kv,
      DEV_MODE: "1",
      ...vapidEnv(),
      VAPID_PUBLIC_KEY: `${RFC8291.asPublic}=`,
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      data: { vapidPublicKey: RFC8291.asPublic },
    });
  });

  it("reads only the token under production bindings and charges no per-user counter", async () => {
    const token = await seedAuthToken(kv, USER1);
    const ops = watchKvOps(kv);

    const res = await prodRequest("GET", PATH, { token });

    expect(res.status).toBe(200);
    expect(ops.getKeys()).toEqual([await authTokenKey(token)]);
    expect(ops.writeTrail()).toEqual([]);
  });

  it("answers 404 PUSH_NOT_CONFIGURED without usable VAPID keys", async () => {
    const token = await seedAuthToken(kv, USER1);

    const res = await request("GET", PATH, { token, vapid: false });

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual(NOT_CONFIGURED);
  });

  it("answers 401 UNAUTHORIZED without a token", async () => {
    const res = await request("GET", PATH);

    expect(res.status).toBe(401);
    expect((await errorOf(res)).code).toBe("UNAUTHORIZED");
  });

  it("answers 403 FORBIDDEN for another user's id, before the configuration check", async () => {
    const token = await seedAuthToken(kv, USER2);

    for (const vapid of [true, false]) {
      const res = await request("GET", PATH, { token, vapid });
      expect(res.status).toBe(403);
      expect(await errorOf(res)).toEqual({
        code: "FORBIDDEN",
        message: "Cannot access another user's data",
      });
    }
  });
});

// ===== The handlers' own 401 =====

describe("push routes — handler guard", () => {
  // See the header → "THE HANDLERS' OWN 401".
  const bare = new Hono<{ Bindings: Env }>().route("/api/user", userPushRoutes);

  it.each([
    { method: "GET", path: PATH },
    { method: "PUT", path: PATH },
    { method: "POST", path: REMOVE_PATH },
  ])(
    "$method $path answers 401 with no authenticated caller and touches no KV key",
    async ({ method, path }) => {
      const ops = watchKvOps(kv);
      const init: RequestInit = { method };
      if (method !== "GET") {
        init.headers = { "Content-Type": "application/json" };
        init.body = JSON.stringify({ endpoint: fcmEndpoint(1), keys: KEYS });
      }

      const res = await bare.request(path, init, { KV: kv, ...vapidEnv() });

      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({
        error: { code: "UNAUTHORIZED", message: "Authentication required" },
      });
      expect(ops.getKeys()).toEqual([]);
      expect(ops.writeTrail()).toEqual([]);
    },
  );
});

// ===== PUT =====

describe("PUT /api/user/:id/push — registering", () => {
  it("stores the subscription with both timestamps and a 30-day TTL, in one put", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const now = Date.parse("2026-12-10T08:00:00.000Z");
    vi.setSystemTime(now);
    const token = await seedAuthToken(kv, USER1);
    const ops = watchKvOps(kv);

    const res = await register(token, fcmEndpoint(1));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { registered: BoolFlag.TRUE } });
    expect(ops.writeTrail()).toEqual([`put ${PUSH_KEY}`]);
    expect(ops.getKeys().filter((k) => k === PUSH_KEY)).toHaveLength(1);
    expect(await stored()).toEqual([
      pushEntry(fcmEndpoint(1), new Date(now).toISOString(), {
        tokenHash: await hashAuthToken(token),
      }),
    ]);
    expect(getPutTtl(kv, PUSH_KEY)).toBe(PUSH_SUBSCRIPTION_MAX_AGE_SEC);
  });

  it("refreshes a re-registered endpoint: new keys and refreshedAt, createdAt kept, no duplicate", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const first = Date.parse("2026-12-01T00:00:00.000Z");
    const later = first + 3 * DAY_MS;
    const token = await seedAuthToken(kv, USER1);
    vi.setSystemTime(first);
    await seedStored([
      pushEntry(fcmEndpoint(1), new Date(first).toISOString(), {
        p256dh: "old",
        auth: "old",
      }),
    ]);
    vi.setSystemTime(later);

    expect((await register(token, fcmEndpoint(1))).status).toBe(200);

    expect(await stored()).toEqual([
      {
        ...pushEntry(fcmEndpoint(1), new Date(later).toISOString()),
        tokenHash: await hashAuthToken(token),
        createdAt: new Date(first).toISOString(),
      },
    ]);
  });

  it("binds a re-registered endpoint to the login registering it now, createdAt kept", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const first = Date.parse("2026-12-01T00:00:00.000Z");
    vi.setSystemTime(first);
    const oldToken = await seedAuthToken(kv, USER1);
    const newToken = await seedAuthToken(kv, USER1, {
      token: "9".repeat(64),
      appendTo: true,
    });
    expect((await register(oldToken, fcmEndpoint(1))).status).toBe(200);
    const before = await stored();
    vi.setSystemTime(first + DAY_MS);

    expect((await register(newToken, fcmEndpoint(1))).status).toBe(200);

    expect(before?.[0].tokenHash).toBe(await hashAuthToken(oldToken));
    expect(await stored()).toEqual([
      pushEntry(fcmEndpoint(1), new Date(first).toISOString(), {
        tokenHash: await hashAuthToken(newToken),
        refreshedAt: new Date(first + DAY_MS).toISOString(),
      }),
    ]);
  });

  it("ignores a tokenHash in the body and never returns the stored one", async () => {
    const token = await seedAuthToken(kv, USER1);
    const own = await hashAuthToken(token);
    const smuggled = "cd".repeat(32);

    const res = await register(token, fcmEndpoint(1), {
      body: {
        endpoint: fcmEndpoint(1),
        tokenHash: smuggled,
        keys: { ...KEYS, tokenHash: smuggled },
      },
    });

    expect(await res.json()).toEqual({ data: { registered: BoolFlag.TRUE } });
    expect((await stored())?.map((s) => s.tokenHash)).toEqual([own]);
    expect(await kv.get(PUSH_KEY)).not.toContain(smuggled);
  });

  it(`keeps at most ${MAX_PUSH_SUBSCRIPTIONS} devices, dropping the least recently refreshed`, async () => {
    const token = await seedAuthToken(kv, USER1);
    const now = Date.now();
    await seedStored(
      Array.from({ length: MAX_PUSH_SUBSCRIPTIONS }, (_, i) =>
        pushEntry(
          fcmEndpoint(i),
          new Date(now - (i + 1) * DAY_MS).toISOString(),
        ),
      ),
    );

    expect((await register(token, fcmEndpoint("new"))).status).toBe(200);

    const endpoints = ((await stored()) ?? []).map((s) => s.endpoint);
    expect(endpoints).toHaveLength(MAX_PUSH_SUBSCRIPTIONS);
    expect(endpoints).toContain(fcmEndpoint("new"));
    expect(endpoints).not.toContain(fcmEndpoint(MAX_PUSH_SUBSCRIPTIONS - 1));
  });

  it("drops a stored entry not refreshed for over 30 days when it writes", async () => {
    const token = await seedAuthToken(kv, USER1);
    const now = Date.now();
    await seedStored([
      pushEntry(
        fcmEndpoint("stale"),
        new Date(now - 31 * DAY_MS).toISOString(),
      ),
      pushEntry(fcmEndpoint("live"), new Date(now - DAY_MS).toISOString()),
    ]);

    expect((await register(token, fcmEndpoint(1))).status).toBe(200);

    expect(((await stored()) ?? []).map((s) => s.endpoint).sort()).toEqual(
      [fcmEndpoint("live"), fcmEndpoint(1)].sort(),
    );
  });

  it("recovers from a corrupt stored value by writing a fresh list", async () => {
    const token = await seedAuthToken(kv, USER1);
    await kv.put(PUSH_KEY, "{not json");

    expect((await register(token, fcmEndpoint(1))).status).toBe(200);

    expect(((await stored()) ?? []).map((s) => s.endpoint)).toEqual([
      fcmEndpoint(1),
    ]);
  });

  it("keeps each user's subscriptions apart", async () => {
    const token1 = await seedAuthToken(kv, USER1);
    const token2 = await seedAuthToken(kv, USER2);

    await register(token1, fcmEndpoint(1));
    await request("PUT", `/api/user/${USER2}/push`, {
      body: { endpoint: fcmEndpoint(2), keys: KEYS },
      token: token2,
    });

    expect(((await stored()) ?? []).map((s) => s.endpoint)).toEqual([
      fcmEndpoint(1),
    ]);
  });
});

describe("PUT /api/user/:id/push — refusals, in order", () => {
  it("answers 401 without a token and writes nothing", async () => {
    const res = await register("", fcmEndpoint(1));

    expect(res.status).toBe(401);
    expect(await stored()).toBeNull();
  });

  it("answers 403 FORBIDDEN for another user's id even when push is not configured", async () => {
    const token = await seedAuthToken(kv, USER2);

    for (const vapid of [true, false]) {
      const res = await register(token, fcmEndpoint(1), { vapid });
      expect(res.status).toBe(403);
      expect(await errorOf(res)).toEqual({
        code: "FORBIDDEN",
        message: "Cannot modify another user's data",
      });
    }
    expect(await stored()).toBeNull();
    expect(await kv.get(kvKeys.pushSubscriptions(USER2))).toBeNull();
  });

  it("answers 404 PUSH_NOT_CONFIGURED before the body is read, without charging the quota", async () => {
    const token = await seedAuthToken(kv, USER1);
    const ops = watchKvOps(kv);

    for (let i = 0; i < LIMIT + 1; i++) {
      const res = await prodRequest("PUT", PATH, {
        raw: "{not json",
        token,
        vapid: false,
      });
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual(NOT_CONFIGURED);
    }

    expect(perUserCounterKeys(ops.getKeys())).toEqual([]);
    expect(ops.writeTrail()).toEqual([]);
    expect(ops.getKeys()).not.toContain(PUSH_KEY);
    // The quota is still whole once the keys are set.
    const res = await prodRequest("PUT", PATH, {
      body: { endpoint: fcmEndpoint(1), keys: KEYS },
      token,
    });
    expect(res.status).toBe(200);
  });

  it("answers 400 INVALID_JSON for a malformed body", async () => {
    const token = await seedAuthToken(kv, USER1);
    const res = await request("PUT", PATH, { raw: "{not json", token });

    expect(res.status).toBe(400);
    expect(await errorOf(res)).toEqual({
      code: "INVALID_JSON",
      message: "Request body must be valid JSON",
    });
    expect(await stored()).toBeNull();
  });

  it.each(["null", "[]", '[{"endpoint":"x"}]', "1", '"x"', "true"])(
    "answers 400 INVALID_PAYLOAD for the body %s",
    async (raw) => {
      const token = await seedAuthToken(kv, USER1);
      const res = await request("PUT", PATH, { raw, token });

      expect(res.status).toBe(400);
      expect(await errorOf(res)).toEqual({
        code: "INVALID_PAYLOAD",
        message: "Request body must be an object",
      });
      expect(await stored()).toBeNull();
    },
  );

  it.each<{ label: string; body: unknown }>([
    { label: "no endpoint", body: { keys: KEYS } },
    { label: "an empty endpoint", body: { endpoint: "", keys: KEYS } },
    {
      label: "an over-long endpoint",
      body: { endpoint: fcmEndpoint("a".repeat(2048)), keys: KEYS },
    },
    { label: "no keys", body: { endpoint: fcmEndpoint(1) } },
    {
      label: "a bad p256dh",
      body: { endpoint: fcmEndpoint(1), keys: { ...KEYS, p256dh: "AAAA" } },
    },
  ])("answers 400 INVALID_FIELDS for $label", async ({ body }) => {
    const token = await seedAuthToken(kv, USER1);
    const res = await request("PUT", PATH, { body, token });

    expect(res.status).toBe(400);
    expect(await errorOf(res)).toEqual({
      code: "INVALID_FIELDS",
      message:
        "endpoint and keys.p256dh / keys.auth are required and must be valid",
    });
    expect(await stored()).toBeNull();
  });

  it.each([
    "https://example.com/push",
    "https://fcm.googleapis.com.evil.com/fcm/send/x",
    "http://fcm.googleapis.com/fcm/send/x",
    "https://fcm.googleapis.com:8443/fcm/send/x",
    "https://u:p@fcm.googleapis.com/fcm/send/x",
    "not a url",
  ])(
    "answers 400 INVALID_PUSH_ENDPOINT for %s and writes nothing",
    async (endpoint) => {
      const token = await seedAuthToken(kv, USER1);
      const res = await request("PUT", PATH, {
        body: { endpoint, keys: KEYS },
        token,
      });

      expect(res.status).toBe(400);
      expect(await errorOf(res)).toEqual({
        code: "INVALID_PUSH_ENDPOINT",
        message: "endpoint must be an https URL of a known push service",
      });
      expect(await stored()).toBeNull();
    },
  );
});

// ===== POST .../push/remove =====

describe("POST /api/user/:id/push/remove", () => {
  it("removes the endpoint, keeps the others, and answers { removed: 1 }", async () => {
    const token = await seedAuthToken(kv, USER1);
    const keep = pushEntry(fcmEndpoint(2));
    await seedStored([pushEntry(fcmEndpoint(1)), keep]);
    const ops = watchKvOps(kv);

    const res = await remove(token, fcmEndpoint(1));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { removed: BoolFlag.TRUE } });
    expect(ops.writeTrail()).toEqual([`put ${PUSH_KEY}`]);
    expect(await stored()).toEqual([keep]);
    expect(getPutTtl(kv, PUSH_KEY)).toBe(PUSH_SUBSCRIPTION_MAX_AGE_SEC);
  });

  it("deletes the key when the last endpoint goes", async () => {
    const token = await seedAuthToken(kv, USER1);
    await seedStored([pushEntry(fcmEndpoint(1))]);
    const ops = watchKvOps(kv);

    expect((await remove(token, fcmEndpoint(1))).status).toBe(200);

    expect(ops.writeTrail()).toEqual([`delete ${PUSH_KEY}`]);
    expect(await stored()).toBeNull();
  });

  it("is idempotent: an unknown endpoint answers the same and writes nothing", async () => {
    const token = await seedAuthToken(kv, USER1);
    const entries = [pushEntry(fcmEndpoint(1))];
    await seedStored(entries);
    const ops = watchKvOps(kv);

    const res = await remove(token, fcmEndpoint(9));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { removed: BoolFlag.TRUE } });
    expect(ops.writeTrail()).toEqual([]);
    expect(await stored()).toEqual(entries);
  });

  it("answers { removed: 1 } with no key at all, writing nothing", async () => {
    const token = await seedAuthToken(kv, USER1);
    const ops = watchKvOps(kv);

    expect(await (await remove(token, fcmEndpoint(1))).json()).toEqual({
      data: { removed: BoolFlag.TRUE },
    });
    expect(ops.writeTrail()).toEqual([]);
  });

  it("works when push is not configured on this server", async () => {
    const token = await seedAuthToken(kv, USER1);
    await seedStored([pushEntry(fcmEndpoint(1))]);

    const res = await remove(token, fcmEndpoint(1), { vapid: false });

    expect(res.status).toBe(200);
    expect(await stored()).toBeNull();
  });

  it("removes an endpoint no allowlist would accept today", async () => {
    const token = await seedAuthToken(kv, USER1);
    const legacy = "https://example.com/retired-push-service/abc";
    await seedStored([pushEntry(legacy), pushEntry(fcmEndpoint(1))]);

    expect((await remove(token, legacy)).status).toBe(200);

    expect(((await stored()) ?? []).map((s) => s.endpoint)).toEqual([
      fcmEndpoint(1),
    ]);
  });

  it("answers 401 without a token and 403 for another user's id, writing nothing", async () => {
    await seedStored([pushEntry(fcmEndpoint(1))]);
    const other = await seedAuthToken(kv, USER2);

    const anonymous = await remove("", fcmEndpoint(1));
    const forbidden = await remove(other, fcmEndpoint(1), { vapid: false });

    expect(anonymous.status).toBe(401);
    expect(forbidden.status).toBe(403);
    expect(await errorOf(forbidden)).toEqual({
      code: "FORBIDDEN",
      message: "Cannot modify another user's data",
    });
    expect(await stored()).toHaveLength(1);
  });

  it.each<{ label: string; raw: string; error: Json }>([
    {
      label: "a malformed body",
      raw: "{not json",
      error: {
        code: "INVALID_JSON",
        message: "Request body must be valid JSON",
      },
    },
    {
      label: "a null body",
      raw: "null",
      error: {
        code: "INVALID_PAYLOAD",
        message: "Request body must be an object",
      },
    },
    {
      label: "an array body",
      raw: "[]",
      error: {
        code: "INVALID_PAYLOAD",
        message: "Request body must be an object",
      },
    },
    {
      label: "no endpoint",
      raw: "{}",
      error: {
        code: "INVALID_FIELDS",
        message: "endpoint must be a string of 1-2048 characters",
      },
    },
    {
      label: "an empty endpoint",
      raw: '{"endpoint":""}',
      error: {
        code: "INVALID_FIELDS",
        message: "endpoint must be a string of 1-2048 characters",
      },
    },
    {
      label: "a numeric endpoint",
      raw: '{"endpoint":1}',
      error: {
        code: "INVALID_FIELDS",
        message: "endpoint must be a string of 1-2048 characters",
      },
    },
    {
      label: "a 2049-character endpoint",
      raw: JSON.stringify({ endpoint: "x".repeat(2049) }),
      error: {
        code: "INVALID_FIELDS",
        message: "endpoint must be a string of 1-2048 characters",
      },
    },
  ])("answers 400 for $label and writes nothing", async ({ raw, error }) => {
    const token = await seedAuthToken(kv, USER1);
    const entries = [pushEntry(fcmEndpoint(1))];
    await seedStored(entries);

    const res = await request("POST", REMOVE_PATH, { raw, token });

    expect(res.status).toBe(400);
    expect(await errorOf(res)).toEqual(error);
    expect(await stored()).toEqual(entries);
  });
});

// ===== The shared hourly ceiling (production-shaped requests) =====

describe("push routes — the shared push-subscription ceiling", () => {
  async function expectRateLimited(res: Response): Promise<void> {
    expect(res.status).toBe(429);
    expect((await errorOf(res)).code).toBe("RATE_LIMITED");
    expect(res.headers.get("Retry-After")).toBeTruthy();
  }

  const putOpts = (token: string): SendOpts => ({
    body: { endpoint: fcmEndpoint(1), keys: KEYS },
    token,
  });
  const removeOpts = (token: string): SendOpts => ({
    body: { endpoint: fcmEndpoint(1) },
    token,
  });

  it("is one counter of 10 an hour shared by PUT and remove, charged to the caller", async () => {
    const token = await seedAuthToken(kv, USER1);

    for (let i = 0; i < LIMIT / 2; i++) {
      expect((await prodRequest("PUT", PATH, putOpts(token))).status).toBe(200);
      expect(
        (await prodRequest("POST", REMOVE_PATH, removeOpts(token))).status,
      ).toBe(200);
    }

    await expectRateLimited(await prodRequest("PUT", PATH, putOpts(token)));
    await expectRateLimited(
      await prodRequest("POST", REMOVE_PATH, removeOpts(token)),
    );
    const { keys } = await kv.list({ prefix: "ratelimit:user:" });
    expect(keys.map((k) => k.name)).toEqual([
      expect.stringMatching(
        new RegExp(`^ratelimit:user:push-subscription:${USER1}:`),
      ),
    ]);
  });

  it("charges malformed bodies too, and answers 429 before the body 400", async () => {
    const token = await seedAuthToken(kv, USER1);

    for (let i = 0; i < LIMIT; i++) {
      const res = await prodRequest("PUT", PATH, { raw: "{not json", token });
      expect(res.status).toBe(400);
    }

    await expectRateLimited(
      await prodRequest("PUT", PATH, { raw: "{not json", token }),
    );
    await expectRateLimited(
      await prodRequest("POST", REMOVE_PATH, { raw: "null", token }),
    );
    await expectRateLimited(await prodRequest("PUT", PATH, putOpts(token)));
    expect(await stored()).toBeNull();
  });

  it("leaves GET unlimited once the window is spent", async () => {
    const token = await seedAuthToken(kv, USER1);
    for (let i = 0; i < LIMIT; i++) {
      await prodRequest("PUT", PATH, putOpts(token));
    }
    await expectRateLimited(await prodRequest("PUT", PATH, putOpts(token)));

    for (let i = 0; i < LIMIT + 1; i++) {
      expect((await prodRequest("GET", PATH, { token })).status).toBe(200);
    }
  });

  it("does not spend another user's quota", async () => {
    const token1 = await seedAuthToken(kv, USER1);
    const token2 = await seedAuthToken(kv, USER2);
    for (let i = 0; i < LIMIT; i++) {
      await prodRequest("PUT", PATH, putOpts(token1));
    }

    const res = await prodRequest("PUT", `/api/user/${USER2}/push`, {
      body: { endpoint: fcmEndpoint(2), keys: KEYS },
      token: token2,
    });

    expect(res.status).toBe(200);
  });
});

// ===== Account deletion =====

describe("push:{userId} and account deletion", () => {
  it("DELETE /api/user/:id removes the subscriptions a PUT stored", async () => {
    const token = await seedAuthToken(kv, USER1);
    expect((await register(token, fcmEndpoint(1))).status).toBe(200);
    expect(await stored()).not.toBeNull();

    const res = await request("DELETE", `/api/user/${USER1}`, { token });

    expect(res.status).toBe(200);
    expect(await stored()).toBeNull();
  });
});
