import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import app from "../../src/index";
import {
  BoolFlag,
  BorrowStatus,
  BORROW_HISTORY_KEEP,
  BORROW_MAX_PENDING_PER_BORROWER,
  kvKeys,
  type BorrowPointer,
  type BorrowRequest,
  type FamilyRecord,
} from "../../src/kv/schema";
import { hashAuthToken } from "../../src/utils/crypto";
import { authTokenKey, seedAuthToken } from "../helpers/auth";
import { OUTSIDER, USER1, USER2, USER3, USER4 } from "../helpers/ids";
import { failFirstWriteTo, watchKvOps } from "../helpers/kvOps";
import { createMockKV } from "../helpers/mockKv";
import {
  createExecutionCtx,
  decryptPushJson,
  fcmEndpoint,
  pushEntry,
  stubPushFetch,
  vapidEnv,
} from "../helpers/push";
import {
  createRateLimitBindings,
  type RateLimitBindingStubs,
} from "../helpers/rateLimitBindings";

/**
 * POST /api/family/:id/borrow/batch, through the full app
 * (`src/routes/borrowBatch.ts`). The per-item rules are covered one by one in
 * tests/unit/borrowCreate.test.ts, the KV bill in
 * tests/integration/budget/borrow-batch-budget.test.ts.
 *
 * THE FAMILY. USER1 is the caller. USER2 and USER3 can lend, USER4 has lending
 * switched off. A real family has at most two members; the record is seeded
 * directly so one batch can meet several owners.
 *
 * PRODUCTION-SHAPED REQUESTS. No DEV_MODE, all four Rate Limiting bindings
 * stubbed, so "was the caller charged?" is read off the binding call log
 * (`userCharges`). `threePerMinute` stands in for the platform's own count.
 *
 * "NOTHING WRITTEN" is `writeTrail()` being empty, watched after seeding. The
 * accepted-batch case is its positive companion: there the trail is not empty.
 *
 * BACKGROUND WORK. `send` passes an ExecutionContext stub and `settle()` awaits
 * what the handler gave to `waitUntil`, before a case looks at a delivery or at
 * `borrowedbooks:`.
 *
 * NO GHOST AFTER A FAILED WRITE. When a pointer write fails the index must stay
 * as it was: a listed PENDING record without a pointer can be answered by nobody
 * and blocks the book for good (.claude/rules/backend.md → KV Key Patterns).
 */

const FAMILY_ID = "abcd-1234";
const SINGLE_PATH = `/api/family/${FAMILY_ID}/borrow`;
const BATCH_PATH = `${SINGLE_PATH}/batch`;
const COVER = "https://cdn.readmoo.com/cover/batch.jpg";
const SEEDED_AT = "2026-03-01T12:00:00.000Z";
const CHARGE = {
  name: "RATE_LIMIT_3_PER_MIN",
  key: `ratelimit:user:borrow-batch:${USER1}`,
};
const ITEMS_ERROR = {
  code: "INVALID_FIELDS",
  message: "items must be an array of 1 to 20 borrow items",
};

interface Rejection {
  bookId: string;
  ownerId: string;
  code: string;
}
interface BatchData {
  created: BorrowRequest[];
  rejected: Rejection[];
}
interface ErrorBody {
  error: { code: string; message: string };
}

let kv: KVNamespace;
let token: string;
let stubs: RateLimitBindingStubs;

function book(bookId: string, ownerId = USER2) {
  return {
    bookId,
    bookTitle: `Title ${bookId}`,
    bookAuthor: "Author",
    bookCoverUrl: COVER,
    ownerId,
  };
}

const books = (count: number, ownerId = USER2) =>
  Array.from({ length: count }, (_, i) => book(`book-${i}`, ownerId));

function record(
  requestId: string,
  overrides: Partial<BorrowRequest> = {},
): BorrowRequest {
  return {
    ...book(requestId),
    requestId,
    familyId: FAMILY_ID,
    borrowerId: USER1,
    borrowerName: "Alice",
    status: BorrowStatus.PENDING,
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    ...overrides,
  };
}

