import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  borrowNotifyTypeForStatus,
  notifyBorrowEvent,
} from "../../src/services/borrowNotify";
import {
  BorrowStatus,
  kvKeys,
  PUSH_SUBSCRIPTION_MAX_AGE_SEC,
  TOKEN_TTL_SECONDS,
  type PushSubscriptionEntry,
} from "../../src/kv/schema";
import { putAuthTokenRecord } from "../../src/kv/auth";
import type { Env } from "../../src/utils/env";
import { createMockKV, getPutTtl } from "../helpers/mockKv";
import { watchKvOps } from "../helpers/kvOps";
import { USER1, USER2 } from "../helpers/ids";
import {
  decryptPushJson,
  fcmEndpoint,
  PUSH_TOKEN_HASH,
  pushEntry,
  vapidAudience,
  vapidEnv,
} from "../helpers/push";

/**
 * `notifyBorrowEvent` (`services/borrowNotify.ts`) driven directly, with the
 * `fetch` it uses injected as a recorder. The borrow routes' wiring is pinned
 * in `tests/integration/borrowPush.test.ts`.
 *
 * WHAT ONE EVENT COSTS. No VAPID config ⇒ nothing at all: zero KV operations,
 * zero fetches. Otherwise ONE `push:` read; no subscriptions ⇒ stop; else one
 * `token:` read per DISTINCT login, one POST per subscription whose login is
 * live, and at most ONE write-back: entries answered 404 / 410 dropped, entries
 * delivered (`ok`) whose `refreshedAt` is more than 7 days old re-stamped to now
 * (so a device that keeps receiving does not expire), and nothing written when
 * neither happened. 401 / 403 / 5xx / a thrown fetch are `failed` and change
 * nothing.
 *
 * THE LOGIN CHECK (#514). An entry is live when `token:{tokenHash}` exists AND
 * names the notified user. A dead one gets no delivery and is never deleted or
 * refreshed: a lagging KV read can miss a login that was just issued, so the
 * entry must survive every write-back field for field. The write-back cases put
 * the dead entry FIRST, where matching outcomes to entries by position instead
 * of by endpoint would hit the wrong one. A `token:` read that throws sends and
 * writes nothing at all. `seed` makes every entry's login live by default; a
 * case kills one with `logins: { [hash]: null }` or gives it to another user.
 *
 * THE PAYLOAD is `{"type": <event>}` and nothing else — no title, no name. Each
 * body is decrypted with the fixture user agent's keys (`decryptPushJson`) to
 * prove it.
 *
 * ONE SIGNATURE PER ORIGIN. ECDSA signatures are randomized, so two deliveries
 * to the same push-service origin carrying a byte-identical `Authorization`
 * header can only have shared one signing; different origins get their own
 * header with their own `aud`.
 *
 * LOGS never carry an endpoint (a device-bound capability URL): a partial
 * failure logs `PUSH_NOTIFY_PARTIAL_FAILURE` with a count and the distinct
 * hostnames; any other error `PUSH_NOTIFY_FAILED` with `summarizeErrorForLog`'s
 * shape, and the promise still resolves.
 */

const KEY = kvKeys.pushSubscriptions(USER1);
const DAY_MS = 24 * 60 * 60 * 1000;
const iso = (ms: number) => new Date(ms).toISOString();

interface Delivery {
  url: string;
  init: RequestInit;
}

let kv: KVNamespace;
let deliveries: Delivery[];
let consoleWarn: ReturnType<typeof vi.spyOn>;
let consoleError: ReturnType<typeof vi.spyOn>;

function env(withVapid = true): Env {
  return { KV: kv, ...(withVapid ? vapidEnv() : {}) } as unknown as Env;
}

/** A fetch recorder answering `respond(url)`: a status, or a thrown error. */
function fetchAnswering(respond: (url: string) => number | Error = () => 201) {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    deliveries.push({ url, init: init ?? {} });
    const outcome = respond(url);
    if (outcome instanceof Error) throw outcome;
    return new Response(null, { status: outcome });
  }) as typeof fetch;
}

/** Store `entries`, plus a live `token:{hash}` per distinct login. `logins` overrides a hash's owner: `null` = no key. */
async function seed(
  entries: PushSubscriptionEntry[],
  logins: Record<string, string | null> = {},
): Promise<void> {
  await kv.put(KEY, JSON.stringify({ subscriptions: entries }));
  const createdAt = new Date().toISOString();
  const expiresAt = Date.now() + TOKEN_TTL_SECONDS * 1000;
  for (const hash of new Set(entries.map((entry) => entry.tokenHash))) {
    const userId = hash in logins ? logins[hash] : USER1;
    if (userId === null) continue;
    const token = { userId, createdAt, expiresAt };
    await putAuthTokenRecord(kv, hash, token, TOKEN_TTL_SECONDS);
  }
}

