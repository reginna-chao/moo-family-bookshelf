import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  dropEndpoints,
  isAllowedPushHost,
  parsePushSubscriptionBody,
  parseRemoveBody,
  removeSubscription,
  toPushSubscriptionRecord,
  touchEndpoints,
  upsertSubscription,
} from "../../src/services/pushSubscription";
import {
  deletePushSubscriptions,
  putPushSubscriptions,
  readPushSubscriptions,
} from "../../src/kv/pushSubscriptions";
import {
  kvKeys,
  MAX_PUSH_SUBSCRIPTIONS,
  PUSH_SUBSCRIPTION_MAX_AGE_SEC,
  type PushSubscriptionRecord,
} from "../../src/kv/schema";
import { encodeBase64Url } from "../../src/services/webPush/base64url";
import { createMockKV, getPutTtl } from "../helpers/mockKv";
import { watchKvOps } from "../helpers/kvOps";
import { USER1 } from "../helpers/ids";
import {
  fcmEndpoint,
  PUSH_TOKEN_HASH,
  pushEntry,
  RFC8291,
} from "../helpers/push";

/**
 * The pure `push:{userId}` rules (`services/pushSubscription.ts`) and their data
 * access (`kv/pushSubscriptions.ts`).
 *
 * THE ALLOWLIST is what stops the Worker from POSTing to an arbitrary URL on a
 * subscriber's say-so: exact `fcm.googleapis.com` / `updates.push.services.mozilla.com`,
 * any subdomain of `push.apple.com` / `notify.windows.com`. The negative rows are
 * the look-alikes an attacker would try (suffix-append, prefix-glue, the bare
 * suffix itself).
 *
 * THE CODE SPLIT on `PUT`: a missing / non-string / empty / over-2048 endpoint,
 * a non-object `keys`, or bad key bytes ⇒ `INVALID_FIELDS`; a string endpoint
 * that is not a plain `https:` URL on an allowlisted host (unparseable, other
 * scheme, credentials, explicit port) ⇒ `INVALID_PUSH_ENDPOINT`. The endpoint is
 * classified before `keys`, so a bad endpoint wins over bad keys.
 *
 * STORED RECORDS are read as text and rebuilt: anything unusable reads as an
 * empty list, a malformed entry (a missing or non-64-hex `tokenHash` included:
 * the hash names the `token:` key read before a send) or one whose `refreshedAt`
 * is more than 30 days old is dropped alone. Writes carry `expirationTtl` = 30 days (pinned with
 * `getPutTtl`; the mock never expires a key), and an empty list deletes the key.
 */

const NOW_MS = Date.parse("2026-12-10T00:00:00.000Z");
const NOW_ISO = new Date(NOW_MS).toISOString();
const DAY_MS = 24 * 60 * 60 * 1000;
const iso = (ms: number) => new Date(ms).toISOString();
const KEYS = { p256dh: RFC8291.uaPublic, auth: RFC8291.authSecret };
const OTHER_TOKEN_HASH = "cd".repeat(32);

describe("isAllowedPushHost", () => {
  it.each([
    "fcm.googleapis.com",
    "FCM.googleapis.com",
    "updates.push.services.mozilla.com",
    "web.push.apple.com",
    "api.push.apple.com",
    "wns2-par02p.notify.windows.com",
    "db5p.notify.windows.com",
  ])("allows %s", (host) => {
    expect(isAllowedPushHost(host)).toBe(true);
  });

  it.each([
    "fcm.googleapis.com.evil.com",
    "evilfcm.googleapis.com",
    "googleapis.com",
    "android.googleapis.com",
    "push.services.mozilla.com",
    "evil-updates.push.services.mozilla.com",
    "push.apple.com",
    ".push.apple.com",
    "evilpush.apple.com",
    "web.push.apple.com.evil.com",
    "notify.windows.com",
    "evilnotify.windows.com",
    "localhost",
    "127.0.0.1",
    "",
  ])("refuses %j", (host) => {
    expect(isAllowedPushHost(host)).toBe(false);
  });
});

