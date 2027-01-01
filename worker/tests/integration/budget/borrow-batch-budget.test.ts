/**
 * KV operation budget — POST /api/family/{id}/borrow/batch.
 *
 * Pins the exact KV reads and writes of one five-book batch, the way
 * borrow-create-budget.test.ts pins the single-book route; that file's header
 * explains each shared key and why the Rate Limiting bindings are injected and
 * DEV_MODE is left out.
 *
 * WHAT IS SPECIFIC TO THE BATCH
 * - READS do not grow with the number of books: 7 in all, of which the handler
 *   does 5 for one owner (family, two member pointers, index, and the caller's
 *   pointer once more after the index write: a request is kept only for a caller
 *   who is still a member). An owner's pointer is read once per DISTINCT listed
 *   owner; the five books here share one owner,
 *   so a per-item read would show up as four extra keys. An owner id that is not
 *   in the family costs no read at all, which the second case pins.
 * - WRITES are n + 1: one pointer per accepted book, then the index ONCE. KV
 *   takes one write per second per key, so an index write per book is the very
 *   thing the route exists to avoid.
 * - ORDER (`writeTrail`): every pointer before the index, because a listed
 *   record without a pointer can be answered by nobody.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import app from "../../../src/index";
import {
  BoolFlag,
  BorrowStatus,
  kvKeys,
  type BorrowRequest,
  type FamilyRecord,
} from "../../../src/kv/schema";
import { authTokenKey, seedAuthToken } from "../../helpers/auth";
import { OUTSIDER, STRANGER, USER1, USER2 } from "../../helpers/ids";
import { watchKvOps } from "../../helpers/kvOps";
import { createMockKV } from "../../helpers/mockKv";
import { createRateLimitBindings } from "../../helpers/rateLimitBindings";

const FAMILY_ID = "abcd-1234";
const CALLER_IP = "10.0.0.21";
const SEEDED_AT = "2026-03-01T12:00:00.000Z";

let kv: KVNamespace;

function book(bookId: string, ownerId = USER2) {
  return { bookId, bookTitle: "Title", bookAuthor: "Author", ownerId };
}

/** Two-member lending family + a 2-entry borrow index; returns the caller's token. */
async function seedFamilyWithBorrowIndex(): Promise<string> {
  const family: FamilyRecord = {
    familyId: FAMILY_ID,
    ownerId: USER1,
    members: [
      { userId: USER1, displayName: "Alice", canLend: BoolFlag.TRUE },
      { userId: USER2, displayName: "Bob", canLend: BoolFlag.TRUE },
    ],
    maxMembers: 2,
    createdAt: SEEDED_AT,
  };
  const records: BorrowRequest[] = ["held-1", "held-2"].map((id) => ({
    ...book(id),
    bookCoverUrl: "",
    requestId: id,
    familyId: FAMILY_ID,
    borrowerId: USER1,
    borrowerName: "Alice",
    status: BorrowStatus.PENDING,
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
  }));
  await kv.put(kvKeys.family(FAMILY_ID), JSON.stringify(family));
  await kv.put(kvKeys.member(USER1), FAMILY_ID);
  await kv.put(kvKeys.member(USER2), FAMILY_ID);
  await kv.put(kvKeys.borrowsByFamily(FAMILY_ID), JSON.stringify(records));
  return seedAuthToken(kv, USER1);
}

/** The measured request, its KV operations and the binding calls it made. */
async function measuredBatch(items: ReturnType<typeof book>[]) {
  const token = await seedFamilyWithBorrowIndex();
  const { bindings, calls } = createRateLimitBindings();
  const ops = watchKvOps(kv);
  const res = await app.request(
    `/api/family/${FAMILY_ID}/borrow/batch`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
        "cf-connecting-ip": CALLER_IP,
      },
      body: JSON.stringify({ items }),
    },
    { KV: kv, ...bindings },
  );
  expect(res.status).toBe(200);
  const { data } = (await res.json()) as {
    data: { created: BorrowRequest[]; rejected: { code: string }[] };
  };
  return { data, ops, calls, tokenKey: await authTokenKey(token) };
}

/** The seven reads of any batch whose listed owner is USER2, in order. */
const expectedReads = (tokenKey: string) => [
  // auth middleware
  tokenKey,
  // handler: the family, the caller's and the owner's pointers, the index
  kvKeys.family(FAMILY_ID),
  kvKeys.member(USER1),
  kvKeys.member(USER2),
  kvKeys.borrowsByFamily(FAMILY_ID),
  // handler, `hasWriterLeft` — the caller's pointer again, after the index write
  kvKeys.member(USER1),
  // accountDeletionGuard, after the handler
  kvKeys.accountDeleting(USER1),
];

beforeEach(() => {
  kv = createMockKV();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("KV budget: POST /api/family/:id/borrow/batch", () => {
  it("performs exactly 7 KV reads and 6 KV writes for five books of one owner", async () => {
    const { data, ops, calls, tokenKey } = await measuredBatch(
      ["a", "b", "c", "d", "e"].map((id) => book(id)),
    );

    expect(data.created).toHaveLength(5);
    expect(ops.getKeys()).toEqual(expectedReads(tokenKey));
    // See the header → "ORDER".
    expect(ops.writeTrail()).toEqual([
      ...data.created.map((r) => `put ${kvKeys.borrow(r.requestId)}`),
      `put ${kvKeys.borrowsByFamily(FAMILY_ID)}`,
    ]);
    expect(ops.deleteKeys()).toEqual([]);

    // One batch is one charge, on the AUTHENTICATED caller (security-ux Invariant 6).
    expect(calls).toEqual([
      { name: "RATE_LIMIT_60_PER_MIN", key: `ratelimit:${CALLER_IP}` },
      {
        name: "RATE_LIMIT_3_PER_MIN",
        key: `ratelimit:user:borrow-batch:${USER1}`,
      },
    ]);
  });

  it("reads nothing for owner ids that are not in the family", async () => {
    const { data, ops, tokenKey } = await measuredBatch([
      book("a"),
      book("b", OUTSIDER),
      book("c", STRANGER),
    ]);

    expect(data.rejected.map((r) => r.code)).toEqual([
      "INVALID_OWNER",
      "INVALID_OWNER",
    ]);
    expect(ops.getKeys()).toEqual(expectedReads(tokenKey));
    expect(ops.writeTrail()).toHaveLength(2);
  });
});