async function stored(): Promise<PushSubscriptionEntry[] | null> {
  const raw = await kv.get(KEY);
  return raw === null
    ? null
    : (JSON.parse(raw) as { subscriptions: PushSubscriptionEntry[] })
        .subscriptions;
}

const headersOf = (d: Delivery) => d.init.headers as Record<string, string>;

function loggedText(): string {
  return JSON.stringify([
    ...consoleWarn.mock.calls,
    ...consoleError.mock.calls,
  ]);
}

beforeEach(() => {
  kv = createMockKV();
  deliveries = [];
  consoleWarn = vi.spyOn(console, "warn").mockImplementation(() => {});
  consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("borrowNotifyTypeForStatus", () => {
  it.each([
    { status: BorrowStatus.LENT, type: "borrow-lent" },
    { status: BorrowStatus.REJECTED, type: "borrow-rejected" },
    { status: BorrowStatus.CANCELLED, type: null },
    { status: BorrowStatus.RETURNED, type: null },
    { status: BorrowStatus.PENDING, type: null },
  ])("maps status $status to $type", ({ status, type }) => {
    expect(borrowNotifyTypeForStatus(status)).toBe(type);
  });
});

describe("notifyBorrowEvent — push off", () => {
  it("performs no KV operation and no fetch without VAPID keys", async () => {
    await seed([pushEntry(fcmEndpoint(1))]);
    const ops = watchKvOps(kv);

    await notifyBorrowEvent(
      env(false),
      USER1,
      "borrow-request",
      fetchAnswering(),
    );

    expect(ops.getKeys()).toEqual([]);
    expect(ops.writeTrail()).toEqual([]);
    expect(deliveries).toEqual([]);
  });

  it("reads push:{target} once, no token: at all, and stops when it holds no subscription", async () => {
    const ops = watchKvOps(kv);

    await notifyBorrowEvent(env(), USER1, "borrow-request", fetchAnswering());

    expect(ops.getKeys()).toEqual([KEY]);
    expect(ops.writeTrail()).toEqual([]);
    expect(deliveries).toEqual([]);
  });
});

describe("notifyBorrowEvent — deliveries", () => {
  it.each(["borrow-request", "borrow-lent", "borrow-rejected"] as const)(
    "sends %s once to each subscription, carrying only the event type",
    async (type) => {
      await seed([pushEntry(fcmEndpoint(1)), pushEntry(fcmEndpoint(2))]);

      await notifyBorrowEvent(env(), USER1, type, fetchAnswering());

      expect(deliveries.map((d) => d.url).sort()).toEqual(
        [fcmEndpoint(1), fcmEndpoint(2)].sort(),
      );
      for (const d of deliveries) {
        expect(d.init.method).toBe("POST");
        expect(await decryptPushJson(d.init.body as Uint8Array)).toEqual({
          type,
        });
      }
    },
  );

  it("signs once per push-service origin, with aud = that origin", async () => {
    const mozilla = "https://updates.push.services.mozilla.com/wpush/v2/abc";
    await seed([
      pushEntry(fcmEndpoint(1)),
      pushEntry(fcmEndpoint(2)),
      pushEntry(mozilla),
    ]);

    await notifyBorrowEvent(env(), USER1, "borrow-lent", fetchAnswering());

    const byUrl = new Map(deliveries.map((d) => [d.url, headersOf(d)]));
    const fcm1 = byUrl.get(fcmEndpoint(1))?.Authorization as string;
    const fcm2 = byUrl.get(fcmEndpoint(2))?.Authorization as string;
    const moz = byUrl.get(mozilla)?.Authorization as string;
    expect(fcm1).toBe(fcm2);
    expect(moz).not.toBe(fcm1);
    expect(vapidAudience(fcm1)).toBe("https://fcm.googleapis.com");
    expect(vapidAudience(moz)).toBe(
      "https://updates.push.services.mozilla.com",
    );
  });

  it("delivers to the rest when one stored entry carries unusable keys", async () => {
    await seed([
      pushEntry(fcmEndpoint(1), undefined, { p256dh: "not/base64" }),
      pushEntry(fcmEndpoint(2), undefined, { auth: "AAAA" }),
      pushEntry(fcmEndpoint(3)),
    ]);

    await notifyBorrowEvent(env(), USER1, "borrow-request", fetchAnswering());

    expect(deliveries.map((d) => d.url)).toEqual([fcmEndpoint(3)]);
    expect(consoleWarn).toHaveBeenCalledWith("PUSH_NOTIFY_PARTIAL_FAILURE", {
      failed: 2,
      hosts: ["fcm.googleapis.com"],
    });
  });

  it("counts a stored endpoint that is not a URL as failed, logged under the host `invalid`", async () => {
    const broken = pushEntry("not a url");
    await seed([broken, pushEntry(fcmEndpoint(1))]);
    const ops = watchKvOps(kv);

    await notifyBorrowEvent(env(), USER1, "borrow-request", fetchAnswering());

    expect(deliveries.map((d) => d.url)).toEqual([fcmEndpoint(1)]);
    expect(consoleWarn).toHaveBeenCalledWith("PUSH_NOTIFY_PARTIAL_FAILURE", {
      failed: 1,
      hosts: ["invalid"],
    });
    expect(ops.writeTrail()).toEqual([]);
    expect(await stored()).toContainEqual(broken);
  });
});

describe("notifyBorrowEvent — the write-back", () => {
  it.each([404, 410])(
    "drops an entry answered %i and keeps the others, in one put",
    async (status) => {
      const keep = pushEntry(fcmEndpoint(1));
      await seed([keep, pushEntry(fcmEndpoint(2))]);
      const ops = watchKvOps(kv);

      await notifyBorrowEvent(
        env(),
        USER1,
        "borrow-request",
        fetchAnswering((url) => (url === fcmEndpoint(2) ? status : 201)),
      );

      expect(ops.writeTrail()).toEqual([`put ${KEY}`]);
      expect(await stored()).toEqual([keep]);
      expect(getPutTtl(kv, KEY)).toBe(PUSH_SUBSCRIPTION_MAX_AGE_SEC);
    },
  );

  it("deletes the key when every entry is gone", async () => {
    await seed([pushEntry(fcmEndpoint(1)), pushEntry(fcmEndpoint(2))]);
    const ops = watchKvOps(kv);

    await notifyBorrowEvent(
      env(),
      USER1,
      "borrow-request",
      fetchAnswering(() => 410),
    );

    expect(ops.writeTrail()).toEqual([`delete ${KEY}`]);
    expect(await stored()).toBeNull();
  });

  it.each<{ label: string; outcome: number | Error }>([
    { label: "401", outcome: 401 },
    { label: "403", outcome: 403 },
    { label: "429", outcome: 429 },
    { label: "500", outcome: 500 },
    { label: "a thrown fetch", outcome: new TypeError("fetch failed") },
  ])("prunes nothing and writes nothing on $label", async ({ outcome }) => {
    const entries = [pushEntry(fcmEndpoint(1)), pushEntry(fcmEndpoint(2))];
    await seed(entries);
    const ops = watchKvOps(kv);

    await notifyBorrowEvent(
      env(),
      USER1,
      "borrow-request",
      fetchAnswering(() => outcome),
    );

    expect(ops.writeTrail()).toEqual([]);
    expect(await stored()).toEqual(entries);
  });

  it("re-stamps a delivered entry older than 7 days and leaves a fresher one", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const now = Date.parse("2026-12-10T00:00:00.000Z");
    vi.setSystemTime(now);
    const old = pushEntry(fcmEndpoint(1), iso(now - 8 * DAY_MS));
    const fresh = pushEntry(fcmEndpoint(2), iso(now - 6 * DAY_MS));
    await seed([old, fresh]);
    const ops = watchKvOps(kv);

    await notifyBorrowEvent(env(), USER1, "borrow-request", fetchAnswering());

    expect(ops.writeTrail()).toEqual([`put ${KEY}`]);
    expect(await stored()).toEqual([{ ...old, refreshedAt: iso(now) }, fresh]);
    expect(getPutTtl(kv, KEY)).toBe(PUSH_SUBSCRIPTION_MAX_AGE_SEC);
  });

  it("writes nothing when every delivered entry is at most 7 days old", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const now = Date.parse("2026-12-10T00:00:00.000Z");
    vi.setSystemTime(now);
    await seed([
      pushEntry(fcmEndpoint(1), iso(now - 7 * DAY_MS)),
      pushEntry(fcmEndpoint(2), iso(now)),
    ]);
    const ops = watchKvOps(kv);

    await notifyBorrowEvent(env(), USER1, "borrow-request", fetchAnswering());

    expect(ops.writeTrail()).toEqual([]);
  });

  it("does not re-stamp an old entry whose delivery failed", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const now = Date.parse("2026-12-10T00:00:00.000Z");
    vi.setSystemTime(now);
    const old = pushEntry(fcmEndpoint(1), iso(now - 20 * DAY_MS));
    await seed([old]);
    const ops = watchKvOps(kv);

    await notifyBorrowEvent(
      env(),
      USER1,
      "borrow-request",
      fetchAnswering(() => 500),
    );

    expect(ops.writeTrail()).toEqual([]);
    expect(await stored()).toEqual([old]);
  });

  it("drops the gone and re-stamps the stale in the same single put", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const now = Date.parse("2026-12-10T00:00:00.000Z");
    vi.setSystemTime(now);
    const stale = pushEntry(fcmEndpoint(1), iso(now - 10 * DAY_MS));
    await seed([stale, pushEntry(fcmEndpoint(2))]);
    const ops = watchKvOps(kv);

    await notifyBorrowEvent(
      env(),
      USER1,
      "borrow-request",
      fetchAnswering((url) => (url === fcmEndpoint(2) ? 410 : 201)),
    );

    expect(ops.writeTrail()).toEqual([`put ${KEY}`]);
    expect(await stored()).toEqual([{ ...stale, refreshedAt: iso(now) }]);
  });
});