describe("parsePushSubscriptionBody", () => {
  it("accepts a browser subscription and returns endpoint + both keys", () => {
    expect(
      parsePushSubscriptionBody({ endpoint: fcmEndpoint(1), keys: KEYS }),
    ).toEqual({
      ok: true,
      value: { endpoint: fcmEndpoint(1), ...KEYS },
    });
  });

  it("ignores extra fields (expirationTime, unknown keys, a tokenHash)", () => {
    const parsed = parsePushSubscriptionBody({
      endpoint: fcmEndpoint(1),
      expirationTime: null,
      keys: { ...KEYS, extra: "x", tokenHash: OTHER_TOKEN_HASH },
      tokenHash: OTHER_TOKEN_HASH,
      injected: "<script>",
    });

    expect(parsed).toEqual({
      ok: true,
      value: { endpoint: fcmEndpoint(1), ...KEYS },
    });
  });

  it("accepts an endpoint of exactly 2048 characters", () => {
    const base = fcmEndpoint("");
    const endpoint = base + "a".repeat(2048 - base.length);

    expect(parsePushSubscriptionBody({ endpoint, keys: KEYS }).ok).toBe(true);
  });

  it.each<{ label: string; body: Record<string, unknown> }>([
    { label: "no endpoint", body: { keys: KEYS } },
    { label: "a numeric endpoint", body: { endpoint: 1, keys: KEYS } },
    { label: "a null endpoint", body: { endpoint: null, keys: KEYS } },
    { label: "an empty endpoint", body: { endpoint: "", keys: KEYS } },
    {
      label: "a 2049-character endpoint",
      body: {
        endpoint: fcmEndpoint("") + "a".repeat(2049 - fcmEndpoint("").length),
        keys: KEYS,
      },
    },
    { label: "no keys", body: { endpoint: fcmEndpoint(1) } },
    {
      label: "keys as a string",
      body: { endpoint: fcmEndpoint(1), keys: "x" },
    },
    { label: "keys as an array", body: { endpoint: fcmEndpoint(1), keys: [] } },
    { label: "keys as null", body: { endpoint: fcmEndpoint(1), keys: null } },
    {
      label: "no p256dh",
      body: { endpoint: fcmEndpoint(1), keys: { auth: KEYS.auth } },
    },
    {
      label: "a 64-byte p256dh",
      body: {
        endpoint: fcmEndpoint(1),
        keys: { ...KEYS, p256dh: encodeBase64Url(new Uint8Array(64).fill(4)) },
      },
    },
    {
      label: "a 65-byte p256dh not starting with 0x04",
      body: {
        endpoint: fcmEndpoint(1),
        keys: { ...KEYS, p256dh: encodeBase64Url(new Uint8Array(65).fill(2)) },
      },
    },
    {
      label: "a p256dh that is not base64url",
      body: { endpoint: fcmEndpoint(1), keys: { ...KEYS, p256dh: "a+b/c" } },
    },
    {
      label: "a 15-byte auth",
      body: {
        endpoint: fcmEndpoint(1),
        keys: { ...KEYS, auth: encodeBase64Url(new Uint8Array(15)) },
      },
    },
    {
      label: "a numeric auth",
      body: { endpoint: fcmEndpoint(1), keys: { ...KEYS, auth: 16 } },
    },
  ])("answers INVALID_FIELDS for $label", ({ body }) => {
    expect(parsePushSubscriptionBody(body)).toEqual({
      ok: false,
      code: "INVALID_FIELDS",
    });
  });

  it.each<{ label: string; endpoint: string }>([
    { label: "an unparseable URL", endpoint: "not a url" },
    { label: "http:", endpoint: "http://fcm.googleapis.com/fcm/send/x" },
    { label: "a non-allowlisted host", endpoint: "https://example.com/push" },
    {
      label: "a look-alike suffix host",
      endpoint: "https://fcm.googleapis.com.evil.com/fcm/send/x",
    },
    {
      label: "credentials",
      endpoint: "https://user:pass@fcm.googleapis.com/fcm/send/x",
    },
    { label: "a username only", endpoint: "https://u@fcm.googleapis.com/x" },
    {
      label: "an explicit port",
      endpoint: "https://fcm.googleapis.com:8443/x",
    },
    { label: "the bare apple suffix", endpoint: "https://push.apple.com/x" },
    { label: "a data: URL", endpoint: "data:text/plain,hi" },
  ])("answers INVALID_PUSH_ENDPOINT for $label", ({ endpoint }) => {
    expect(parsePushSubscriptionBody({ endpoint, keys: KEYS })).toEqual({
      ok: false,
      code: "INVALID_PUSH_ENDPOINT",
    });
  });

  it("accepts the explicit default port (the URL parser drops it)", () => {
    expect(
      parsePushSubscriptionBody({
        endpoint: "https://fcm.googleapis.com:443/fcm/send/x",
        keys: KEYS,
      }).ok,
    ).toBe(true);
  });

  it("reports a bad endpoint before bad keys", () => {
    expect(
      parsePushSubscriptionBody({ endpoint: "https://example.com/x", keys: 1 }),
    ).toEqual({ ok: false, code: "INVALID_PUSH_ENDPOINT" });
  });
});

