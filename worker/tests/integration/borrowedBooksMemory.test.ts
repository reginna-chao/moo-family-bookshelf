import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import app from "../../src/index";
import { createMockKV } from "../helpers/mockKv";
import { failFirstWriteTo, holdNextWrite, watchKvOps } from "../helpers/kvOps";
import { createExecutionCtx } from "../helpers/push";
import { seedAuthToken } from "../helpers/auth";
import { ALICE, BOB, CHARLIE } from "../helpers/ids";
import {
  BoolFlag,
  BORROW_HISTORY_KEEP,
  BorrowStatus,
  kvKeys,
  type BorrowPointer,
  type BorrowRequest,
  type FamilyRecord,
} from "../../src/kv/schema";

/**
 * How `borrowedbooks:{userId}` gets written, through the HTTP handlers. The pure
 * rules and `rememberLoans` itself are `tests/unit/borrowedBooks.test.ts`; reading
 * the list is `borrowed-books.test.ts`.
 *
 * THE PROMISE. A book lent to an account stays on its list after the borrow record
 * is gone. A record leaves the index in four ways, and each has a case: the
 * 50-record trim (create and PATCH), the leaver's purge (kick and self-leave), the
 * dissolve (both leave branches), and an account deletion's settlement (for the
 * members who stay). PATCH to LENT also adds every older loan of that borrower.
 *
 * WHICH TRIMMED RECORDS COUNT. The trim only evicts terminal records, so of the
 * trimmed ones only RETURNED is ever a loan; LENT is never trimmed.
 *
 * THE POINTER RACE (guard cases). `rememberLoans` writes only while
 * `member:{userId}` names the family, and a removal goes on to delete that
 * pointer. The mock is instantly consistent, so a badly ordered read can still
 * win by a few microtasks; `holdFirstRead` makes the loser deterministic: the
 * background task's `borrowedbooks:` read is parked until the whole removal has
 * answered. The pointer must have been read by then, so a list read put in front
 * of it, or a hand-over moved behind the revoke, loses the loans and turns these
 * red. "Survive a failing member-list put" pins the other edge: the settlement has
 * already purged the index, so a retry could not hand the records over again.
 *
 * FIXTURES. ALICE owns the family; `record(index)` is BOB borrowing ALICE's book
 * `bookIdAt(index)`, a real-shaped 15-digit id, with timestamps that grow with
 * `index`. Every request gets an ExecutionContext stub; `send` returns before the
 * background work settles and `settle()` awaits it. DEV_MODE is on: rate limits
 * are not under test.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

const FAMILY_ID = "abcd-1234";
const INDEX_KEY = kvKeys.borrowsByFamily(FAMILY_ID);
const BOB_LIST = kvKeys.borrowedBooks(BOB);
const BASE_MS = Date.parse("2026-03-01T12:00:00.000Z");

let kv: KVNamespace;
let consoleError: ReturnType<typeof vi.spyOn>;
let settles: (() => Promise<void>)[];

function send(
  method: string,
  path: string,
  opts: { token?: string; body?: unknown } = {},
): Promise<Response> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (opts.token) headers["Authorization"] = `Bearer ${opts.token}`;
  const init: RequestInit = { method, headers };
  if (opts.body !== undefined) init.body = JSON.stringify(opts.body);
  const { ctx, settle } = createExecutionCtx();
  settles.push(settle);
  return Promise.resolve(
    app.request(path, init, { KV: kv, DEV_MODE: "1" }, ctx),
  );
}

/** Await every background task handed over so far. */
async function settle(): Promise<void> {
  await Promise.all(settles.map((run) => run()));
}

async function dataOf(res: Response, status: number): Promise<Json> {
  expect(res.status).toBe(status);
  return ((await res.json()) as Json).data;
}

function bookIdAt(index: number): string {
  return `2104394680${String(index).padStart(5, "0")}`;
}

function requestIdAt(index: number): string {
  return `aaaaaaaa-bbbb-4ccc-8ddd-${String(index).padStart(12, "0")}`;
}

/** BOB borrows ALICE's book. See the header → "FIXTURES". */
function record(
  index: number,
  status: BorrowStatus,
  overrides: Partial<BorrowRequest> = {},
): BorrowRequest {
  const at = new Date(BASE_MS + index * 1000).toISOString();
  return {
    requestId: requestIdAt(index),
    familyId: FAMILY_ID,
    borrowerId: BOB,
    borrowerName: "Bob",
    ownerId: ALICE,
    bookId: bookIdAt(index),
    bookTitle: `Book ${index}`,
    bookAuthor: "Author",
    bookCoverUrl: "",
    status,
    createdAt: at,
    updatedAt: at,
    ...overrides,
  };
}