describe("notifyBorrowEvent — the login check", () => {
  const LIVE = PUSH_TOKEN_HASH;
  const LIVE_2 = "cd".repeat(32);
  const DEAD = "ef".repeat(32);
  const now = Date.parse("2026-12-10T00:00:00.000Z");
  /** An entry bound to the login `tokenHash`, last refreshed `days` days ago. */
  const entry = (name: string, tokenHash: string, days = 0) =>
    pushEntry(fcmEndpoint(name), iso(now - days * DAY_MS), { tokenHash });
  const notify = (respond?: (url: string) => number | Error) =>
    notifyBorrowEvent(env(), USER1, "borrow-request", fetchAnswering(respond));

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
  });

  it.each([
    { label: "has no token: record", owner: null },
    { label: "belongs to another user", owner: USER2 },
  ])(
    "sends, writes and logs nothing when the login $label, and keeps the entry",
    async ({ owner }) => {
      // 20 days old: a delivery would also have re-stamped it.
      const dead = entry("dead", DEAD, 20);
      await seed([dead], { [DEAD]: owner });
      const ops = watchKvOps(kv);

      await notify();

      expect(deliveries).toEqual([]);
      expect(ops.getKeys()).toEqual([KEY, kvKeys.authToken(DEAD)]);
      expect(ops.writeTrail()).toEqual([]);
      expect(await stored()).toEqual([dead]);
      expect(consoleWarn).not.toHaveBeenCalled();
      expect(consoleError).not.toHaveBeenCalled();
    },
  );

  it("delivers to the live entries only, and writes nothing when nothing changed", async () => {
    const entries = [
      entry("dead", DEAD, 20),
      entry("live", LIVE),
      entry("foreign", LIVE_2, 20),
    ];
    await seed(entries, { [DEAD]: null, [LIVE_2]: USER2 });
    const ops = watchKvOps(kv);

    await notify();

    expect(deliveries.map((d) => d.url)).toEqual([fcmEndpoint("live")]);
    expect(ops.writeTrail()).toEqual([]);
    expect(await stored()).toEqual(entries);
  });

  it("prunes a live entry answered 410 and leaves the dead ones unchanged", async () => {
    const dead = entry("dead", DEAD, 20);
    const keep = entry("keep", LIVE);
    const deadToo = entry("dead-too", DEAD, 9);
    await seed([dead, entry("gone", LIVE), keep, deadToo], { [DEAD]: null });
    const ops = watchKvOps(kv);

    await notify((url) => (url === fcmEndpoint("gone") ? 410 : 201));

    expect(ops.writeTrail()).toEqual([`put ${KEY}`]);
    expect(await stored()).toEqual([dead, keep, deadToo]);
  });

  it("keeps the record when the only live entry is gone and a dead one remains", async () => {
    const dead = entry("dead", DEAD, 20);
    await seed([dead, entry("gone", LIVE)], { [DEAD]: null });
    const ops = watchKvOps(kv);

    await notify(() => 410);

    expect(ops.writeTrail()).toEqual([`put ${KEY}`]);
    expect(await stored()).toEqual([dead]);
  });

  it("re-stamps a delivered entry older than 7 days and leaves an older dead one unchanged", async () => {
    const dead = entry("dead", DEAD, 20);
    const old = entry("old", LIVE, 8);
    await seed([dead, old], { [DEAD]: null });

    await notify();

    expect(await stored()).toEqual([dead, { ...old, refreshedAt: iso(now) }]);
  });

  it("counts only live entries in the failure log", async () => {
    await seed([entry("dead", DEAD), entry("live", LIVE)], { [DEAD]: null });

    await notify(() => 500);

    expect(consoleWarn.mock.calls).toEqual([
      [
        "PUSH_NOTIFY_PARTIAL_FAILURE",
        { failed: 1, hosts: ["fcm.googleapis.com"] },
      ],
    ]);
  });

  it("reads each distinct login once, however many entries share it", async () => {
    await seed([entry("a", LIVE), entry("b", LIVE_2), entry("c", LIVE)]);
    const ops = watchKvOps(kv);

    await notify();

    expect(ops.getKeys()).toEqual([
      KEY,
      kvKeys.authToken(LIVE),
      kvKeys.authToken(LIVE_2),
    ]);
    expect(deliveries).toHaveLength(3);
  });

  it("sends and writes nothing when one login's read throws, logging the safe summary only", async () => {
    // The live entry is stale, so a delivery would have shown up as a write too.
    const entries = [entry("live", LIVE, 8), entry("unknown", LIVE_2, 8)];
    await seed(entries);
    const unreadable = kvKeys.authToken(LIVE_2);
    const realGet = kv.get.bind(kv) as (...args: unknown[]) => unknown;
    vi.spyOn(kv, "get").mockImplementation(((...args: unknown[]) =>
      args[0] === unreadable
        ? Promise.reject(new Error(`KV GET failed: 500 key ${unreadable}`))
        : realGet(...args)) as never);
    const ops = watchKvOps(kv);

    await expect(notify()).resolves.toBeUndefined();

    expect(deliveries).toEqual([]);
    expect(ops.writeTrail()).toEqual([]);
    expect(await stored()).toEqual(entries);
    expect(consoleError.mock.calls).toEqual([
      [
        "PUSH_NOTIFY_FAILED",
        { err: { name: "Error", kvOp: "GET", kvStatus: 500 } },
      ],
    ]);
  });
});

