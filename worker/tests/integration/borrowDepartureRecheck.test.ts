import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import app from "../../src/index";
import {
  BoolFlag,
  BorrowStatus,
  kvKeys,
  type BorrowRequest,
  type FamilyRecord,
} from "../../src/kv/schema";
import { BORROW_SETTLE_PAUSE_MS } from "../../src/services/borrowDeparture";
import { hashAuthToken } from "../../src/utils/crypto";
import { seedAuthToken } from "../helpers/auth";
import { ALICE, BOB, CHARLIE } from "../helpers/ids";
import { holdNextWrite, watchKvOps } from "../helpers/kvOps";
import { createMockKV } from "../helpers/mockKv";
import {
  createExecutionCtx,
  fcmEndpoint,
  pushEntry,
  stubPushFetch,
  vapidEnv,
  type PushCall,
} from "../helpers/push";

/**
 * A borrow write and the writer's departure check each other, through the full
 * app. The service behind it is covered in tests/unit/borrowDeparture.test.ts,
 * the settlement at the start of a departure in
 * tests/integration/borrowDeparture.test.ts.
 *
 * THE RULE. A member who has left gets `403 NOT_FAMILY_MEMBER`, notifies nobody,
 * and keeps no pending request in the family's borrow index.
 * - WRITER SIDE: create, batch create and PATCH read the caller's
 *   `member:{uid}` pointer after the index write. A caller who has left is
 *   refused at once and their records are settled in the background, after
 *   `BORROW_SETTLE_PAUSE_MS`.
 * - DEPARTURE SIDE: leaving, being removed and deleting the account settle the
 *   index again after the pointer delete. That settlement never changes the
 *   answer; when it is refused, one retry runs in the background.
 * A member who is back before a background settlement runs is left alone.
 *
 * THE FAMILY. ALICE is the owner, BOB is the member who leaves, CHARLIE stays.
 * The record is seeded directly, with three members, so that a bystander's
 * records can be checked too.
 *
 * STATES, NOT TIMING. `interceptKv` runs a step right after a chosen write has
 * landed: it deletes or repoints BOB's pointer, or adds records to the index.
 * Every ordering is therefore fixed. It can also refuse the index puts that
 * follow, since `createMockKV()` accepts any number of writes to one key. A
 * refusal names the key, which holds the familyId, to show that the message
 * never reaches a log.
 *
 * TIME. `setTimeout` is faked. `send` returns before the background work ends;
 * `finish` awaits it once the pauses have been advanced past. `afterEach` checks
 * that no timer is left for a later test.
 */

const FAMILY_ID = "abcd-1234";
const OTHER_FAMILY_ID = "wxyz-9876";
const INDEX_KEY = kvKeys.borrowsByFamily(FAMILY_ID);
const FAMILY_KEY = kvKeys.family(FAMILY_ID);
const BOB_POINTER = kvKeys.member(BOB);
const BASE_MS = Date.parse("2026-03-01T12:00:00.000Z");
const NOT_MEMBER = {
  error: {
    code: "NOT_FAMILY_MEMBER",
    message: "You are not a member of this family",
  },
};

let kv: KVNamespace;
let pushes: PushCall[];
let errorLog: ReturnType<typeof vi.spyOn>;

// ----- Fixtures -----

const requestIdAt = (index: number) =>
  `aaaaaaaa-bbbb-4ccc-8ddd-${String(index).padStart(12, "0")}`;

const NAMES: Record<string, string> = {
  [ALICE]: "Alice",
  [BOB]: "Bob",
  [CHARLIE]: "Carol",
};

/** `borrowerId`'s request for a book of `ownerId`. */
function record(
  index: number,
  borrowerId: string,
  ownerId: string,
  status: BorrowStatus = BorrowStatus.PENDING,
): BorrowRequest {
  const at = new Date(BASE_MS + index * 1000).toISOString();
  return {
    requestId: requestIdAt(index),
    familyId: FAMILY_ID,
    borrowerId,
    borrowerName: NAMES[borrowerId],
    ownerId,
    bookId: String(210439468000100 + index),
    bookTitle: `Book ${index}`,
    bookAuthor: "Author",
    bookCoverUrl: "",
    status,
    createdAt: at,
    updatedAt: at,
  };
}

const { PENDING, LENT, RETURNED, CANCELLED } = BorrowStatus;