describe("parseRemoveBody", () => {
  it.each([
    fcmEndpoint(1),
    "https://example.com/not-allowlisted",
    "not even a url",
    "x".repeat(2048),
  ])("accepts %j without any allowlist", (endpoint) => {
    expect(parseRemoveBody({ endpoint })).toEqual({ ok: true, endpoint });
  });

  it.each<{ label: string; body: Record<string, unknown> }>([
    { label: "no endpoint", body: {} },
    { label: "an empty endpoint", body: { endpoint: "" } },
    { label: "a numeric endpoint", body: { endpoint: 7 } },
    {
      label: "a 2049-character endpoint",
      body: { endpoint: "x".repeat(2049) },
    },
  ])("refuses $label", ({ body }) => {
    expect(parseRemoveBody(body)).toEqual({ ok: false });
  });
});

describe("toPushSubscriptionRecord", () => {
  it.each<{ label: string; raw: unknown }>([
    { label: "null", raw: null },
    { label: "an array", raw: [pushEntry(fcmEndpoint(1), NOW_ISO)] },
    { label: "a string", raw: "x" },
    { label: "no subscriptions", raw: {} },
    { label: "subscriptions as an object", raw: { subscriptions: {} } },
  ])("reads $label as an empty list", ({ raw }) => {
    expect(toPushSubscriptionRecord(raw, NOW_MS)).toEqual({
      subscriptions: [],
    });
  });

  it("drops a malformed entry alone and keeps the valid ones", () => {
    const good = pushEntry(fcmEndpoint(1), NOW_ISO);
    const raw = {
      subscriptions: [
        good,
        null,
        "x",
        { ...good, endpoint: "" },
        { ...good, endpoint: 5 },
        { ...good, p256dh: undefined },
        { ...good, auth: 1 },
        { ...good, createdAt: "not a date" },
        { ...good, refreshedAt: 0 },
      ],
    };

    expect(toPushSubscriptionRecord(raw, NOW_MS)).toEqual({
      subscriptions: [good],
    });
  });

  it.each<{ label: string; tokenHash: unknown }>([
    { label: "missing", tokenHash: undefined },
    { label: "a number", tokenHash: 1 },
    { label: "empty", tokenHash: "" },
    { label: "63 characters", tokenHash: PUSH_TOKEN_HASH.slice(1) },
    { label: "65 characters", tokenHash: `${PUSH_TOKEN_HASH}a` },
    { label: "upper-case hex", tokenHash: PUSH_TOKEN_HASH.toUpperCase() },
    { label: "not hex", tokenHash: "z".repeat(64) },
    { label: "another key's tail", tokenHash: `deleted:${PUSH_TOKEN_HASH}` },
  ])("drops only the entry whose tokenHash is $label", ({ tokenHash }) => {
    const good = pushEntry(fcmEndpoint(1), NOW_ISO);
    const bad = { ...pushEntry(fcmEndpoint(2), NOW_ISO), tokenHash };

    expect(
      toPushSubscriptionRecord({ subscriptions: [bad, good] }, NOW_MS),
    ).toEqual({ subscriptions: [good] });
  });

  it("keeps only the six known fields of an entry", () => {
    const good = pushEntry(fcmEndpoint(1), NOW_ISO);

    expect(
      toPushSubscriptionRecord(
        { subscriptions: [{ ...good, injected: "x" }] },
        NOW_MS,
      ),
    ).toEqual({ subscriptions: [good] });
  });

  it("drops an entry refreshed more than 30 days ago and keeps one refreshed exactly 30 days ago", () => {
    const maxAgeMs = PUSH_SUBSCRIPTION_MAX_AGE_SEC * 1000;
    const edge = pushEntry(fcmEndpoint(1), iso(NOW_MS - maxAgeMs));
    const stale = pushEntry(fcmEndpoint(2), iso(NOW_MS - maxAgeMs - 1));

    expect(
      toPushSubscriptionRecord({ subscriptions: [edge, stale] }, NOW_MS),
    ).toEqual({ subscriptions: [edge] });
  });
});

