import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import app from "../../src/index";
import {
  BoolFlag,
  BORROW_MAX_PENDING_PER_BORROWER,
  BorrowStatus,
  kvKeys,
  type BorrowRequest,
} from "../../src/kv/schema";
import { MAX_SETTLED_POINTER_DELETES } from "../../src/services/borrowIndex";
import { hashAuthToken } from "../../src/utils/crypto";
import { seedAuthToken } from "../helpers/auth";
import { ALICE, BOB, CHARLIE, makeUserId } from "../helpers/ids";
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
 * A member's borrow write settles the records of everyone the family record does
 * not list, through the full app. The rules per status are covered in
 * tests/unit/borrowSettlement.test.ts, the write itself in
 * tests/unit/borrowIndex.test.ts.
 *
 * THE RULE. After every write only the listed members' own records and loans in
 * progress remain. A listed borrower's open request to an unlisted owner is
 * cancelled and stays as part of that borrower's history.
 * - "Unlisted" means the member list alone. A listed user without a pointer
 *   keeps their records.
 * - A request that writes nothing settles nothing, and neither does a PATCH in a
 *   family whose record is missing.
 * - One write deletes the pointers of at most `MAX_SETTLED_POINTER_DELETES`
 *   settled records. A pointer past that leads to no record, so a PATCH on it
 *   answers 404.
 *
 * THE FAMILY. ALICE and BOB are listed; CHARLIE is not. `CHARLIE_RECORDS` has one
 * record of each status with CHARLIE as the borrower, and one of each with
 * CHARLIE as the owner. `MEMBER_RECORDS` are between ALICE and BOB.
 *
 * ANSWER UNCHANGED. Each route runs once with and once without CHARLIE's
 * records, and both answers and notifications must match. `comparable` blanks
 * the random ids and the timestamps, the only parts that may differ.
 */

const FAMILY_ID = "abcd-1234";
const INDEX_KEY = kvKeys.borrowsByFamily(FAMILY_ID);
const FAMILY_KEY = kvKeys.family(FAMILY_ID);
const BASE_MS = Date.parse("2026-03-01T12:00:00.000Z");
const { PENDING, LENT, RETURNED, REJECTED, CANCELLED } = BorrowStatus;
const ALL_STATUSES = [PENDING, LENT, RETURNED, REJECTED, CANCELLED];

let kv: KVNamespace;
let pushes: PushCall[];
let aliceToken: string;
let bobToken: string;

// ----- Fixtures -----

const requestIdAt = (index: number) =>
  `aaaaaaaa-bbbb-4ccc-8ddd-${String(index).padStart(12, "0")}`;