const BOB_ASKS = record(0, BOB, ALICE); // BOB's own request
const ALICE_ASKS_BOB = record(1, ALICE, BOB); // a request BOB can answer
const CAROL_ASKS_BOB = record(2, CHARLIE, BOB); // another one
const BOB_HOLDS = record(3, BOB, ALICE, LENT);
const BOB_RETURNED = record(4, BOB, ALICE, RETURNED);
const ALICE_HOLDS_BOBS = record(5, ALICE, BOB, LENT);
const ALICE_RETURNED = record(6, ALICE, BOB, RETURNED);
const CAROL_ASKS_ALICE = record(7, CHARLIE, ALICE);
const INDEX = [
  BOB_ASKS,
  ALICE_ASKS_BOB,
  CAROL_ASKS_BOB,
  BOB_HOLDS,
  BOB_RETURNED,
  ALICE_HOLDS_BOBS,
  ALICE_RETURNED,
  CAROL_ASKS_ALICE,
];

const familyRecord = (memberIds: string[], ownerId = ALICE): FamilyRecord => ({
  familyId: FAMILY_ID,
  ownerId,
  members: memberIds.map((userId) => ({
    userId,
    displayName: NAMES[userId],
    canLend: BoolFlag.TRUE,
  })),
  maxMembers: 3,
  createdAt: new Date(BASE_MS).toISOString(),
});

async function seedFamily(
  memberIds = [ALICE, BOB, CHARLIE],
  ownerId = ALICE,
): Promise<void> {
  await kv.put(FAMILY_KEY, JSON.stringify(familyRecord(memberIds, ownerId)));
  for (const id of memberIds) await kv.put(kvKeys.member(id), FAMILY_ID);
}

/** Store `records` as the index, each with its pointer. */
async function seedIndex(records: BorrowRequest[]): Promise<void> {
  for (const { requestId } of records) {
    await kv.put(
      kvKeys.borrow(requestId),
      JSON.stringify({ familyId: FAMILY_ID }),
    );
  }
  await kv.put(INDEX_KEY, JSON.stringify(records));
}

/** A logged-in `userId` whose device receives borrow notifications. */
async function subscribe(userId: string): Promise<void> {
  const tokenHash = await hashAuthToken(await seedAuthToken(kv, userId));
  await kv.put(
    kvKeys.pushSubscriptions(userId),
    JSON.stringify({
      subscriptions: [
        pushEntry(fcmEndpoint(NAMES[userId]), undefined, { tokenHash }),
      ],
    }),
  );
}

// ----- Readers -----

const readIndex = async (): Promise<BorrowRequest[]> =>
  (await kv.get<BorrowRequest[]>(INDEX_KEY, "json")) ?? [];

/** `[requestId, status]` of every listed record, in index order. */
const listed = async () =>
  (await readIndex()).map((r) => [r.requestId, r.status]);

const row = (r: BorrowRequest, status: BorrowStatus = r.status) => [
  r.requestId,
  status,
];

/** The requestIds that still have a `borrow:` pointer, sorted. */
async function pointerIds(): Promise<string[]> {
  const { keys } = await kv.list({ prefix: "borrow:" });
  return keys.map((k) => k.name.slice("borrow:".length)).sort();
}

/** Every pointer belongs to a listed record, and the other way round. */
async function expectPointersMatchIndex(): Promise<void> {
  const ids = (await readIndex()).map((r) => r.requestId);
  expect(await pointerIds()).toEqual(ids.sort());
}

/** PENDING records BOB is part of. */
const bobsPending = async () =>
  (await readIndex()).filter(
    (r) => r.status === PENDING && [r.borrowerId, r.ownerId].includes(BOB),
  );

/** The error log is exactly these `[event, { err }]` lines, so it can hold no id. */
function expectLogged(event: string, kvOp: string): void {
  expect(errorLog.mock.calls).toEqual([
    [event, { err: { name: "Error", kvOp, kvStatus: 503 } }],
  ]);
}

// ----- Interception -----

/** Unwatched, unintercepted access to the store, for a step's own work. */
type RawKv = Pick<KVNamespace, "get" | "put" | "delete">;

interface Interception {
  op: "put" | "delete";
  key: string;
  /** Runs once, right after the first `op` on `key` has landed. */
  step: (raw: RawKv) => Promise<void>;
  /** How many index puts to refuse after the step; default none. */
  refuseIndexPuts?: number;
}