describe("upsertSubscription", () => {
  const value = (n: number, tokenHash = PUSH_TOKEN_HASH) => ({
    endpoint: fcmEndpoint(n),
    ...KEYS,
    tokenHash,
  });

  it("adds a new endpoint with both timestamps = now", () => {
    expect(
      upsertSubscription({ subscriptions: [] }, value(1), NOW_ISO),
    ).toEqual({ subscriptions: [pushEntry(fcmEndpoint(1), NOW_ISO)] });
  });

  it("refreshes a known endpoint: new keys, tokenHash and refreshedAt, createdAt kept, no duplicate", () => {
    const old = pushEntry(fcmEndpoint(1), iso(NOW_MS - 5 * DAY_MS), {
      p256dh: "old",
      auth: "old",
      tokenHash: OTHER_TOKEN_HASH,
    });
    const other = pushEntry(fcmEndpoint(2), iso(NOW_MS - DAY_MS));

    const next = upsertSubscription(
      { subscriptions: [old, other] },
      value(1),
      NOW_ISO,
    );

    expect(next.subscriptions).toHaveLength(2);
    expect(next.subscriptions).toContainEqual({
      ...pushEntry(fcmEndpoint(1), NOW_ISO),
      createdAt: old.createdAt,
    });
    expect(next.subscriptions).toContainEqual(other);
  });

  it(`keeps at most ${MAX_PUSH_SUBSCRIPTIONS}, evicting the least recently refreshed`, () => {
    // Stored out of age order: position must not decide the eviction.
    const ages = [3, 9, 1, 10, 4, 2, 8, 5, 7, 6];
    const full: PushSubscriptionRecord = {
      subscriptions: ages.map((days, i) =>
        pushEntry(fcmEndpoint(i), iso(NOW_MS - days * DAY_MS)),
      ),
    };

    const next = upsertSubscription(full, value(99), NOW_ISO);

    expect(next.subscriptions).toHaveLength(MAX_PUSH_SUBSCRIPTIONS);
    const endpoints = next.subscriptions.map((s) => s.endpoint);
    expect(endpoints).toContain(fcmEndpoint(99));
    expect(endpoints).not.toContain(fcmEndpoint(3)); // 10 days, the oldest
    expect(endpoints).toContain(fcmEndpoint(1)); // 9 days, next oldest, kept
  });

  it("refreshing a known endpoint on a full list evicts nothing", () => {
    const full: PushSubscriptionRecord = {
      subscriptions: Array.from({ length: MAX_PUSH_SUBSCRIPTIONS }, (_, i) =>
        pushEntry(fcmEndpoint(i), iso(NOW_MS - (i + 1) * DAY_MS)),
      ),
    };

    const next = upsertSubscription(full, value(9), NOW_ISO);

    expect(next.subscriptions.map((s) => s.endpoint).sort()).toEqual(
      full.subscriptions.map((s) => s.endpoint).sort(),
    );
  });
});