/** `borrowerId`'s request for a book of `ownerId`. */
function record(
  index: number,
  borrowerId: string,
  ownerId: string,
  status: BorrowStatus = PENDING,
): BorrowRequest {
  const at = new Date(BASE_MS + index * 1000).toISOString();
  return {
    requestId: requestIdAt(index),
    familyId: FAMILY_ID,
    borrowerId,
    borrowerName: "Borrower",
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

const CHARLIE_BORROWS = ALL_STATUSES.map((status, i) =>
  record(10 + i, CHARLIE, ALICE, status),
);
const CHARLIE_LENDS = ALL_STATUSES.map((status, i) =>
  record(20 + i, ALICE, CHARLIE, status),
);
const CHARLIE_RECORDS = [...CHARLIE_BORROWS, ...CHARLIE_LENDS];

const ALICE_ASKS_BOB = record(1, ALICE, BOB);
const MEMBER_RECORDS = [
  ALICE_ASKS_BOB,
  record(2, BOB, ALICE),
  record(3, BOB, ALICE, LENT),
  record(4, BOB, ALICE, RETURNED),
  record(5, ALICE, BOB, REJECTED),
];

const cancelled = (r: BorrowRequest) => ({
  ...r,
  status: CANCELLED,
  updatedAt: expect.any(String) as unknown as string,
});

/** What is left of `CHARLIE_RECORDS` after a member's write, in index order. */
const CHARLIE_SETTLED = [
  ...CHARLIE_BORROWS.filter((r) => r.status === LENT),
  ...CHARLIE_LENDS.map((r) => (r.status === PENDING ? cancelled(r) : r)),
];

async function seedFamily(memberIds: string[]): Promise<void> {
  await kv.put(
    FAMILY_KEY,
    JSON.stringify({
      familyId: FAMILY_ID,
      ownerId: ALICE,
      members: memberIds.map((userId) => ({
        userId,
        displayName: "Member",
        canLend: BoolFlag.TRUE,
      })),
      maxMembers: 3,
      createdAt: new Date(BASE_MS).toISOString(),
    }),
  );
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

async function subscribe(userId: string, token: string): Promise<void> {
  const tokenHash = await hashAuthToken(token);
  await kv.put(
    kvKeys.pushSubscriptions(userId),
    JSON.stringify({
      subscriptions: [pushEntry(fcmEndpoint(userId), undefined, { tokenHash })],
    }),
  );
}

/** A fresh store: ALICE and BOB listed, logged in and subscribed. */
async function seedStore(): Promise<void> {
  kv = createMockKV();
  await seedFamily([ALICE, BOB]);
  for (const id of [ALICE, BOB]) await kv.put(kvKeys.member(id), FAMILY_ID);
  aliceToken = await seedAuthToken(kv, ALICE);
  bobToken = await seedAuthToken(kv, BOB);
  await subscribe(ALICE, aliceToken);
  await subscribe(BOB, bobToken);
}

// ----- Readers -----

const readIndex = async (): Promise<BorrowRequest[]> =>
  (await kv.get<BorrowRequest[]>(INDEX_KEY, "json")) ?? [];

/** Every pointer belongs to a listed record, and the other way round. */
async function expectPointersMatchIndex(): Promise<void> {
  const { keys } = await kv.list({ prefix: "borrow:" });
  expect(keys.map((k) => k.name).sort()).toEqual(
    (await readIndex()).map((r) => kvKeys.borrow(r.requestId)).sort(),
  );
}

/** See the header → "ANSWER UNCHANGED". */
const comparable = (json: unknown) =>
  JSON.stringify(json)
    .replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, "<id>")
    .replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "<time>");

// ----- Requests -----

interface Call {
  method: string;
  path: string;
  body: unknown;
}

/** Send `call` and wait for its background work. */
async function send({ method, path, body }: Call, token: string) {
  const { ctx, settle } = createExecutionCtx();
  const res = await app.request(
    path,
    {
      method,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(body),
    },
    { KV: kv, DEV_MODE: "1", ...vapidEnv() },
    ctx,
  );
  const json: unknown = await res.json();
  await settle();
  return { status: res.status, json };
}

const newBook = (bookId: string, ownerId = ALICE) => ({
  bookId,
  bookTitle: "New Book",
  bookAuthor: "Author",
  ownerId,
});

const create = (item = newBook("new-1")): Call => ({
  method: "POST",
  path: `/api/family/${FAMILY_ID}/borrow`,
  body: item,
});

const batch = (items = [newBook("new-1"), newBook("new-2")]): Call => ({
  method: "POST",
  path: `/api/family/${FAMILY_ID}/borrow/batch`,
  body: { items },
});

const patchTo = (target: BorrowRequest, status: BorrowStatus): Call => ({
  method: "PATCH",
  path: `/api/borrow/${target.requestId}`,
  body: { status },
});

const errorCode = (json: unknown) =>
  (json as { error?: { code: string } }).error?.code;
const dataOf = <T>(json: unknown) => (json as { data: T }).data;

interface RouteCase {
  label: string;
  call: Call;
  status: number;
  notified: string[];
  /** `MEMBER_RECORDS` after the call, given its success body. */
  members: (json: unknown) => BorrowRequest[];
}

/** BOB is the caller in all three. */
const ROUTES: RouteCase[] = [
  {
    label: "POST borrow",
    call: create(),
    status: 201,
    notified: [ALICE],
    members: (json) => [...MEMBER_RECORDS, dataOf<BorrowRequest>(json)],
  },
  {
    label: "POST borrow/batch",
    call: batch(),
    status: 200,
    notified: [ALICE],
    members: (json) => [
      ...MEMBER_RECORDS,
      ...dataOf<{ created: BorrowRequest[] }>(json).created,
    ],
  },
  {
    label: "PATCH borrow",
    call: patchTo(ALICE_ASKS_BOB, LENT),
    status: 200,
    notified: [ALICE],
    members: (json) => [
      dataOf<BorrowRequest>(json),
      ...MEMBER_RECORDS.slice(1),
    ],
  },
];

beforeEach(async () => {
  pushes = stubPushFetch();
  await seedStore();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe.each(ROUTES)("$label — records of a user who is not listed", (r) => {
  it("are settled with the write, and the members' own records are untouched", async () => {
    await seedIndex([...CHARLIE_RECORDS, ...MEMBER_RECORDS]);

    const { status, json } = await send(r.call, bobToken);

    expect(status).toBe(r.status);
    expect(await readIndex()).toEqual([...CHARLIE_SETTLED, ...r.members(json)]);
    await expectPointersMatchIndex();
  });

  it("change neither the answer nor the notifications", async () => {
    await seedIndex(MEMBER_RECORDS);
    const without = await send(r.call, bobToken);
    expect(pushes.splice(0).map((p) => p.url)).toEqual(
      r.notified.map((id) => fcmEndpoint(id)),
    );
    // Nobody is unlisted here: the stored index is the plain write's.
    expect(await readIndex()).toEqual(r.members(without.json));

    await seedStore();
    await seedIndex([...CHARLIE_RECORDS, ...MEMBER_RECORDS]);
    const withThem = await send(r.call, bobToken);

    expect(withThem.status).toBe(without.status);
    expect(comparable(withThem.json)).toBe(comparable(without.json));
    expect(pushes.map((p) => p.url)).toEqual(
      r.notified.map((id) => fcmEndpoint(id)),
    );
  });

  it.each([
    { label: "names this family", pointer: FAMILY_ID, remembered: true },
    { label: "names another family", pointer: "wxyz-9876", remembered: false },
    { label: "is gone", pointer: null, remembered: false },
  ])(
    "remember a returned book in the lasting list only while the pointer names this family: it $label",
    async ({ pointer, remembered }) => {
      if (pointer !== null) await kv.put(kvKeys.member(CHARLIE), pointer);
      await seedIndex([...CHARLIE_RECORDS, ...MEMBER_RECORDS]);

      await send(r.call, bobToken);

      const returned = CHARLIE_BORROWS.find((b) => b.status === RETURNED);
      expect(await kv.get(kvKeys.borrowedBooks(CHARLIE), "json")).toEqual(
        remembered ? { bookIds: [returned?.bookId] } : null,
      );
    },
  );

  it("stay when the user is listed and only the pointer is gone", async () => {
    await seedFamily([ALICE, BOB, CHARLIE]);
    await seedIndex([...CHARLIE_RECORDS, ...MEMBER_RECORDS]);

    const { json } = await send(r.call, bobToken);

    expect(await readIndex()).toEqual([...CHARLIE_RECORDS, ...r.members(json)]);
  });
});

describe("PATCH /api/borrow/:requestId — a request whose borrower is not listed", () => {
  const CHARLIE_ASKS = CHARLIE_BORROWS[0];

  it("answers a rejection with the updated record, which then leaves the index", async () => {
    await seedIndex([CHARLIE_ASKS, ...MEMBER_RECORDS]);

    const { status, json } = await send(
      patchTo(CHARLIE_ASKS, REJECTED),
      aliceToken,
    );

    expect(status).toBe(200);
    expect(dataOf(json)).toEqual({
      ...CHARLIE_ASKS,
      status: REJECTED,
      updatedAt: expect.any(String),
    });
    expect(await readIndex()).toEqual(MEMBER_RECORDS);
    await expectPointersMatchIndex();
  });

  it("keeps an approved one in the index as LENT", async () => {
    await seedIndex([CHARLIE_ASKS, ...MEMBER_RECORDS]);

    const { status, json } = await send(
      patchTo(CHARLIE_ASKS, LENT),
      aliceToken,
    );

    expect(status).toBe(200);
    expect(dataOf<BorrowRequest>(json).status).toBe(LENT);
    expect(await readIndex()).toEqual([dataOf(json), ...MEMBER_RECORDS]);
    await expectPointersMatchIndex();
  });

  it("settles nobody while the family record is missing", async () => {
    await seedIndex([...CHARLIE_RECORDS, ...MEMBER_RECORDS]);
    await kv.delete(FAMILY_KEY);

    const { status, json } = await send(
      patchTo(ALICE_ASKS_BOB, LENT),
      bobToken,
    );

    expect(status).toBe(200);
    expect(await readIndex()).toEqual([
      ...CHARLIE_RECORDS,
      dataOf(json),
      ...MEMBER_RECORDS.slice(1),
    ]);
  });
});

describe("a request that saves nothing", () => {
  /** BOB's open requests, all for CHARLIE's books, as many as one member may have. */
  const atTheCap = Array.from(
    { length: BORROW_MAX_PENDING_PER_BORROWER },
    (_, i) => record(100 + i, BOB, CHARLIE),
  );
  const held = MEMBER_RECORDS[1];
  const duplicate = newBook(held.bookId);

  it.each([
    {
      label: "a create for a book already asked for",
      seed: [...CHARLIE_RECORDS, held],
      call: create(duplicate),
      status: 400,
      code: "DUPLICATE_REQUEST",
    },
    {
      label: "a create at the cap of open requests",
      seed: atTheCap,
      call: create(),
      status: 409,
      code: "TOO_MANY_PENDING_REQUESTS",
    },
    {
      label: "a batch whose only item is already asked for",
      seed: [...CHARLIE_RECORDS, held],
      call: batch([duplicate]),
      status: 200,
      code: "DUPLICATE_REQUEST",
    },
    {
      label: "a batch at the cap of open requests",
      seed: atTheCap,
      call: batch([newBook("new-1")]),
      status: 200,
      code: "TOO_MANY_PENDING_REQUESTS",
    },
  ])("leaves the index as it is: $label", async (c) => {
    await seedIndex(c.seed);
    const before = await kv.get(INDEX_KEY);
    const put = vi.spyOn(kv, "put");

    const { status, json } = await send(c.call, bobToken);

    expect(status).toBe(c.status);
    if (c.status === 200) {
      expect(dataOf(json)).toEqual({
        created: [],
        rejected: [expect.objectContaining({ code: c.code })],
      });
    } else {
      expect(errorCode(json)).toBe(c.code);
    }
    expect(put).not.toHaveBeenCalled();
    expect(await kv.get(INDEX_KEY)).toBe(before);
    await expectPointersMatchIndex();
  });

  // The cap is counted on the list as it was read, before anything is settled.
  it("at the cap, cancelling one request to an unlisted owner cancels the rest and frees the cap", async () => {
    await seedIndex(atTheCap);

    const patched = await send(patchTo(atTheCap[0], CANCELLED), bobToken);

    expect(patched.status).toBe(200);
    expect(await readIndex()).toEqual(atTheCap.map(cancelled));
    expect((await send(create(), bobToken)).status).toBe(201);
  });
});

describe("records of users who are not listed", () => {
  it.each(ROUTES.map(({ label }, route) => ({ label, route })))(
    "leave only the members' own records after repeated writes: $label",
    async ({ route }) => {
      for (let round = 1; round <= 4; round++) {
        const unlisted = makeUserId(round);
        const own = Array.from(
          { length: BORROW_MAX_PENDING_PER_BORROWER },
          (_, i) => record(round * 1000 + i, unlisted, ALICE),
        );
        const target = record(round * 1000 + 900, ALICE, BOB);
        await seedIndex([...(await readIndex()), ...own, target]);
        const calls = [
          create(newBook(`new-${round}`)),
          batch([newBook(`new-${round}`)]),
          patchTo(target, LENT),
        ];

        const { status } = await send(calls[route], bobToken);

        expect(status).toBe(ROUTES[route].status);
        const index = await readIndex();
        expect(
          index.filter((r) => ![ALICE, BOB].includes(r.borrowerId)),
        ).toEqual([]);
        // Only what the members themselves added is left.
        expect(index).toHaveLength(route === 2 ? round : 2 * round);
        await expectPointersMatchIndex();
      }
    },
  );

  it("all leave the index in one create, which deletes a capped number of pointers", async () => {
    const extra = 5;
    const settled = Array.from(
      { length: MAX_SETTLED_POINTER_DELETES + extra },
      (_, i) =>
        record(
          1000 + i,
          makeUserId(1 + Math.floor(i / BORROW_MAX_PENDING_PER_BORROWER)),
          ALICE,
        ),
    );
    await seedIndex(settled);
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
    const deletes = vi.spyOn(kv, "delete");

    const { status, json } = await send(create(), bobToken);

    expect(status).toBe(201);
    expect(await readIndex()).toEqual([dataOf(json)]);
    expect(
      deletes.mock.calls
        .map(([key]) => key)
        .filter((key) => key.startsWith("borrow:")),
    ).toHaveLength(MAX_SETTLED_POINTER_DELETES);
    expect(errorLog.mock.calls).toEqual([
      [
        "BORROW_POINTER_DELETE_CAPPED",
        { settled: settled.length, deleted: MAX_SETTLED_POINTER_DELETES },
      ],
    ]);

    // Its pointer is still there; the record it led to is not.
    const last = settled[settled.length - 1];
    expect(await kv.get(kvKeys.borrow(last.requestId))).not.toBeNull();
    const patched = await send(patchTo(last, REJECTED), aliceToken);
    expect(patched.status).toBe(404);
    expect(errorCode(patched.json)).toBe("REQUEST_NOT_FOUND");
  });
});