/** See the header → "STATES, NOT TIMING". `indexPuts()` counts the index puts tried after the step. */
function interceptKv({ op, key, step, refuseIndexPuts = 0 }: Interception) {
  const raw: RawKv = {
    get: kv.get.bind(kv) as KVNamespace["get"],
    put: kv.put.bind(kv),
    delete: kv.delete.bind(kv),
  };
  let done = false;
  let tried = 0;
  const landed = async (landedOp: string, landedKey: string) => {
    if (done || landedOp !== op || landedKey !== key) return;
    done = true;
    await step(raw);
  };
  vi.spyOn(kv, "put").mockImplementation(async (putKey, value, options) => {
    if (done && putKey === INDEX_KEY) {
      tried += 1;
      if (tried <= refuseIndexPuts) {
        throw new Error(`KV PUT failed: 503 Service Unavailable ${putKey}`);
      }
    }
    await raw.put(putKey, value, options);
    await landed("put", putKey);
  });
  vi.spyOn(kv, "delete").mockImplementation(async (deletedKey: string) => {
    await raw.delete(deletedKey);
    await landed("delete", deletedKey);
  });
  return { stepRan: () => done, indexPuts: () => tried };
}

/** Reject the `nth` read of `key`; every other read goes through. */
function refuseRead(key: string, nth: number): void {
  const get = kv.get.bind(kv) as (...args: unknown[]) => Promise<unknown>;
  let seen = 0;
  vi.spyOn(kv, "get").mockImplementation((async (...args: unknown[]) => {
    if (args[0] === key && ++seen === nth) {
      throw new Error(`KV GET failed: 503 Service Unavailable ${key}`);
    }
    return get(...args);
  }) as never);
}

// ----- Requests -----

interface Call {
  method: string;
  path: string;
  body?: unknown;
}

