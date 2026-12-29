import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import app from "../../src/index";
import {
  BorrowStatus,
  kvKeys,
  type PushSubscriptionEntry,
} from "../../src/kv/schema";
import { hashAuthToken } from "../../src/utils/crypto";
import { authTokenKey, tokenOwner } from "../helpers/auth";
import { createMockKV } from "../helpers/mockKv";
import { watchKvOps } from "../helpers/kvOps";
import { USER1, USER2 } from "../helpers/ids";
import {
  createExecutionCtx,
  decryptPushJson,
  fcmEndpoint,
  pushEntry,
  RFC8291,
  stubPushFetch,
  vapidEnv,
  type PushCall,
} from "../helpers/push";

/**
 * Borrow events → Web Push, end to end through the app (`routes/borrow.ts` →
 * `runInBackground` → `notifyBorrowEvent`).
 *
 * WHO GETS WHAT. Create → the OWNER's subscriptions, `borrow-request`. PATCH to
 * LENT / REJECTED → the BORROWER's, `borrow-lent` / `borrow-rejected`.
 * CANCELLED and RETURNED send nothing. Each body is decrypted with the fixture
 * user agent's keys to read the `{ type }` it carried.
 *
 * THE BACKGROUND. Every request gets an ExecutionContext stub
 * (`createExecutionCtx`) whose `waitUntil` collects the promises; a case awaits
 * them (`settle`) before asserting on deliveries or on `push:`. `fetch` is
 * stubbed globally (`stubPushFetch`) — `sendWebPush` reaches it through its
 * default parameter.
 *
 * THE RESPONSE NEVER DEPENDS ON PUSH. A failing push service (thrown fetch, 500)
 * leaves the borrow response's status and body exactly as with no subscription.
 *
 * A SUBSCRIPTION FOLLOWS ITS LOGIN (#514). Every seeded entry carries the hash of
 * its target's real login from `seedFamily`, so it is deliverable. The "login
 * that registered it" cases seed nothing: they register through `PUT /push` and
 * revoke through the routes a user reaches (a PIN save, leaving, newer logins).
 *
 * NO KEYS, NO COST. Without VAPID keys the borrow flow touches no `push:` key and
 * sends nothing; that the rest of its KV bill is unchanged is pinned op for op
 * by `tests/integration/budget/borrow-{create,update}-budget.test.ts`, which run
 * without keys.
 *
 * Requests run with DEV_MODE (rate limits are not under test).
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

const OWNER = USER1;
const BORROWER = USER2;
const OWNER_KEY = kvKeys.pushSubscriptions(OWNER);
const BORROWER_KEY = kvKeys.pushSubscriptions(BORROWER);
const DAY_MS = 24 * 60 * 60 * 1000;
const BOOK = {
  bookId: "book-push-1",
  bookTitle: "Push Book",
  bookAuthor: "Author",
  bookCoverUrl: "https://cdn.readmoo.com/cover/push.jpg",
  ownerId: OWNER,
};

let kv: KVNamespace;
let calls: PushCall[];
let respond: (url: string) => number | Error;
let consoleWarn: ReturnType<typeof vi.spyOn>;
let consoleError: ReturnType<typeof vi.spyOn>;
let pending: Promise<void>[];

interface Family {
  familyId: string;
  ownerToken: string;
  borrowerToken: string;
}

function send(
  method: string,
  path: string,
  opts: { body?: unknown; token?: string; vapid?: boolean } = {},
): Promise<Response> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (opts.token) headers["Authorization"] = `Bearer ${opts.token}`;
  const init: RequestInit = { method, headers };
  if (opts.body !== undefined) init.body = JSON.stringify(opts.body);
  const { ctx, settle } = createExecutionCtx();
  const env = {
    KV: kv,
    DEV_MODE: "1",
    ...(opts.vapid === false ? {} : vapidEnv()),
  };
  return Promise.resolve(app.request(path, init, env, ctx)).then((res) => {
    // `waitUntil` runs inside the handler, so the promises are all in by now.
    pending.push(settle());
    return res;
  });
}

/** Await every `waitUntil` handed over so far. See the header → "THE BACKGROUND". */
async function settleBackground(): Promise<void> {
  await Promise.all(pending);
}