describe("notifyBorrowEvent — logs and errors", () => {
  it("logs a partial failure as a count and the distinct hosts, never an endpoint", async () => {
    const apple = "https://web.push.apple.com/QGuHnLrB-secret-path";
    await seed([
      pushEntry(fcmEndpoint("secret-a")),
      pushEntry(fcmEndpoint("secret-b")),
      pushEntry(apple),
      pushEntry(fcmEndpoint("ok")),
    ]);

    await notifyBorrowEvent(
      env(),
      USER1,
      "borrow-request",
      fetchAnswering((url) =>
        url === fcmEndpoint("ok") ? 201 : new TypeError(`connect ${url}`),
      ),
    );

    expect(consoleWarn).toHaveBeenCalledTimes(1);
    expect(consoleWarn).toHaveBeenCalledWith("PUSH_NOTIFY_PARTIAL_FAILURE", {
      failed: 3,
      hosts: ["fcm.googleapis.com", "web.push.apple.com"],
    });
    expect(loggedText()).not.toContain("secret");
    expect(loggedText()).not.toContain(USER1);
  });

  it("logs nothing when every delivery succeeds or is gone", async () => {
    await seed([pushEntry(fcmEndpoint(1)), pushEntry(fcmEndpoint(2))]);

    await notifyBorrowEvent(
      env(),
      USER1,
      "borrow-request",
      fetchAnswering((url) => (url === fcmEndpoint(1) ? 201 : 410)),
    );

    expect(consoleWarn).not.toHaveBeenCalled();
    expect(consoleError).not.toHaveBeenCalled();
  });

  it("swallows a KV read failure as PUSH_NOTIFY_FAILED with the safe summary only", async () => {
    vi.spyOn(kv, "get").mockRejectedValue(
      new Error(`KV GET failed: 500 key ${KEY}`),
    );

    await expect(
      notifyBorrowEvent(env(), USER1, "borrow-request", fetchAnswering()),
    ).resolves.toBeUndefined();

    expect(consoleError).toHaveBeenCalledWith("PUSH_NOTIFY_FAILED", {
      err: { name: "Error", kvOp: "GET", kvStatus: 500 },
    });
    expect(loggedText()).not.toContain(USER1);
    expect(deliveries).toEqual([]);
  });

  it("swallows a failed write-back the same way", async () => {
    await seed([pushEntry(fcmEndpoint(1))]);
    vi.spyOn(kv, "delete").mockRejectedValue(new Error("boom"));

    await expect(
      notifyBorrowEvent(
        env(),
        USER1,
        "borrow-request",
        fetchAnswering(() => 410),
      ),
    ).resolves.toBeUndefined();

    expect(consoleError).toHaveBeenCalledWith("PUSH_NOTIFY_FAILED", {
      err: { name: "Error" },
    });
  });
});