async function seedFamily(callerCanLend = BoolFlag.TRUE): Promise<void> {
  const family: FamilyRecord = {
    familyId: FAMILY_ID,
    ownerId: USER1,
    members: [
      { userId: USER1, displayName: "Alice", canLend: callerCanLend },
      { userId: USER2, displayName: "Bob", canLend: BoolFlag.TRUE },
      { userId: USER3, displayName: "Carol", canLend: BoolFlag.TRUE },
      { userId: USER4, displayName: "Dave", canLend: BoolFlag.FALSE },
    ],
    maxMembers: 4,
    createdAt: SEEDED_AT,
  };
  await kv.put(kvKeys.family(FAMILY_ID), JSON.stringify(family));
  for (const { userId } of family.members) {
    await kv.put(kvKeys.member(userId), FAMILY_ID);
  }
}

const seedIndex = (records: BorrowRequest[]) =>
  kv.put(kvKeys.borrowsByFamily(FAMILY_ID), JSON.stringify(records));

const readIndex = async (): Promise<BorrowRequest[]> =>
  (await kv.get<BorrowRequest[]>(kvKeys.borrowsByFamily(FAMILY_ID), "json")) ??
  [];

interface SendOptions {
  bearer?: string | null;
  path?: string;
  /** Sent as is instead of `JSON.stringify(body)`. */
  rawBody?: string;
  vapid?: boolean;
}

/** One production-shaped request. See the header → "PRODUCTION-SHAPED REQUESTS". */
async function send(body: unknown, opts: SendOptions = {}) {
  const { bearer = token, path = BATCH_PATH, rawBody, vapid } = opts;
  const { ctx, waited, settle } = createExecutionCtx();
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "cf-connecting-ip": "10.0.0.20",
  };
  if (bearer !== null) headers.Authorization = `Bearer ${bearer}`;
  const res = await app.request(
    path,
    { method: "POST", headers, body: rawBody ?? JSON.stringify(body) },
    { KV: kv, ...stubs.bindings, ...(vapid ? vapidEnv() : {}) },
    ctx,
  );
  return { res, waited, settle };
}

const sendItems = (items: unknown, opts?: SendOptions) => send({ items }, opts);

async function dataOf(res: Response): Promise<BatchData> {
  expect(res.status).toBe(200);
  return ((await res.json()) as { data: BatchData }).data;
}

async function expectError(
  res: Response,
  status: number,
  code: string,
): Promise<void> {
  expect(res.status).toBe(status);
  expect(((await res.json()) as ErrorBody).error.code).toBe(code);
}

/** Every per-user charge this test made, whatever its scope. */
const userCharges = () =>
  stubs.calls.filter((call) => call.key.startsWith("ratelimit:user:"));

/** Bindings that refuse a per-user key after three calls. */
function threePerMinute(): RateLimitBindingStubs {
  const seen = new Map<string, number>();
  return createRateLimitBindings((name, key) => {
    if (name !== "RATE_LIMIT_3_PER_MIN") return true;
    const count = (seen.get(key) ?? 0) + 1;
    seen.set(key, count);
    return count <= 3;
  });
}