/** `count` finished loans, oldest first. */
function returned(
  count: number,
  overrides: Partial<BorrowRequest> = {},
): BorrowRequest[] {
  return Array.from({ length: count }, (_, i) =>
    record(i, BorrowStatus.RETURNED, overrides),
  );
}

/** ALICE as the BORROWER of a book of BOB's. */
const ALICE_BORROWS = { borrowerId: ALICE, ownerId: BOB };

async function seedFamily(
  members: string[] = [ALICE, BOB],
  ownerId = ALICE,
): Promise<void> {
  const family: FamilyRecord = {
    familyId: FAMILY_ID,
    ownerId,
    members: members.map((userId) => ({
      userId,
      displayName: "Member",
      canLend: BoolFlag.TRUE,
    })),
    maxMembers: 3,
    createdAt: new Date(BASE_MS).toISOString(),
  };
  await kv.put(kvKeys.family(FAMILY_ID), JSON.stringify(family));
  for (const userId of members) await kv.put(kvKeys.member(userId), FAMILY_ID);
}

/** Seed the index; `legacy` stores `string[]` + a full record per `borrow:{id}`. */
async function seedIndex(
  records: BorrowRequest[],
  shape: "new" | "legacy" = "new",
): Promise<void> {
  const pointer: BorrowPointer = { familyId: FAMILY_ID };
  for (const r of records) {
    await kv.put(
      kvKeys.borrow(r.requestId),
      JSON.stringify(shape === "new" ? pointer : r),
    );
  }
  await kv.put(
    INDEX_KEY,
    JSON.stringify(shape === "new" ? records : records.map((r) => r.requestId)),
  );
}

function patchStatus(index: number, status: BorrowStatus, token: string) {
  return send("PATCH", `/api/borrow/${requestIdAt(index)}`, {
    token,
    body: { status },
  });
}

function removeBob(token: string): Promise<Response> {
  return send("DELETE", `/api/family/${FAMILY_ID}/member/${BOB}`, { token });
}

/** The stored ids, or `null` when the account has no list at all. */
async function remembered(userId: string): Promise<string[] | null> {
  const list = await kv.get<{ bookIds: string[] }>(
    kvKeys.borrowedBooks(userId),
    "json",
  );
  return list?.bookIds ?? null;
}

async function indexIds(): Promise<string[] | null> {
  const stored = await kv.get<BorrowRequest[]>(INDEX_KEY, "json");
  return stored?.map((r) => r.requestId) ?? null;
}

/** Park the FIRST `get` of `key` until `release()`. See the header → "THE POINTER RACE". */
function holdFirstRead(key: string): { release: () => void } {
  let release = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  const real = (kv.get as (...args: unknown[]) => unknown).bind(kv);
  let held = false;
  vi.spyOn(kv, "get").mockImplementation((async (...args: unknown[]) => {
    if (!held && args[0] === key) {
      held = true;
      await released;
    }
    return real(...args);
  }) as never);
  return { release: () => release() };
}

/** Reject every `put` of `key` with a workerd-shaped error naming the key and a book id. */
function failPutsOf(key: string): void {
  const real = (kv.put as (...args: unknown[]) => Promise<void>).bind(kv);
  vi.spyOn(kv, "put").mockImplementation(((...args: unknown[]) =>
    args[0] === key
      ? Promise.reject(
          new Error(`KV PUT failed: 503 Unavailable ${key} ${bookIdAt(0)}`),
        )
      : real(...args)) as never);
}

/** The one log line of a failed background write: exact, so no id can hide in it. */
const WRITE_FAILED_LOG = [
  "BORROWED_BOOKS_WRITE_FAILED",
  { err: { name: "Error", kvOp: "PUT", kvStatus: 503 } },
];