async function dataOf(res: Response, status: number): Promise<Json> {
  expect(res.status).toBe(status);
  return ((await res.json()) as Json).data;
}

async function seedFamily(vapid = true): Promise<Family> {
  const created = await dataOf(
    await send("POST", "/api/family", {
      body: { userId: OWNER, displayName: "Owner" },
      vapid,
    }),
    201,
  );
  const joined = await dataOf(
    await send("POST", `/api/family/${created.familyId}/join`, {
      body: { userId: BORROWER, displayName: "Borrower" },
      vapid,
    }),
    200,
  );
  return {
    familyId: created.familyId,
    ownerToken: created.authToken,
    borrowerToken: joined.authToken,
  };
}

/** Store `entries` under `key`, bound to that user's own login. See the header → "A SUBSCRIPTION FOLLOWS ITS LOGIN". */
async function seedSubs(
  family: Family,
  key: string,
  entries: PushSubscriptionEntry[],
): Promise<void> {
  const token = key === OWNER_KEY ? family.ownerToken : family.borrowerToken;
  const tokenHash = await hashAuthToken(token);
  await kv.put(
    key,
    JSON.stringify({
      subscriptions: entries.map((entry) => ({ ...entry, tokenHash })),
    }),
  );
}

/** Register `endpoint` for `userId` through the real `PUT /push`, as the login `token`. */
async function registerDevice(
  userId: string,
  token: string,
  endpoint: string,
): Promise<void> {
  const res = await send("PUT", `/api/user/${userId}/push`, {
    body: {
      endpoint,
      keys: { p256dh: RFC8291.uaPublic, auth: RFC8291.authSecret },
    },
    token,
  });
  expect(res.status).toBe(200);
}

/** A login of `userId` through the join route; returns the token it issued. */
async function login(family: Family, userId: string): Promise<string> {
  const joined = await dataOf(
    await send("POST", `/api/family/${family.familyId}/join`, {
      body: { userId, displayName: "Again" },
    }),
    200,
  );
  return joined.authToken;
}

const deliveriesTo = (endpoint: string) =>
  calls.filter((c) => c.url === endpoint).length;

async function storedEndpoints(key: string): Promise<string[] | null> {
  const raw = await kv.get(key);
  if (raw === null) return null;
  return (
    JSON.parse(raw) as { subscriptions: PushSubscriptionEntry[] }
  ).subscriptions.map((s) => s.endpoint);
}

async function createBorrow(
  family: Family,
  vapid = true,
  bookId = BOOK.bookId,
): Promise<{ res: Response; data: Json }> {
  const res = await send("POST", `/api/family/${family.familyId}/borrow`, {
    body: { ...BOOK, bookId },
    token: family.borrowerToken,
    vapid,
  });
  const data = await dataOf(res.clone(), 201);
  return { res, data };
}

function patch(
  requestId: string,
  status: BorrowStatus,
  token: string,
  vapid = true,
): Promise<Response> {
  return send("PATCH", `/api/borrow/${requestId}`, {
    body: { status },
    token,
    vapid,
  });
}

async function typesSentTo(endpointPrefix: string): Promise<unknown[]> {
  const sent = calls.filter((c) => c.url.startsWith(endpointPrefix));
  return Promise.all(
    sent.map((c) => decryptPushJson(c.init.body as Uint8Array)),
  );
}

/** The response fields a push could conceivably change, minus the per-request ids and times. */
function stable(data: Json): Json {
  const skipped = new Set(["requestId", "createdAt", "updatedAt", "familyId"]);
  return Object.fromEntries(
    Object.entries(data as Record<string, unknown>).filter(
      ([key]) => !skipped.has(key),
    ),
  );
}