describe("removeSubscription / dropEndpoints / touchEndpoints", () => {
  const a = pushEntry(fcmEndpoint(1), iso(NOW_MS - DAY_MS));
  const b = pushEntry(fcmEndpoint(2), iso(NOW_MS - 2 * DAY_MS));
  const c = pushEntry(fcmEndpoint(3), iso(NOW_MS - 3 * DAY_MS));
  const record = { subscriptions: [a, b, c] };

  it("removeSubscription drops one endpoint and leaves an unknown one a no-op", () => {
    expect(removeSubscription(record, a.endpoint)).toEqual({
      subscriptions: [b, c],
    });
    expect(removeSubscription(record, fcmEndpoint(9))).toEqual(record);
  });

  it("dropEndpoints drops every listed endpoint", () => {
    expect(dropEndpoints(record, new Set([a.endpoint, c.endpoint]))).toEqual({
      subscriptions: [b],
    });
  });

  it("touchEndpoints refreshes only the listed endpoints and keeps createdAt", () => {
    expect(touchEndpoints(record, new Set([b.endpoint]), NOW_ISO)).toEqual({
      subscriptions: [a, { ...b, refreshedAt: NOW_ISO }, c],
    });
  });

  it("never mutates the record it was given", () => {
    const before = JSON.stringify(record);
    removeSubscription(record, a.endpoint);
    dropEndpoints(record, new Set([b.endpoint]));
    touchEndpoints(record, new Set([c.endpoint]), NOW_ISO);
    upsertSubscription(
      record,
      { endpoint: a.endpoint, ...KEYS, tokenHash: OTHER_TOKEN_HASH },
      NOW_ISO,
    );

    expect(JSON.stringify(record)).toBe(before);
  });
});

describe("kv/pushSubscriptions", () => {
  const KEY = kvKeys.pushSubscriptions(USER1);
  let kv: KVNamespace;

  beforeEach(() => {
    kv = createMockKV();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("names the key push:{userId}", () => {
    expect(KEY).toBe(`push:${USER1}`);
  });

  it("reads a missing key as an empty list in one get", async () => {
    const ops = watchKvOps(kv);

    expect(await readPushSubscriptions(kv, USER1, NOW_MS)).toEqual({
      subscriptions: [],
    });
    expect(ops.getKeys()).toEqual([KEY]);
  });

  it.each(["{not json", "", "null", "[]", '{"subscriptions":"x"}'])(
    "reads a corrupt stored value %j as an empty list, never throwing",
    async (stored) => {
      await kv.put(KEY, stored);

      expect(await readPushSubscriptions(kv, USER1, NOW_MS)).toEqual({
        subscriptions: [],
      });
    },
  );

  it("rebuilds a stored record, dropping the malformed and the 30-day-stale entries alone", async () => {
    const good = pushEntry(fcmEndpoint(1), iso(NOW_MS - DAY_MS));
    const stale = pushEntry(fcmEndpoint(2), iso(NOW_MS - 31 * DAY_MS));
    await kv.put(
      KEY,
      JSON.stringify({ subscriptions: [good, { endpoint: 3 }, stale] }),
    );

    expect(await readPushSubscriptions(kv, USER1, NOW_MS)).toEqual({
      subscriptions: [good],
    });
  });

  it("lets a KV read failure throw", async () => {
    vi.spyOn(kv, "get").mockRejectedValue(new Error("KV down"));

    await expect(readPushSubscriptions(kv, USER1, NOW_MS)).rejects.toThrow(
      "KV down",
    );
  });

  it("writes with expirationTtl = 30 days, in one put", async () => {
    const record = { subscriptions: [pushEntry(fcmEndpoint(1), NOW_ISO)] };
    const ops = watchKvOps(kv);

    await putPushSubscriptions(kv, USER1, record);

    expect(ops.writeTrail()).toEqual([`put ${KEY}`]);
    expect(getPutTtl(kv, KEY)).toBe(PUSH_SUBSCRIPTION_MAX_AGE_SEC);
    expect(PUSH_SUBSCRIPTION_MAX_AGE_SEC).toBe(2_592_000);
    expect(JSON.parse((await kv.get(KEY)) as string)).toEqual(record);
  });

  it("deletes the key instead of writing an empty list", async () => {
    await kv.put(KEY, JSON.stringify({ subscriptions: [pushEntry("x")] }));
    const ops = watchKvOps(kv);

    await putPushSubscriptions(kv, USER1, { subscriptions: [] });

    expect(ops.writeTrail()).toEqual([`delete ${KEY}`]);
    expect(await kv.get(KEY)).toBeNull();
  });

  it("deletePushSubscriptions deletes the key in one op", async () => {
    await kv.put(KEY, "{}");
    const ops = watchKvOps(kv);

    await deletePushSubscriptions(kv, USER1);

    expect(ops.writeTrail()).toEqual([`delete ${KEY}`]);
    expect(await kv.get(KEY)).toBeNull();
  });
});