/** Send `call` as `userId`. See the header → "TIME". */
async function send({ method, path, body }: Call, bearer: string) {
  const { ctx, waited, settle } = createExecutionCtx();
  const init: RequestInit = {
    method,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${bearer}`,
    },
  };
  if (body !== undefined) init.body = JSON.stringify(body);
  const res = await app.request(
    path,
    init,
    { KV: kv, DEV_MODE: "1", ...vapidEnv() },
    ctx,
  );
  const json: unknown = await res.json();
  return { status: res.status, json, waited, finish: settle };
}

const pause = (ms = BORROW_SETTLE_PAUSE_MS) => vi.advanceTimersByTimeAsync(ms);

const newBook = (bookId: string, ownerId = ALICE) => ({
  bookId,
  bookTitle: "New Book",
  bookAuthor: "Author",
  ownerId,
});

const patchTo = (target: BorrowRequest, status: BorrowStatus): Call => ({
  method: "PATCH",
  path: `/api/borrow/${target.requestId}`,
  body: { status },
});

interface WriterCase {
  label: string;
  call: Call;
  status: number;
  /** The members an ordinary call notifies. */
  notified: string[];
  /** The records the call has written, taken from its success body. */
  written: (data: unknown) => BorrowRequest[];
  /** ALICE_ASKS_BOB once BOB has left. */
  answered: BorrowStatus;
}

const WRITERS: WriterCase[] = [
  {
    label: "POST /api/family/:id/borrow",
    call: {
      method: "POST",
      path: `/api/family/${FAMILY_ID}/borrow`,
      body: newBook("new-1"),
    },
    status: 201,
    notified: [ALICE],
    written: (data) => [data as BorrowRequest],
    answered: CANCELLED,
  },
  {
    label: "POST /api/family/:id/borrow/batch",
    call: {
      method: "POST",
      path: `/api/family/${FAMILY_ID}/borrow/batch`,
      body: {
        items: [newBook("new-1"), newBook("new-2"), newBook("new-3", CHARLIE)],
      },
    },
    status: 200,
    notified: [ALICE, CHARLIE],
    written: (data) => (data as { created: BorrowRequest[] }).created,
    answered: CANCELLED,
  },
  {
    // BOB owns the book: his answer is kept, his other PENDING ones are not.
    label: "PATCH /api/borrow/:requestId",
    call: patchTo(ALICE_ASKS_BOB, LENT),
    status: 200,
    notified: [ALICE],
    written: (data) => [data as BorrowRequest],
    answered: LENT,
  },
];

let bobToken: string;
let aliceToken: string;

beforeEach(async () => {
  kv = createMockKV();
  pushes = stubPushFetch();
  errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  await seedFamily();
  aliceToken = await seedAuthToken(kv, ALICE);
  bobToken = await seedAuthToken(kv, BOB);
});

afterEach(() => {
  const timersLeft = vi.getTimerCount();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  expect(timersLeft).toBe(0);
});

// ===== Writer side =====

describe.each(WRITERS)(
  "$label — the caller's membership after the write",
  (w) => {
    beforeEach(async () => {
      await seedIndex(INDEX);
      await subscribe(ALICE);
      await subscribe(CHARLIE);
    });

    it.each<{ label: string; leave: (raw: RawKv) => Promise<void> }>([
      { label: "has left", leave: (raw) => raw.delete(BOB_POINTER) },
      {
        label: "is in another family by now",
        leave: (raw) => raw.put(BOB_POINTER, OTHER_FAMILY_ID),
      },
    ])(
      "a caller who $label gets 403, notifies nobody and keeps no pending request",
      async ({ leave }) => {
        const kvStep = interceptKv({ op: "put", key: INDEX_KEY, step: leave });

        const { status, json, finish } = await send(w.call, bobToken);

        expect(kvStep.stepRan()).toBe(true);
        expect(status).toBe(403);
        expect(json).toEqual(NOT_MEMBER);
        // The answer does not wait for the settlement, which pauses first.
        await pause(BORROW_SETTLE_PAUSE_MS - 1);
        expect(kvStep.indexPuts()).toBe(0);
        expect(await bobsPending()).not.toEqual([]);

        await pause(1);
        await finish();

        expect(kvStep.indexPuts()).toBe(1);
        expect(await listed()).toEqual([
          row(ALICE_ASKS_BOB, w.answered),
          row(CAROL_ASKS_BOB, CANCELLED),
          row(BOB_HOLDS),
          row(ALICE_HOLDS_BOBS),
          row(ALICE_RETURNED),
          row(CAROL_ASKS_ALICE),
        ]);
        expect(await bobsPending()).toEqual([]);
        expect(pushes).toEqual([]);
        expect(errorLog).not.toHaveBeenCalled();

        // The same answer a caller who had left BEFORE the request gets.
        const before = await listed();
        const later = await send(w.call, bobToken);
        expect(later.status).toBe(403);
        expect(later.json).toEqual(json);
        expect(await listed()).toEqual(before);
      },
    );

    it("removes the pointers of the records it removes", async () => {
      interceptKv({
        op: "put",
        key: INDEX_KEY,
        step: (raw) => raw.delete(BOB_POINTER),
      });

      const { finish } = await send(w.call, bobToken);
      await pause();
      await finish();

      await expectPointersMatchIndex();
      expect(await pointerIds()).not.toContain(BOB_ASKS.requestId);
    });

    it("a caller who is still a member gets the saved records back and the notification goes out", async () => {
      const ops = watchKvOps(kv);

      const { status, json, waited, finish } = await send(w.call, bobToken);

      // No settlement is waiting: every background task ends without a pause.
      expect(vi.getTimerCount()).toBe(0);
      await finish();
      expect(waited).toHaveLength(1 + w.notified.length);
      expect(status).toBe(w.status);
      const written = w.written((json as { data: unknown }).data);
      expect(written).not.toEqual([]);
      expect(await readIndex()).toEqual(expect.arrayContaining(written));
      expect(ops.putKeys().filter((key) => key === INDEX_KEY)).toHaveLength(1);
      expect(await listed()).toEqual(expect.arrayContaining([row(BOB_ASKS)]));
      expect(pushes.map((p) => p.url).sort()).toEqual(
        w.notified.map((id) => fcmEndpoint(NAMES[id])).sort(),
      );
      expect(errorLog).not.toHaveBeenCalled();
    });

    it("keeps the success answer when the pointer cannot be read again, and logs no id", async () => {
      refuseRead(BOB_POINTER, 2);

      const { status, json, finish } = await send(w.call, bobToken);

      expect(vi.getTimerCount()).toBe(0);
      await finish();
      expect(status).toBe(w.status);
      const written = w.written((json as { data: unknown }).data);
      expect(await readIndex()).toEqual(expect.arrayContaining(written));
      expect(pushes).toHaveLength(w.notified.length);
      expectLogged("BORROW_WRITER_RECHECK_FAILED", "GET");
    });
  },
);

describe("PATCH /api/borrow/:requestId — the change itself", () => {
  // Accepted: the 403 does not undo a loan or a return that is already saved.
  it.each([
    {
      label: "the owner's return stays saved",
      target: ALICE_HOLDS_BOBS,
      to: RETURNED,
      left: [row(ALICE_HOLDS_BOBS, RETURNED)],
    },
    {
      label: "the borrower's return goes with their own finished records",
      target: BOB_HOLDS,
      to: RETURNED,
      left: [],
    },
    {
      label: "the borrower's cancellation goes with their own finished records",
      target: BOB_ASKS,
      to: CANCELLED,
      left: [],
    },
  ])("after the caller has left, $label", async ({ target, to, left }) => {
    await seedIndex([target]);
    interceptKv({
      op: "put",
      key: INDEX_KEY,
      step: (raw) => raw.delete(BOB_POINTER),
    });

    const { status, finish } = await send(patchTo(target, to), bobToken);
    expect(status).toBe(403);
    expect(await listed()).toEqual([row(target, to)]);
    await pause();
    await finish();

    expect(await listed()).toEqual(left);
    await expectPointersMatchIndex();
  });

  it("does not look at the pointer when the family record is gone", async () => {
    await seedIndex([ALICE_ASKS_BOB]);
    await subscribe(ALICE);
    await kv.delete(FAMILY_KEY);
    await kv.delete(BOB_POINTER);
    const ops = watchKvOps(kv);

    const { status, finish } = await send(
      patchTo(ALICE_ASKS_BOB, LENT),
      bobToken,
    );
    expect(vi.getTimerCount()).toBe(0);
    await finish();

    expect(status).toBe(200);
    expect(ops.getKeys()).not.toContain(BOB_POINTER);
    expect(await listed()).toEqual([row(ALICE_ASKS_BOB, LENT)]);
    expect(pushes).toHaveLength(1);
  });
});

describe("a borrow request and a leave that overlap", () => {
  it("a request saved after the leave has completed is refused and settled", async () => {
    const held = holdNextWrite(kv, "put", INDEX_KEY);
    const creating = send(WRITERS[0].call, bobToken);
    await held.reached;

    const leaving = await send(
      { method: "DELETE", path: `/api/family/${FAMILY_ID}/member/${BOB}` },
      bobToken,
    );
    expect(leaving.status).toBe(200);
    held.release();
    const created = await creating;

    expect(created.status).toBe(403);
    expect(created.json).toEqual(NOT_MEMBER);
    expect(await bobsPending()).toHaveLength(1);
    await pause();
    await Promise.all([leaving.finish(), created.finish()]);
    expect(await readIndex()).toEqual([]);
    expect(await pointerIds()).toEqual([]);
  });
});

describe("a member who is back before the background settlement runs", () => {
  /** Sends the call, rejoins BOB, and returns the KV keys used after that. */
  async function keysAfterReturn(call: Call) {
    const { status, finish } = await send(call, bobToken);
    await kv.put(BOB_POINTER, FAMILY_ID);
    const before = await readIndex();
    const ops = watchKvOps(kv);
    await pause(10 * BORROW_SETTLE_PAUSE_MS);
    await finish();
    const used = { gets: ops.getKeys(), writes: ops.writeTrail() };
    expect(await readIndex()).toEqual(before);
    return { status, used };
  }

  it("keeps the request saved with a refused create", async () => {
    await seedIndex([CAROL_ASKS_ALICE]);
    interceptKv({
      op: "put",
      key: INDEX_KEY,
      step: (raw) => raw.delete(BOB_POINTER),
    });

    const { status, used } = await keysAfterReturn(WRITERS[0].call);

    expect(status).toBe(403);
    expect(used).toEqual({ gets: [BOB_POINTER], writes: [] });
    expect(await bobsPending()).toHaveLength(1);
    expect(errorLog).not.toHaveBeenCalled();
  });

  it("keeps the returned member's requests when a leave's retry runs", async () => {
    await seedIndex([CAROL_ASKS_ALICE]);
    const kvStep = interceptKv({
      op: "delete",
      key: BOB_POINTER,
      step: addLateRecords,
      refuseIndexPuts: 1,
    });

    const { status, used } = await keysAfterReturn({
      method: "DELETE",
      path: MEMBER_PATH,
    });

    expect(status).toBe(200);
    expect(kvStep.indexPuts()).toBe(1);
    expect(used).toEqual({ gets: [BOB_POINTER], writes: [] });
    expect(await bobsPending()).toHaveLength(2);
    expect(errorLog).not.toHaveBeenCalled();
  });
});

// ===== Departure side =====

const LATE_OWN = record(20, BOB, ALICE);
const LATE_OWNED = record(21, ALICE, BOB);

/** Add BOB's late records to the index, the way a borrow write saves them. */
async function addLateRecords(raw: RawKv): Promise<void> {
  const index = (await raw.get<BorrowRequest[]>(INDEX_KEY, "json")) ?? [];
  const late = [LATE_OWN, LATE_OWNED];
  for (const { requestId } of late) {
    await raw.put(
      kvKeys.borrow(requestId),
      JSON.stringify({ familyId: FAMILY_ID }),
    );
  }
  await raw.put(INDEX_KEY, JSON.stringify([...index, ...late]));
}

interface DepartureCase {
  label: string;
  caller: string;
  path: string;
  status: number;
  body: unknown;
  /** BOB is off the member list already, with his pointer left over. */
  unlisted?: boolean;
}

const MEMBER_PATH = `/api/family/${FAMILY_ID}/member/${BOB}`;
const REMOVED_BODY = { data: familyRecord([ALICE, CHARLIE]) };

const DEPARTURES: DepartureCase[] = [
  {
    label: "a member leaves",
    caller: BOB,
    path: MEMBER_PATH,
    status: 200,
    body: REMOVED_BODY,
  },
  {
    label: "the owner removes a member",
    caller: ALICE,
    path: MEMBER_PATH,
    status: 200,
    body: REMOVED_BODY,
  },
  {
    label: "a member who is off the list leaves again (404)",
    caller: BOB,
    path: MEMBER_PATH,
    status: 404,
    body: {
      error: {
        code: "MEMBER_NOT_FOUND",
        message: "目標使用者不是家庭成員",
      },
    },
    unlisted: true,
  },
  {
    label: "a member deletes the account",
    caller: BOB,
    path: `/api/user/${BOB}`,
    status: 200,
    body: { data: { ok: true } },
  },
];

/** Depart as described by `d`, on the shared INDEX fixture. */
async function depart(d: DepartureCase) {
  return send(
    { method: "DELETE", path: d.path },
    d.caller === ALICE ? aliceToken : bobToken,
  );
}

async function seedDeparture(d: DepartureCase): Promise<void> {
  await seedIndex(INDEX);
  if (d.unlisted) {
    await kv.put(FAMILY_KEY, JSON.stringify(familyRecord([ALICE, CHARLIE])));
  }
}

/** The index once BOB's records, the late ones included, are settled. */
const SETTLED = [
  row(ALICE_ASKS_BOB, CANCELLED),
  row(CAROL_ASKS_BOB, CANCELLED),
  row(BOB_HOLDS),
  row(ALICE_HOLDS_BOBS),
  row(ALICE_RETURNED),
  row(CAROL_ASKS_ALICE),
  row(LATE_OWNED, CANCELLED),
];

describe.each(DEPARTURES)("$label — requests saved meanwhile", (d) => {
  const moments: Pick<Interception, "op" | "key">[] = [
    ...(d.unlisted ? [] : [{ op: "put", key: FAMILY_KEY } as const]),
    { op: "delete", key: BOB_POINTER },
  ];

  it.each(moments)(
    "are settled before the answer when saved at the $op of $key",
    async ({ op, key }) => {
      await seedDeparture(d);
      const kvStep = interceptKv({ op, key, step: addLateRecords });

      const { status, json, finish } = await depart(d);

      expect(kvStep.stepRan()).toBe(true);
      expect(status).toBe(d.status);
      expect(json).toEqual(d.body);
      expect(await listed()).toEqual(SETTLED);
      expect(vi.getTimerCount()).toBe(0);
      await finish();

      // Records BOB has no part in, and loans, are exactly as they were.
      const index = await readIndex();
      for (const kept of [
        BOB_HOLDS,
        ALICE_HOLDS_BOBS,
        ALICE_RETURNED,
        CAROL_ASKS_ALICE,
      ]) {
        expect(index).toContainEqual(kept);
      }
      await expectPointersMatchIndex();
      expect(errorLog).not.toHaveBeenCalled();
    },
  );

  it("are settled by a retry after the pause when the settlement is refused once", async () => {
    await seedDeparture(d);
    const kvStep = interceptKv({
      op: "delete",
      key: BOB_POINTER,
      step: addLateRecords,
      refuseIndexPuts: 1,
    });

    const { status, json, finish } = await depart(d);

    expect(status).toBe(d.status);
    expect(json).toEqual(d.body);
    await pause(BORROW_SETTLE_PAUSE_MS - 1);
    expect(kvStep.indexPuts()).toBe(1);
    expect(await bobsPending()).not.toEqual([]);

    await pause(1);
    await finish();
    expect(kvStep.indexPuts()).toBe(2);
    expect(await listed()).toEqual(SETTLED);
    await expectPointersMatchIndex();
    expect(errorLog).not.toHaveBeenCalled();
  });

  it("do not change the answer when the settlement is refused twice, which logs one id-free line", async () => {
    await seedDeparture(d);
    const kvStep = interceptKv({
      op: "delete",
      key: BOB_POINTER,
      step: addLateRecords,
      refuseIndexPuts: Infinity,
    });

    const { status, json, finish } = await depart(d);

    expect(status).toBe(d.status);
    expect(json).toEqual(d.body);
    expect(errorLog).not.toHaveBeenCalled();
    await pause(10 * BORROW_SETTLE_PAUSE_MS);
    await finish();
    expect(kvStep.indexPuts()).toBe(2);
    expectLogged("BORROW_CLEANUP_FAILED", "PUT");
  });
});

describe("departures — further rules", () => {
  it("the owner removing someone who is off the list and has no pointer settles their requests too", async () => {
    await seedFamily([ALICE, CHARLIE]);
    await kv.delete(BOB_POINTER);
    await seedIndex([BOB_ASKS, BOB_HOLDS, CAROL_ASKS_ALICE]);

    const { status, finish } = await send(
      { method: "DELETE", path: MEMBER_PATH },
      aliceToken,
    );
    await finish();

    expect(status).toBe(404);
    expect(await listed()).toEqual([row(BOB_HOLDS), row(CAROL_ASKS_ALICE)]);
    await expectPointersMatchIndex();
  });

  it("the borrowed-books list of a deleted account stays deleted", async () => {
    await seedIndex(INDEX);
    await kv.put(
      kvKeys.borrowedBooks(BOB),
      JSON.stringify({ bookIds: [BOB_HOLDS.bookId] }),
    );
    interceptKv({ op: "delete", key: BOB_POINTER, step: addLateRecords });

    const { status, finish } = await send(
      { method: "DELETE", path: `/api/user/${BOB}` },
      bobToken,
    );
    await finish();

    expect(status).toBe(200);
    expect(await kv.get(kvKeys.borrowedBooks(BOB))).toBeNull();
  });

  it.each([
    { label: "the only member leaves", who: ALICE, path: "family" },
    { label: "the only member deletes the account", who: ALICE, path: "user" },
    { label: "the last listed non-owner leaves", who: BOB, path: "family" },
    {
      label: "the last listed non-owner deletes the account",
      who: BOB,
      path: "user",
    },
  ])(
    "a family that dissolves deletes its index once and settles nothing: $label",
    async ({ who, path }) => {
      await seedFamily([who], ALICE);
      await seedIndex([BOB_ASKS, BOB_HOLDS]);
      const ops = watchKvOps(kv);

      const { status, finish } = await send(
        {
          method: "DELETE",
          path:
            path === "user"
              ? `/api/user/${who}`
              : `/api/family/${FAMILY_ID}/member/${who}`,
        },
        who === ALICE ? aliceToken : bobToken,
      );
      expect(vi.getTimerCount()).toBe(0);
      await finish();

      expect(status).toBe(200);
      expect(await kv.get(FAMILY_KEY)).toBeNull();
      expect(ops.getKeys().filter((key) => key === INDEX_KEY)).toHaveLength(1);
      expect(
        ops.writeTrail().filter((entry) => entry.endsWith(INDEX_KEY)),
      ).toEqual([`delete ${INDEX_KEY}`]);
    },
  );

  it("an ordinary leave reads the index twice and writes it once when nothing was added", async () => {
    await seedIndex(INDEX);
    const ops = watchKvOps(kv);

    const { status, finish } = await send(
      { method: "DELETE", path: MEMBER_PATH },
      bobToken,
    );
    await finish();

    expect(status).toBe(200);
    expect(ops.getKeys().filter((key) => key === INDEX_KEY)).toHaveLength(2);
    expect(ops.putKeys().filter((key) => key === INDEX_KEY)).toHaveLength(1);
  });
});