beforeEach(() => {
  kv = createMockKV();
  settles = [];
  consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(async () => {
  await settle();
  vi.restoreAllMocks();
});

describe("PATCH /api/borrow/:requestId", () => {
  it("remembers the lent book for the borrower and nothing for the lender", async () => {
    await seedFamily();
    await seedIndex([record(0, BorrowStatus.PENDING)]);
    const token = await seedAuthToken(kv, ALICE);

    expect((await patchStatus(0, BorrowStatus.LENT, token)).status).toBe(200);
    await settle();

    expect(await remembered(BOB)).toEqual([bookIdAt(0)]);
    expect(await remembered(ALICE)).toBeNull();
  });

  it("backfills that borrower's older loans on a lend, and no one else's", async () => {
    await seedFamily([ALICE, BOB, CHARLIE]);
    await seedIndex([
      record(0, BorrowStatus.RETURNED),
      record(1, BorrowStatus.LENT),
      record(2, BorrowStatus.REJECTED),
      record(3, BorrowStatus.CANCELLED),
      record(4, BorrowStatus.PENDING),
      record(5, BorrowStatus.PENDING),
      record(6, BorrowStatus.LENT, { borrowerId: CHARLIE }),
      record(7, BorrowStatus.RETURNED, ALICE_BORROWS),
    ]);
    const token = await seedAuthToken(kv, ALICE);

    expect((await patchStatus(5, BorrowStatus.LENT, token)).status).toBe(200);
    await settle();

    expect(await remembered(BOB)).toEqual([0, 1, 5].map(bookIdAt));
    expect(await remembered(CHARLIE)).toBeNull();
    expect(await remembered(ALICE)).toBeNull();
  });

  it.each([
    { label: "REJECTED", status: BorrowStatus.REJECTED, caller: ALICE },
    { label: "CANCELLED", status: BorrowStatus.CANCELLED, caller: BOB },
  ])("remembers nothing when it answers $label", async ({ status, caller }) => {
    await seedFamily();
    await seedIndex([record(0, BorrowStatus.PENDING)]);
    const token = await seedAuthToken(kv, caller);

    expect((await patchStatus(0, status, token)).status).toBe(200);
    await settle();

    expect(await remembered(BOB)).toBeNull();
    expect(await remembered(ALICE)).toBeNull();
  });

  it.each([
    { label: "RETURNED", oldest: BorrowStatus.RETURNED, kept: [bookIdAt(0)] },
    { label: "REJECTED", oldest: BorrowStatus.REJECTED, kept: null },
    { label: "CANCELLED", oldest: BorrowStatus.CANCELLED, kept: null },
  ])(
    "when a return pushes out the oldest record, $label, remembers $kept",
    async ({ oldest, kept }) => {
      await seedFamily();
      const history = returned(BORROW_HISTORY_KEEP);
      history[0] = record(0, oldest);
      const last = BORROW_HISTORY_KEEP;
      await seedIndex([...history, record(last, BorrowStatus.LENT)]);
      const token = await seedAuthToken(kv, ALICE);

      const res = await patchStatus(last, BorrowStatus.RETURNED, token);
      expect(res.status).toBe(200);
      await settle();

      expect(await indexIds()).not.toContain(requestIdAt(0));
      expect(await indexIds()).toHaveLength(BORROW_HISTORY_KEEP);
      expect(await remembered(BOB)).toEqual(kept);
    },
  );
});

describe("POST /api/family/:id/borrow", () => {
  function borrow(token: string): Promise<Response> {
    return send("POST", `/api/family/${FAMILY_ID}/borrow`, {
      token,
      body: {
        ownerId: ALICE,
        bookId: bookIdAt(900),
        bookTitle: "New",
        bookAuthor: "Author",
      },
    });
  }

  it("remembers nothing for a request that is only pending", async () => {
    await seedFamily();
    const token = await seedAuthToken(kv, BOB);

    expect((await borrow(token)).status).toBe(201);
    await settle();

    expect(await remembered(BOB)).toBeNull();
  });

  it.each(["new", "legacy"] as const)(
    "remembers the loans its trim drops from an over-long %s index",
    async (shape) => {
      await seedFamily();
      const history = returned(BORROW_HISTORY_KEEP + 3);
      history[1] = record(1, BorrowStatus.REJECTED);
      await seedIndex(history, shape);
      const token = await seedAuthToken(kv, BOB);

      expect((await borrow(token)).status).toBe(201);
      await settle();

      expect(await indexIds()).toHaveLength(BORROW_HISTORY_KEEP + 1);
      expect(await remembered(BOB)).toEqual([bookIdAt(0), bookIdAt(2)]);
    },
  );
});

// Kick and self-leave share the handler, so both run every case.
describe.each([
  { label: "the owner removes a member", caller: ALICE },
  { label: "a member leaves", caller: BOB },
])("DELETE /api/family/:id/member/:uid — $label", ({ caller }) => {
  async function seedDeparture(): Promise<string> {
    await seedFamily();
    await seedIndex([
      record(0, BorrowStatus.RETURNED),
      record(1, BorrowStatus.LENT),
      record(2, BorrowStatus.PENDING),
      record(3, BorrowStatus.REJECTED),
      record(4, BorrowStatus.RETURNED, ALICE_BORROWS),
    ]);
    const token = await seedAuthToken(kv, caller);
    if (caller !== BOB) await seedAuthToken(kv, BOB);
    return token;
  }

  it("remembers the leaver's own loans, not the ones they were the lender of", async () => {
    const token = await seedDeparture();

    expect((await removeBob(token)).status).toBe(200);
    await settle();

    expect(await remembered(BOB)).toEqual([bookIdAt(0), bookIdAt(1)]);
    expect(await remembered(ALICE)).toBeNull();
    // The index really let go of the finished one, so the list is its only trace.
    expect(await indexIds()).toEqual([requestIdAt(1), requestIdAt(4)]);
  });

  // Guard. See the header → "THE POINTER RACE".
  it("remembers them even when the list read outlasts the whole removal", async () => {
    const token = await seedDeparture();
    const read = holdFirstRead(BOB_LIST);

    expect((await removeBob(token)).status).toBe(200);
    // The pointer is gone by now, and nothing has been remembered yet.
    expect(await kv.get(kvKeys.member(BOB))).toBeNull();
    expect(await remembered(BOB)).toBeNull();
    read.release();
    await settle();

    expect(await remembered(BOB)).toEqual([bookIdAt(0), bookIdAt(1)]);
  });

  // Guard: the index no longer holds them, so a retry could not hand them over.
  it("remembers them even when the member-list put then fails", async () => {
    const token = await seedDeparture();
    failFirstWriteTo(kv, "put", kvKeys.family(FAMILY_ID));

    expect((await removeBob(token)).status).toBe(500);
    await settle();

    expect(await indexIds()).toEqual([requestIdAt(1), requestIdAt(4)]);
    expect(await remembered(BOB)).toEqual([bookIdAt(0), bookIdAt(1)]);
  });

  it("remembers the stayer's loan that the settlement's trim dropped", async () => {
    await seedFamily();
    // ALICE is at the cap; cancelling her request to BOB makes one record too many.
    await seedIndex([
      ...returned(BORROW_HISTORY_KEEP, ALICE_BORROWS),
      record(BORROW_HISTORY_KEEP, BorrowStatus.PENDING, ALICE_BORROWS),
    ]);
    const token = await seedAuthToken(kv, caller);

    expect((await removeBob(token)).status).toBe(200);
    await settle();

    expect(await remembered(ALICE)).toEqual([bookIdAt(0)]);
    expect(await remembered(BOB)).toBeNull();
  });
});

describe("DELETE /api/family/:id/member/:uid that dissolves the family", () => {
  // Sole ACTIVE owner, and last listed member of a family whose owner is no longer listed.
  it.each([
    { label: "the sole owner leaves", ownerId: BOB },
    { label: "the last listed non-owner leaves", ownerId: CHARLIE },
  ])("remembers the leaver's loans when $label", async ({ ownerId }) => {
    await seedFamily([BOB], ownerId);
    await seedIndex([
      record(0, BorrowStatus.RETURNED),
      record(1, BorrowStatus.CANCELLED),
      record(2, BorrowStatus.LENT),
    ]);
    const token = await seedAuthToken(kv, BOB);
    const read = holdFirstRead(BOB_LIST);

    expect((await removeBob(token)).status).toBe(200);
    expect(await kv.get(kvKeys.member(BOB))).toBeNull();
    read.release();
    await settle();

    expect(await kv.get(kvKeys.family(FAMILY_ID))).toBeNull();
    expect(await indexIds()).toBeNull();
    expect(await remembered(BOB)).toEqual([bookIdAt(0), bookIdAt(2)]);
  });

  it("remembers them even when deleting the index fails", async () => {
    await seedFamily([BOB], BOB);
    await seedIndex([record(0, BorrowStatus.RETURNED)]);
    const token = await seedAuthToken(kv, BOB);
    failFirstWriteTo(kv, "delete", INDEX_KEY);

    expect((await removeBob(token)).status).toBe(200);
    await settle();

    expect(await remembered(BOB)).toEqual([bookIdAt(0)]);
  });
});

describe("the list across families", () => {
  it("survives leaving one family and joining another, and stays readable", async () => {
    await seedFamily();
    await seedIndex([record(0, BorrowStatus.PENDING)]);
    const aliceToken = await seedAuthToken(kv, ALICE);
    await patchStatus(0, BorrowStatus.LENT, aliceToken);
    await settle();
    const bobToken = await seedAuthToken(kv, BOB);
    expect((await removeBob(bobToken)).status).toBe(200);
    await settle();

    const other = await dataOf(
      await send("POST", "/api/family", { body: { userId: CHARLIE } }),
      201,
    );
    const joined = await dataOf(
      await send("POST", `/api/family/${other.familyId}/join`, {
        body: { userId: BOB },
      }),
      200,
    );

    const list = await dataOf(
      await send("GET", `/api/user/${BOB}/borrowed-books`, {
        token: joined.authToken,
      }),
      200,
    );
    expect(list).toEqual({ bookIds: [bookIdAt(0)] });
  });
});

describe("DELETE /api/user/:id", () => {
  it("removes the deleted account's list without writing it again, and keeps the stayer's trimmed loan", async () => {
    await seedFamily();
    await seedIndex([
      ...returned(BORROW_HISTORY_KEEP, ALICE_BORROWS),
      record(BORROW_HISTORY_KEEP, BorrowStatus.PENDING, ALICE_BORROWS),
      record(BORROW_HISTORY_KEEP + 1, BorrowStatus.RETURNED),
      record(BORROW_HISTORY_KEEP + 2, BorrowStatus.LENT),
    ]);
    await kv.put(BOB_LIST, JSON.stringify({ bookIds: [bookIdAt(900)] }));
    const token = await seedAuthToken(kv, BOB);
    const ops = watchKvOps(kv);

    expect((await send("DELETE", `/api/user/${BOB}`, { token })).status).toBe(
      200,
    );
    await settle();

    expect(await kv.get(BOB_LIST)).toBeNull();
    expect(ops.putKeys()).not.toContain(BOB_LIST);
    // Positive companion: the same call did remember, for the member who stays.
    expect(ops.putKeys()).toContain(kvKeys.borrowedBooks(ALICE));
    expect(await remembered(ALICE)).toEqual([bookIdAt(0)]);
  });

  it("removes the list of a sole member, whose family dissolves", async () => {
    await seedFamily([BOB], BOB);
    await seedIndex([record(0, BorrowStatus.RETURNED)]);
    await kv.put(BOB_LIST, JSON.stringify({ bookIds: [bookIdAt(0)] }));
    const token = await seedAuthToken(kv, BOB);
    const ops = watchKvOps(kv);

    expect((await send("DELETE", `/api/user/${BOB}`, { token })).status).toBe(
      200,
    );
    await settle();

    expect(await kv.get(BOB_LIST)).toBeNull();
    expect(ops.putKeys()).not.toContain(BOB_LIST);
  });
});

describe("the background write and the response", () => {
  it("answers the lend before the list is written", async () => {
    await seedFamily();
    await seedIndex([record(0, BorrowStatus.PENDING)]);
    const token = await seedAuthToken(kv, ALICE);
    const write = holdNextWrite(kv, "put", BOB_LIST);

    // Awaiting the write in the handler would hang this line until the test times out.
    const res = await patchStatus(0, BorrowStatus.LENT, token);
    await write.reached;

    expect(res.status).toBe(200);
    expect(write.landed()).toBe(false);
    write.release();
    await settle();
    expect(await remembered(BOB)).toEqual([bookIdAt(0)]);
  });

  it("keeps the lend when the list write fails, and logs no id", async () => {
    await seedFamily();
    await seedIndex([record(0, BorrowStatus.PENDING)]);
    const token = await seedAuthToken(kv, ALICE);
    failPutsOf(BOB_LIST);

    const data = await dataOf(
      await patchStatus(0, BorrowStatus.LENT, token),
      200,
    );
    await settle();

    expect(data.status).toBe(BorrowStatus.LENT);
    expect(consoleError.mock.calls).toEqual([WRITE_FAILED_LOG]);
  });

  it("still removes the member when the list write fails, and logs no id", async () => {
    await seedFamily();
    await seedIndex([record(0, BorrowStatus.RETURNED)]);
    const token = await seedAuthToken(kv, BOB);
    failPutsOf(BOB_LIST);

    expect((await removeBob(token)).status).toBe(200);
    await settle();

    expect(await kv.get(kvKeys.member(BOB))).toBeNull();
    expect(consoleError.mock.calls).toEqual([WRITE_FAILED_LOG]);
  });
});