beforeEach(() => {
  kv = createMockKV();
  pending = [];
  respond = () => 201;
  calls = stubPushFetch((url) => respond(url));
  consoleWarn = vi.spyOn(console, "warn").mockImplementation(() => {});
  consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(async () => {
  await settleBackground();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("borrow events — who is notified", () => {
  it("create sends borrow-request once to each of the owner's subscriptions, none to the borrower", async () => {
    const family = await seedFamily();
    await seedSubs(family, OWNER_KEY, [
      pushEntry(fcmEndpoint("owner-a")),
      pushEntry(fcmEndpoint("owner-b")),
    ]);
    await seedSubs(family, BORROWER_KEY, [pushEntry(fcmEndpoint("borrower"))]);

    await createBorrow(family);
    await settleBackground();

    expect(calls.map((c) => c.url).sort()).toEqual(
      [fcmEndpoint("owner-a"), fcmEndpoint("owner-b")].sort(),
    );
    expect(await typesSentTo(fcmEndpoint("owner"))).toEqual([
      { type: "borrow-request" },
      { type: "borrow-request" },
    ]);
  });

  it("hands the borrowed-books write and the delivery to waitUntil rather than awaiting them in the response", async () => {
    const family = await seedFamily();
    await seedSubs(family, OWNER_KEY, [pushEntry(fcmEndpoint("owner"))]);
    const { ctx, waited, settle } = createExecutionCtx();

    const res = await app.request(
      `/api/family/${family.familyId}/borrow`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${family.borrowerToken}`,
        },
        body: JSON.stringify(BOOK),
      },
      { KV: kv, DEV_MODE: "1", ...vapidEnv() },
      ctx,
    );

    expect(res.status).toBe(201);
    // Two background tasks: `rememberLoans` for what the trim dropped, then `notifyBorrowEvent`.
    expect(waited).toHaveLength(2);
    await settle();
    expect(calls.map((c) => c.url)).toEqual([fcmEndpoint("owner")]);
  });

  it.each([
    { status: BorrowStatus.LENT, type: "borrow-lent" },
    { status: BorrowStatus.REJECTED, type: "borrow-rejected" },
  ])(
    "PATCH to $type sends it once to each of the borrower's subscriptions, none to the owner",
    async ({ status, type }) => {
      const family = await seedFamily();
      const { data } = await createBorrow(family);
      await settleBackground();
      await seedSubs(family, OWNER_KEY, [pushEntry(fcmEndpoint("owner"))]);
      await seedSubs(family, BORROWER_KEY, [
        pushEntry(fcmEndpoint("borrower-a")),
        pushEntry(fcmEndpoint("borrower-b")),
      ]);

      expect(
        (await patch(data.requestId, status, family.ownerToken)).status,
      ).toBe(200);
      await settleBackground();

      expect(calls.map((c) => c.url).sort()).toEqual(
        [fcmEndpoint("borrower-a"), fcmEndpoint("borrower-b")].sort(),
      );
      expect(await typesSentTo(fcmEndpoint("borrower"))).toEqual([
        { type },
        { type },
      ]);
    },
  );

  it("PATCH to CANCELLED sends nothing to anyone", async () => {
    const family = await seedFamily();
    const { data } = await createBorrow(family);
    await settleBackground();
    await seedSubs(family, OWNER_KEY, [pushEntry(fcmEndpoint("owner"))]);
    await seedSubs(family, BORROWER_KEY, [pushEntry(fcmEndpoint("borrower"))]);
    calls.length = 0;

    const res = await patch(
      data.requestId,
      BorrowStatus.CANCELLED,
      family.borrowerToken,
    );
    await settleBackground();

    expect(res.status).toBe(200);
    expect(calls).toEqual([]);
  });

  it("PATCH to RETURNED sends nothing to anyone, whichever party returns it", async () => {
    const family = await seedFamily();
    for (const token of [family.borrowerToken, family.ownerToken]) {
      await kv.delete(OWNER_KEY);
      await kv.delete(BORROWER_KEY);
      const { data } = await createBorrow(family);
      await patch(data.requestId, BorrowStatus.LENT, family.ownerToken);
      await settleBackground();
      await seedSubs(family, OWNER_KEY, [pushEntry(fcmEndpoint("owner"))]);
      await seedSubs(family, BORROWER_KEY, [
        pushEntry(fcmEndpoint("borrower")),
      ]);
      calls.length = 0;

      const res = await patch(data.requestId, BorrowStatus.RETURNED, token);
      await settleBackground();

      expect(res.status).toBe(200);
      expect(calls).toEqual([]);
    }
  });

  it("a refused PATCH (invalid transition) sends nothing", async () => {
    const family = await seedFamily();
    const { data } = await createBorrow(family);
    await settleBackground();
    await seedSubs(family, BORROWER_KEY, [pushEntry(fcmEndpoint("borrower"))]);
    calls.length = 0;

    // Only the owner may lend.
    const res = await patch(
      data.requestId,
      BorrowStatus.LENT,
      family.borrowerToken,
    );
    await settleBackground();

    expect(res.status).toBe(403);
    expect(calls).toEqual([]);
  });
});

describe("borrow events — the response never depends on push", () => {
  async function flow(): Promise<{ created: Json; lent: Json }> {
    const family = await seedFamily();
    const { data: created } = await createBorrow(family);
    const lent = await dataOf(
      await patch(created.requestId, BorrowStatus.LENT, family.ownerToken),
      200,
    );
    await settleBackground();
    return { created: stable(created), lent: stable(lent) };
  }

  async function baseline(): Promise<{ created: Json; lent: Json }> {
    kv = createMockKV();
    return flow();
  }

  it.each<{ label: string; outcome: number | Error }>([
    { label: "a thrown fetch", outcome: new TypeError("fetch failed") },
    { label: "a 500", outcome: 500 },
    { label: "a 403", outcome: 403 },
  ])(
    "answers create and LENT exactly as with no subscription on $label",
    async ({ outcome }) => {
      const expected = await baseline();
      kv = createMockKV();
      respond = () => outcome;
      const family = await seedFamily();
      await seedSubs(family, OWNER_KEY, [pushEntry(fcmEndpoint("owner"))]);
      await seedSubs(family, BORROWER_KEY, [
        pushEntry(fcmEndpoint("borrower")),
      ]);

      const { data: created } = await createBorrow(family);
      const lent = await dataOf(
        await patch(created.requestId, BorrowStatus.LENT, family.ownerToken),
        200,
      );
      await settleBackground();

      expect(calls).toHaveLength(2);
      expect({ created: stable(created), lent: stable(lent) }).toEqual(
        expected,
      );
    },
  );

  it("answers create normally when reading push: itself fails", async () => {
    const family = await seedFamily();
    const realGet = kv.get.bind(kv) as (...args: unknown[]) => unknown;
    vi.spyOn(kv, "get").mockImplementation(((...args: unknown[]) =>
      args[0] === OWNER_KEY
        ? Promise.reject(new Error("KV down"))
        : realGet(...args)) as never);

    const { res } = await createBorrow(family);
    await settleBackground();

    expect(res.status).toBe(201);
    expect(consoleError).toHaveBeenCalledWith("PUSH_NOTIFY_FAILED", {
      err: { name: "Error" },
    });
  });
});

describe("borrow events — the write-back on push:", () => {
  it("prunes a subscription answered 410 and keeps the others", async () => {
    const family = await seedFamily();
    await seedSubs(family, OWNER_KEY, [
      pushEntry(fcmEndpoint("gone")),
      pushEntry(fcmEndpoint("live")),
    ]);
    respond = (url) => (url === fcmEndpoint("gone") ? 410 : 201);

    await createBorrow(family);
    await settleBackground();

    expect(await storedEndpoints(OWNER_KEY)).toEqual([fcmEndpoint("live")]);
  });

  it("deletes push: when the only subscription answers 404", async () => {
    const family = await seedFamily();
    await seedSubs(family, OWNER_KEY, [pushEntry(fcmEndpoint("gone"))]);
    respond = () => 404;

    await createBorrow(family);
    await settleBackground();

    expect(await storedEndpoints(OWNER_KEY)).toBeNull();
  });

  it("does not prune on 403 and writes nothing", async () => {
    const family = await seedFamily();
    await seedSubs(family, OWNER_KEY, [pushEntry(fcmEndpoint("owner"))]);
    respond = () => 403;
    const ops = watchKvOps(kv);

    await createBorrow(family);
    await settleBackground();

    expect(await storedEndpoints(OWNER_KEY)).toEqual([fcmEndpoint("owner")]);
    expect(ops.writeTrail().filter((e) => e.includes(OWNER_KEY))).toEqual([]);
  });

  it("re-stamps a delivered subscription older than 7 days, and leaves one within 7 days unwritten", async () => {
    const family = await seedFamily();
    const now = Date.now();
    const old = pushEntry(
      fcmEndpoint("old"),
      new Date(now - 8 * DAY_MS).toISOString(),
    );
    await seedSubs(family, OWNER_KEY, [old]);
    await seedSubs(family, BORROWER_KEY, [
      pushEntry(fcmEndpoint("fresh"), new Date(now - 6 * DAY_MS).toISOString()),
    ]);
    const { data } = await createBorrow(family);
    await settleBackground();
    const ops = watchKvOps(kv);

    const raw = JSON.parse((await kv.get(OWNER_KEY)) as string) as {
      subscriptions: PushSubscriptionEntry[];
    };
    expect(Date.parse(raw.subscriptions[0].refreshedAt)).toBeGreaterThanOrEqual(
      now,
    );
    expect(raw.subscriptions[0].createdAt).toBe(old.createdAt);

    await patch(data.requestId, BorrowStatus.LENT, family.ownerToken);
    await settleBackground();

    expect(calls.map((c) => c.url)).toContain(fcmEndpoint("fresh"));
    expect(ops.writeTrail().filter((e) => e.includes(BORROWER_KEY))).toEqual(
      [],
    );
  });
});

describe("borrow events — a subscription follows the login that registered it", () => {
  const PHONE = fcmEndpoint("phone");

  it("stops at a PIN save on another device, and resumes once the device registers with a new login", async () => {
    const family = await seedFamily();
    await registerDevice(OWNER, family.ownerToken, PHONE);

    const saved = await dataOf(
      await send("PUT", `/api/user/${OWNER}/verify`, {
        body: { method: "pin", secret: "482913" },
        token: family.ownerToken,
      }),
      200,
    );
    expect(await tokenOwner(kv, family.ownerToken)).toBeNull();
    await createBorrow(family);
    await settleBackground();

    expect(deliveriesTo(PHONE)).toBe(0);
    expect(await storedEndpoints(OWNER_KEY)).toEqual([PHONE]);

    await registerDevice(OWNER, saved.authToken, PHONE);
    await createBorrow(family, true, "book-push-2");
    await settleBackground();

    expect(calls.map((c) => c.url)).toEqual([PHONE]);
    expect(await typesSentTo(PHONE)).toEqual([{ type: "borrow-request" }]);
  });

  it("stops for a borrower who left and rejoined, whose old login is gone", async () => {
    const family = await seedFamily();
    await registerDevice(BORROWER, family.borrowerToken, PHONE);

    const left = await send(
      "DELETE",
      `/api/family/${family.familyId}/member/${BORROWER}`,
      { token: family.borrowerToken },
    );
    expect(left.status).toBe(200);
    const again = { ...family, borrowerToken: await login(family, BORROWER) };
    expect(await tokenOwner(kv, family.borrowerToken)).toBeNull();
    const { data } = await createBorrow(again);
    const lent = await patch(
      data.requestId,
      BorrowStatus.LENT,
      family.ownerToken,
    );
    await settleBackground();

    expect(lent.status).toBe(200);
    expect(deliveriesTo(PHONE)).toBe(0);
    expect(await storedEndpoints(BORROWER_KEY)).toEqual([PHONE]);
  });

  it("stops once five newer logins pushed the registering one off the account's list", async () => {
    const family = await seedFamily();
    await registerDevice(OWNER, family.ownerToken, PHONE);

    for (let i = 0; i < 4; i++) await login(family, OWNER);
    await createBorrow(family);
    await settleBackground();
    // Four newer logins still leave it listed: the fifth is what stops it.
    expect(deliveriesTo(PHONE)).toBe(1);

    await login(family, OWNER);
    expect(await tokenOwner(kv, family.ownerToken)).toBeNull();
    await createBorrow(family, true, "book-push-2");
    await settleBackground();

    expect(deliveriesTo(PHONE)).toBe(1);
  });

  it("sends once, with the event type, while the registering login is still valid", async () => {
    const family = await seedFamily();
    await registerDevice(OWNER, family.ownerToken, PHONE);
    await registerDevice(BORROWER, family.borrowerToken, fcmEndpoint("tablet"));

    const { data } = await createBorrow(family);
    await settleBackground();
    expect(calls.map((c) => c.url)).toEqual([PHONE]);
    expect(await typesSentTo(PHONE)).toEqual([{ type: "borrow-request" }]);

    await patch(data.requestId, BorrowStatus.LENT, family.ownerToken);
    await settleBackground();
    expect(calls.map((c) => c.url)).toEqual([PHONE, fcmEndpoint("tablet")]);
    expect(await typesSentTo(fcmEndpoint("tablet"))).toEqual([
      { type: "borrow-lent" },
    ]);
  });

  it("stops when the operator deletes the login's token: key by hand", async () => {
    const family = await seedFamily();
    await registerDevice(OWNER, family.ownerToken, PHONE);
    await kv.delete(await authTokenKey(family.ownerToken));

    await createBorrow(family);
    await settleBackground();

    expect(calls).toEqual([]);
    expect(await storedEndpoints(OWNER_KEY)).toEqual([PHONE]);
  });
});

describe("borrow events — push off and the logs", () => {
  it("without VAPID keys, touches no push: key and sends nothing on create or PATCH", async () => {
    const family = await seedFamily(false);
    await seedSubs(family, OWNER_KEY, [pushEntry(fcmEndpoint("owner"))]);
    await seedSubs(family, BORROWER_KEY, [pushEntry(fcmEndpoint("borrower"))]);
    const ops = watchKvOps(kv);

    const { data } = await createBorrow(family, false);
    await patch(data.requestId, BorrowStatus.LENT, family.ownerToken, false);
    await settleBackground();

    const touched = [...ops.getKeys(), ...ops.writeTrail()];
    expect(touched.some((k) => k.includes("push:"))).toBe(false);
    // Positive companion: the watcher did see the borrow index.
    expect(ops.getKeys()).toContain(kvKeys.borrowsByFamily(family.familyId));
    expect(calls).toEqual([]);
  });

  it("logs failures with hosts and counts only — never an endpoint, never an id", async () => {
    const family = await seedFamily();
    const apple = "https://web.push.apple.com/secret-device-path";
    await seedSubs(family, OWNER_KEY, [
      pushEntry(fcmEndpoint("secret-device")),
      pushEntry(apple),
    ]);
    respond = (url) => new TypeError(`connect failed ${url}`);

    await createBorrow(family);
    await settleBackground();

    expect(consoleWarn).toHaveBeenCalledWith("PUSH_NOTIFY_PARTIAL_FAILURE", {
      failed: 2,
      hosts: ["fcm.googleapis.com", "web.push.apple.com"],
    });
    const logged = JSON.stringify([
      ...consoleWarn.mock.calls,
      ...consoleError.mock.calls,
    ]);
    expect(logged).not.toContain("secret-device");
    expect(logged).not.toContain(OWNER);
    expect(logged).not.toContain(family.familyId);
  });
});