beforeEach(async () => {
  kv = createMockKV();
  stubs = createRateLimitBindings();
  await seedFamily();
  token = await seedAuthToken(kv, USER1);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("borrow batch — accepted items", () => {
  it("creates three requests: 200, three index records after the existing one, three pointers", async () => {
    const existing = record("held", { borrowerId: USER3 });
    await seedIndex([existing]);
    const ops = watchKvOps(kv);

    const { res } = await sendItems([book("a"), book("b"), book("c", USER3)]);

    const { created, rejected } = await dataOf(res);
    expect(rejected).toEqual([]);
    expect(created).toEqual(
      [book("a"), book("b"), book("c", USER3)].map((fields) => ({
        ...fields,
        requestId: expect.any(String),
        familyId: FAMILY_ID,
        borrowerId: USER1,
        borrowerName: "Alice",
        status: BorrowStatus.PENDING,
        createdAt: expect.any(String),
        updatedAt: expect.any(String),
      })),
    );
    expect(new Set(created.map((r) => r.requestId)).size).toBe(3);
    expect(ops.writeTrail()).toHaveLength(4);

    expect(await readIndex()).toEqual([existing, ...created]);
    for (const { requestId } of created) {
      expect(
        await kv.get<BorrowPointer>(kvKeys.borrow(requestId), "json"),
      ).toEqual({ familyId: FAMILY_ID });
    }
  });

  it("accepts the largest batch, 20 books", async () => {
    const { res } = await sendItems(books(20));

    const { created, rejected } = await dataOf(res);
    expect(created).toHaveLength(20);
    expect(rejected).toEqual([]);
    expect(await readIndex()).toHaveLength(20);
  });

  it("creates requests the owner can answer through PATCH", async () => {
    const { created } = await dataOf((await sendItems(books(2))).res);
    const ownerToken = await seedAuthToken(kv, USER2);

    const res = await app.request(
      `/api/borrow/${created[1].requestId}`,
      {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${ownerToken}`,
        },
        body: JSON.stringify({ status: BorrowStatus.LENT }),
      },
      { KV: kv, ...stubs.bindings },
    );

    expect(res.status).toBe(200);
    expect((await readIndex()).map((r) => r.status)).toEqual([
      BorrowStatus.PENDING,
      BorrowStatus.LENT,
    ]);
  });

  it("keeps a loan the history trim drops in the borrower's lasting list", async () => {
    // The lasting list takes real Readmoo ids only (12 to 32 digits).
    const finishedId = (i: number) => String(210439468000100 + i);
    const finished = Array.from({ length: BORROW_HISTORY_KEEP + 1 }, (_, i) =>
      record(finishedId(i), {
        status: BorrowStatus.RETURNED,
        updatedAt: new Date(Date.parse(SEEDED_AT) + i * 1000).toISOString(),
      }),
    );
    await seedIndex(finished);

    const { res, settle } = await sendItems([book("a")]);
    await dataOf(res);
    await settle();

    const kept = (await readIndex()).map((r) => r.bookId);
    expect(kept).toHaveLength(BORROW_HISTORY_KEEP + 1);
    expect(kept).not.toContain(finishedId(0));
    expect(await kv.get(kvKeys.borrowedBooks(USER1), "json")).toEqual({
      bookIds: [finishedId(0)],
    });
  });
});

describe("borrow batch — rejected items", () => {
  it("creates what it can and returns each other item with its reason, in order", async () => {
    await seedIndex([record("held")]);

    const { res } = await sendItems([
      book("a"),
      book("own", USER1),
      book("gone", OUTSIDER),
      book("off", USER4),
      book("held"),
      book("a", USER3),
      book("b", USER3),
    ]);

    const { created, rejected } = await dataOf(res);
    expect(created.map((r) => [r.bookId, r.ownerId])).toEqual([
      ["a", USER2],
      ["b", USER3],
    ]);
    expect(rejected).toEqual([
      { bookId: "own", ownerId: USER1, code: "INVALID_OWNER_SELF" },
      { bookId: "gone", ownerId: OUTSIDER, code: "INVALID_OWNER" },
      { bookId: "off", ownerId: USER4, code: "LENDING_DISABLED" },
      { bookId: "held", ownerId: USER2, code: "DUPLICATE_REQUEST" },
      { bookId: "a", ownerId: USER3, code: "DUPLICATE_REQUEST" },
    ]);
    expect((await readIndex()).map((r) => r.bookId)).toEqual([
      "held",
      "a",
      "b",
    ]);
  });

  it("rejects the items of a listed owner whose pointer names no family", async () => {
    await kv.delete(kvKeys.member(USER2));

    const { res } = await sendItems([book("a"), book("b", USER3)]);

    const { created, rejected } = await dataOf(res);
    expect(created.map((r) => r.bookId)).toEqual(["b"]);
    expect(rejected).toEqual([
      { bookId: "a", ownerId: USER2, code: "INVALID_OWNER" },
    ]);
  });

  it("stops at the PENDING cap, counting the caller's existing requests", async () => {
    await seedIndex(
      Array.from({ length: BORROW_MAX_PENDING_PER_BORROWER - 2 }, (_, i) =>
        record(`held-${i}`),
      ),
    );

    const { res } = await sendItems(books(4));

    const { created, rejected } = await dataOf(res);
    expect(created.map((r) => r.bookId)).toEqual(["book-0", "book-1"]);
    expect(rejected.map((r) => [r.bookId, r.code])).toEqual([
      ["book-2", "TOO_MANY_PENDING_REQUESTS"],
      ["book-3", "TOO_MANY_PENDING_REQUESTS"],
    ]);
    expect(await readIndex()).toHaveLength(BORROW_MAX_PENDING_PER_BORROWER);
  });

  it("writes nothing and starts no background work when every item is rejected", async () => {
    await seedIndex([record("held")]);
    const ops = watchKvOps(kv);

    const { res, waited } = await sendItems([book("held"), book("own", USER1)]);

    const { created, rejected } = await dataOf(res);
    expect(created).toEqual([]);
    expect(rejected.map((r) => r.code)).toEqual([
      "DUPLICATE_REQUEST",
      "INVALID_OWNER_SELF",
    ]);
    expect(ops.writeTrail()).toEqual([]);
    expect(waited).toEqual([]);
    // The membership check only: with nothing written there is nothing to re-check.
    expect(
      ops.getKeys().filter((key) => key === kvKeys.member(USER1)),
    ).toHaveLength(1);
  });
});

describe("borrow batch — malformed requests are refused whole and not charged", () => {
  afterEach(() => {
    expect(userCharges()).toEqual([]);
  });

  it.each([
    { label: "an empty items array", body: { items: [] } },
    { label: "21 items", body: { items: books(21) } },
    { label: "items that is an object", body: { items: { 0: book("a") } } },
    { label: "items that is a string", body: { items: "book" } },
    { label: "no items", body: {} },
    { label: "a bare array", body: [book("a")] },
    { label: "null", body: null },
  ])("answers 400 INVALID_FIELDS for $label", async ({ body }) => {
    const ops = watchKvOps(kv);
    const { res } = await send(body);

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: ITEMS_ERROR });
    expect(ops.writeTrail()).toEqual([]);
  });

  it("answers 400 INVALID_JSON for a body that is not JSON", async () => {
    const { res } = await send(null, { rawBody: "{ items: " });
    await expectError(res, 400, "INVALID_JSON");
  });

  it.each([
    { code: "MISSING_FIELDS", bad: null },
    { code: "MISSING_FIELDS", bad: { ...book("x"), bookTitle: "" } },
    { code: "INVALID_FIELDS", bad: { ...book("x"), bookId: 7 } },
    { code: "INVALID_USER_ID", bad: book("x", "bob") },
    {
      code: "INVALID_COVER_URL",
      bad: { ...book("x"), bookCoverUrl: "https://evil.example/c.jpg" },
    },
  ])(
    "refuses the whole batch with $code when one item is malformed, like the single-book route",
    async ({ code, bad }) => {
      const ops = watchKvOps(kv);
      const batch = await sendItems([book("a"), bad, book("b")]);
      const single = await send(bad, { path: SINGLE_PATH });

      expect(batch.res.status).toBe(400);
      const error = (await batch.res.json()) as ErrorBody;
      expect(error.error.code).toBe(code);
      expect(single.res.status).toBe(400);
      expect(await single.res.json()).toEqual(error);
      expect(ops.writeTrail()).toEqual([]);
    },
  );

  it("answers with the first malformed item's code when several are malformed", async () => {
    const { res } = await sendItems([
      book("a"),
      book("x", "bob"),
      { ...book("y"), bookId: 7 },
    ]);
    await expectError(res, 400, "INVALID_USER_ID");
  });
});

describe("borrow batch — who may call it", () => {
  it("answers 401 without a token, before looking at the body", async () => {
    const { res } = await send(null, { bearer: null, rawBody: "not json" });
    await expectError(res, 401, "UNAUTHORIZED");
  });

  it("answers 404 FAMILY_NOT_FOUND for an unknown family", async () => {
    const { res } = await sendItems([book("a")], {
      path: "/api/family/zzzz-9999/borrow/batch",
    });
    await expectError(res, 404, "FAMILY_NOT_FOUND");
  });

  it("answers 403 NOT_FAMILY_MEMBER to an outsider and writes nothing", async () => {
    const outsider = await seedAuthToken(kv, OUTSIDER);
    const ops = watchKvOps(kv);

    const { res } = await sendItems([book("a")], { bearer: outsider });

    await expectError(res, 403, "NOT_FAMILY_MEMBER");
    expect(ops.writeTrail()).toEqual([]);
  });

  it("answers 403 NOT_FAMILY_MEMBER to a listed caller whose pointer is gone", async () => {
    await kv.delete(kvKeys.member(USER1));
    const { res } = await sendItems([book("a")]);
    await expectError(res, 403, "NOT_FAMILY_MEMBER");
  });

  it("answers 403 LENDING_DISABLED when the caller's own switch is off", async () => {
    await seedFamily(BoolFlag.FALSE);
    const ops = watchKvOps(kv);

    const { res } = await sendItems([book("a")]);

    await expectError(res, 403, "LENDING_DISABLED");
    expect(ops.writeTrail()).toEqual([]);
  });
});

describe("borrow batch — rate limit", () => {
  it("charges one well-formed batch once, to the caller, whatever its size", async () => {
    await dataOf((await sendItems(books(5))).res);
    expect(userCharges()).toEqual([CHARGE]);
  });

  it("answers 429 to the fourth batch within a minute, before reading the family", async () => {
    stubs = threePerMinute();
    for (const id of ["a", "b", "c"]) {
      await dataOf((await sendItems([book(id)])).res);
    }
    const ops = watchKvOps(kv);

    const { res } = await sendItems([book("d")]);

    await expectError(res, 429, "RATE_LIMITED");
    expect(ops.getKeys()).toEqual([
      await authTokenKey(token),
      kvKeys.accountDeleting(USER1),
    ]);
    expect(ops.writeTrail()).toEqual([]);
  });

  it("keeps its count apart from the single-book route's", async () => {
    stubs = threePerMinute();
    for (const id of ["a", "b", "c"]) {
      await dataOf((await sendItems([book(id)])).res);
    }

    const { res } = await send(book("d"), { path: SINGLE_PATH });

    expect(res.status).toBe(201);
    expect(userCharges()).toEqual([
      CHARGE,
      CHARGE,
      CHARGE,
      {
        name: "RATE_LIMIT_10_PER_MIN",
        key: `ratelimit:user:borrow-create:${USER1}`,
      },
    ]);
  });
});

describe("borrow batch — notifications", () => {
  /** One deliverable subscription for `userId`, at `fcmEndpoint(name)`. */
  async function subscribe(userId: string, name: string): Promise<void> {
    const tokenHash = await hashAuthToken(await seedAuthToken(kv, userId));
    await kv.put(
      kvKeys.pushSubscriptions(userId),
      JSON.stringify({
        subscriptions: [pushEntry(fcmEndpoint(name), undefined, { tokenHash })],
      }),
    );
  }

  it("notifies each owner once however many books, and not an owner whose items were all rejected", async () => {
    await subscribe(USER2, "bob");
    await subscribe(USER3, "carol");
    await subscribe(USER4, "dave");
    const calls = stubPushFetch();

    const { res, settle } = await sendItems(
      [
        book("a"),
        book("b"),
        book("c"),
        book("d", USER3),
        book("e", USER3),
        book("off", USER4),
      ],
      { vapid: true },
    );
    expect((await dataOf(res)).created).toHaveLength(5);
    await settle();

    expect(calls.map((c) => c.url).sort()).toEqual([
      fcmEndpoint("bob"),
      fcmEndpoint("carol"),
    ]);
    for (const { init } of calls) {
      expect(await decryptPushJson(init.body as Uint8Array)).toEqual({
        type: "borrow-request",
      });
    }
  });

  it("answers the same 200 when the push service is down", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    await subscribe(USER2, "bob");
    const calls = stubPushFetch(() => new Error("push down"));

    const { res, settle } = await sendItems(books(2), { vapid: true });
    const { created } = await dataOf(res);
    await settle();

    expect(created).toHaveLength(2);
    expect(calls).toHaveLength(1);
    expect(await readIndex()).toEqual(created);
  });
});

describe("borrow batch — a failed write", () => {
  // See the header → "NO GHOST AFTER A FAILED WRITE".
  it("leaves the index untouched when a pointer write fails, and a retry succeeds", async () => {
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
    const existing = record("held");
    await seedIndex([existing]);
    failFirstWriteTo(kv, "put", (key) => key.startsWith("borrow:"));

    const failed = await sendItems(books(3));

    expect(failed.res.status).toBe(500);
    expect(await readIndex()).toEqual([existing]);
    // The failure is logged, without a familyId or a userId.
    const logged = JSON.stringify(errorLog.mock.calls);
    expect(logged).toContain("Unhandled error:");
    for (const id of [FAMILY_ID, USER1, USER2]) {
      expect(logged).not.toContain(id);
    }

    const { created } = await dataOf((await sendItems(books(3))).res);
    expect(await readIndex()).toEqual([existing, ...created]);
  });
});
