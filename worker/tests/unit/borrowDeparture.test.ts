import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BorrowStatus,
  BORROW_HISTORY_KEEP,
  kvKeys,
  type BorrowRequest,
} from "../../src/kv/schema";
import {
  BORROW_SETTLE_PAUSE_MS,
  hasWriterLeft,
  settleDepartedMember,
  settleDepartedWriter,
} from "../../src/services/borrowDeparture";
import { ALICE, BOB } from "../helpers/ids";
import { failFirstWriteTo, watchKvOps } from "../helpers/kvOps";
import { createMockKV } from "../helpers/mockKv";

/**
 * The borrow side of a member's departure (`src/services/borrowDeparture.ts`),
 * without HTTP. The routes that call it are covered in
 * tests/integration/borrowDepartureRecheck.test.ts, and what one settlement does
 * to each kind of record in tests/unit/borrowIndex.test.ts.
 *
 * THE RULE. Once a member has left, the family's borrow index keeps no PENDING
 * request they are part of. BOB is the member who has left in every case.
 *
 * A MEMBER WHO IS BACK. A settlement that runs after a pause reads
 * `member:{BOB}` first, and leaves the index alone when it names this family
 * again. Any other answer, a failed read included, settles.
 *
 * TIME. `setTimeout` is faked, so "the pause" is `BORROW_SETTLE_PAUSE_MS` passed
 * to `advanceTimersByTimeAsync`. `afterEach` checks that no timer is left.
 *
 * REFUSED WRITES. `createMockKV()` accepts any number of writes to one key, so a
 * case about a retry makes the index put itself throw. The thrown message names
 * the key, which holds the familyId, to show that it never reaches the log.
 */

const FAMILY_ID = "abcd-1234";
const INDEX_KEY = kvKeys.borrowsByFamily(FAMILY_ID);
const BASE_MS = Date.parse("2026-03-01T12:00:00.000Z");
const PUT_SUMMARY = { name: "Error", kvOp: "PUT", kvStatus: 503 };

let kv: KVNamespace;
let errorLog: ReturnType<typeof vi.spyOn>;

/** BOB's PENDING request for ALICE's book; time grows with `index`. */
function record(
  index: number,
  overrides: Partial<BorrowRequest> = {},
): BorrowRequest {
  const at = new Date(BASE_MS + index * 1000).toISOString();
  return {
    requestId: `request-${index}`,
    familyId: FAMILY_ID,
    borrowerId: BOB,
    borrowerName: "Bob",
    ownerId: ALICE,
    bookId: String(210439468000100 + index),
    bookTitle: `Book ${index}`,
    bookAuthor: "Author",
    bookCoverUrl: "",
    status: BorrowStatus.PENDING,
    createdAt: at,
    updatedAt: at,
    ...overrides,
  };
}

const seedIndex = (records: BorrowRequest[]) =>
  kv.put(INDEX_KEY, JSON.stringify(records));

const readIndex = () => kv.get<BorrowRequest[]>(INDEX_KEY, "json");

/** Refuse every index put. See the header → "REFUSED WRITES". */
function refuseIndexPuts(): void {
  const put = kv.put.bind(kv);
  vi.spyOn(kv, "put").mockImplementation(async (key, value, options) => {
    if (key === INDEX_KEY) {
      throw new Error(`KV PUT failed: 503 Service Unavailable ${key}`);
    }
    await put(key, value, options);
  });
}

const passPause = () => vi.advanceTimersByTimeAsync(BORROW_SETTLE_PAUSE_MS);

/** ALICE's finished loans, one over the cap: the oldest is trimmed by the next index write. */
const overCapHistory = () =>
  Array.from({ length: BORROW_HISTORY_KEEP + 1 }, (_, i) =>
    record(i, {
      borrowerId: ALICE,
      borrowerName: "Alice",
      ownerId: BOB,
      status: BorrowStatus.RETURNED,
    }),
  );

beforeEach(() => {
  kv = createMockKV();
  errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});

afterEach(() => {
  const timersLeft = vi.getTimerCount();
  vi.useRealTimers();
  vi.restoreAllMocks();
  expect(timersLeft).toBe(0);
});

describe("hasWriterLeft", () => {
  it.each([
    { label: "names the family", pointer: FAMILY_ID, expected: false },
    { label: "names another family", pointer: "wxyz-9876", expected: true },
    { label: "is gone", pointer: null, expected: true },
  ])("is $expected when the pointer $label", async ({ pointer, expected }) => {
    if (pointer !== null) await kv.put(kvKeys.member(BOB), pointer);
    const ops = watchKvOps(kv);

    expect(await hasWriterLeft(kv, FAMILY_ID, BOB)).toBe(expected);

    expect(ops.getKeys()).toEqual([kvKeys.member(BOB)]);
    expect(ops.writeTrail()).toEqual([]);
    expect(errorLog).not.toHaveBeenCalled();
  });

  it("counts a pointer read that throws as still a member, and logs a summary only", async () => {
    vi.spyOn(kv, "get").mockRejectedValue(
      new Error(`KV GET failed: 503 Service Unavailable member:${BOB}`),
    );

    expect(await hasWriterLeft(kv, FAMILY_ID, BOB)).toBe(false);

    expect(errorLog.mock.calls).toEqual([
      [
        "BORROW_WRITER_RECHECK_FAILED",
        { err: { name: "Error", kvOp: "GET", kvStatus: 503 } },
      ],
    ]);
  });
});

describe("settleDepartedWriter", () => {
  it("touches KV only once the pause is over, then settles", async () => {
    await seedIndex([record(0)]);
    const ops = watchKvOps(kv);

    const done = settleDepartedWriter(kv, FAMILY_ID, BOB);
    await vi.advanceTimersByTimeAsync(BORROW_SETTLE_PAUSE_MS - 1);
    expect(ops.getKeys()).toEqual([]);
    expect(ops.writeTrail()).toEqual([]);

    await vi.advanceTimersByTimeAsync(1);
    await done;

    expect(await readIndex()).toEqual([]);
    expect(errorLog).not.toHaveBeenCalled();
  });

  it("remembers a loan that its own index write trims", async () => {
    await kv.put(kvKeys.member(ALICE), FAMILY_ID);
    const history = overCapHistory();
    await seedIndex([...history, record(900)]);

    const done = settleDepartedWriter(kv, FAMILY_ID, BOB);
    await passPause();
    await done;

    expect(await kv.get(kvKeys.borrowedBooks(ALICE), "json")).toEqual({
      bookIds: [history[0].bookId],
    });
  });

  it("retries a refused settlement once, after another pause and from a fresh read", async () => {
    await seedIndex([record(0)]);
    failFirstWriteTo(kv, "put", INDEX_KEY);

    const done = settleDepartedWriter(kv, FAMILY_ID, BOB);
    await passPause();
    // Written between the two attempts: only a retry that reads again can keep it.
    const added = record(1, { status: BorrowStatus.LENT });
    await seedIndex([record(0), added]);
    await vi.advanceTimersByTimeAsync(BORROW_SETTLE_PAUSE_MS - 1);
    expect(await readIndex()).toEqual([record(0), added]);
    await vi.advanceTimersByTimeAsync(1);
    await done;

    expect(await readIndex()).toEqual([added]);
    expect(errorLog).not.toHaveBeenCalled();
  });

  it("gives up after the second refusal: resolves, two attempts, one id-free log", async () => {
    await seedIndex([record(0)]);
    refuseIndexPuts();
    const ops = watchKvOps(kv);

    const done = settleDepartedWriter(kv, FAMILY_ID, BOB);
    await vi.advanceTimersByTimeAsync(10 * BORROW_SETTLE_PAUSE_MS);

    await expect(done).resolves.toBeUndefined();
    expect(ops.putKeys()).toEqual([INDEX_KEY, INDEX_KEY]);
    expect(errorLog.mock.calls).toEqual([
      ["BORROW_CLEANUP_FAILED", { err: PUT_SUMMARY }],
    ]);
  });
});

describe("settleDepartedMember", () => {
  /** Run it with a collecting `inBackground`. */
  async function settle(options?: { exclude?: string }) {
    const tasks: Promise<void>[] = [];
    const add = (task: Promise<void>) => void tasks.push(task);
    await settleDepartedMember(kv, FAMILY_ID, BOB, add, options);
    return tasks;
  }

  it("settles before it resolves and hands over one task that needs no pause", async () => {
    await seedIndex([record(0)]);

    const tasks = await settle();

    expect(await readIndex()).toEqual([]);
    expect(tasks).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
    await tasks[0];
    expect(errorLog).not.toHaveBeenCalled();
  });

  it("writes nothing when the index holds nothing of the leaver", async () => {
    await seedIndex([record(0, { borrowerId: ALICE, ownerId: ALICE })]);
    const ops = watchKvOps(kv);

    const tasks = await settle();
    await Promise.all(tasks);

    expect(ops.getKeys()).toEqual([INDEX_KEY]);
    expect(ops.writeTrail()).toEqual([]);
  });

  it("resolves when refused and hands over one task that settles after the pause", async () => {
    await seedIndex([record(0)]);
    failFirstWriteTo(kv, "put", INDEX_KEY);

    const tasks = await settle();

    expect(tasks).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(BORROW_SETTLE_PAUSE_MS - 1);
    expect(await readIndex()).toEqual([record(0)]);
    await vi.advanceTimersByTimeAsync(1);
    await tasks[0];
    expect(await readIndex()).toEqual([]);
    expect(errorLog).not.toHaveBeenCalled();
  });

  it("gives up after the second refusal: two attempts, one id-free log, no rejection", async () => {
    await seedIndex([record(0)]);
    refuseIndexPuts();
    const ops = watchKvOps(kv);

    const tasks = await settle();
    expect(tasks).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(10 * BORROW_SETTLE_PAUSE_MS);

    await expect(tasks[0]).resolves.toBeUndefined();
    expect(ops.putKeys()).toEqual([INDEX_KEY, INDEX_KEY]);
    expect(errorLog.mock.calls).toEqual([
      ["BORROW_CLEANUP_FAILED", { err: PUT_SUMMARY }],
    ]);
  });

  it.each([
    { label: "the first attempt", refuseFirst: false },
    { label: "the retry", refuseFirst: true },
  ])(
    "passes `exclude` on to the trimmed loans of $label",
    async ({ refuseFirst }) => {
      const oldest = overCapHistory()[0].bookId;
      const rememberedWith = async (options?: { exclude?: string }) => {
        kv = createMockKV();
        await kv.put(kvKeys.member(ALICE), FAMILY_ID);
        await seedIndex([...overCapHistory(), record(900)]);
        if (refuseFirst) failFirstWriteTo(kv, "put", INDEX_KEY);
        const tasks = await settle(options);
        if (refuseFirst) await passPause();
        await Promise.all(tasks);
        return kv.get(kvKeys.borrowedBooks(ALICE), "json");
      };

      expect(await rememberedWith()).toEqual({ bookIds: [oldest] });
      expect(await rememberedWith({ exclude: ALICE })).toBeNull();
    },
  );
});

// See the header → "A MEMBER WHO IS BACK".
describe("a settlement that runs after a pause", () => {
  /** Each case returns with one pause left before the named attempt. */
  const attempts: { label: string; start: () => Promise<Promise<void>[]> }[] = [
    {
      label: "the writer's first attempt",
      start: async () => [settleDepartedWriter(kv, FAMILY_ID, BOB)],
    },
    {
      label: "the writer's retry",
      start: async () => {
        failFirstWriteTo(kv, "put", INDEX_KEY);
        const done = settleDepartedWriter(kv, FAMILY_ID, BOB);
        await passPause();
        return [done];
      },
    },
    {
      label: "the departure's retry",
      start: async () => {
        failFirstWriteTo(kv, "put", INDEX_KEY);
        const tasks: Promise<void>[] = [];
        await settleDepartedMember(
          kv,
          FAMILY_ID,
          BOB,
          (task) => void tasks.push(task),
        );
        return tasks;
      },
    },
  ];

  beforeEach(() => seedIndex([record(0)]));

  describe.each(attempts)("$label", ({ start }) => {
    it("leaves the index alone when the user is a member again by then", async () => {
      const tasks = await start();
      await kv.put(kvKeys.member(BOB), FAMILY_ID);
      const gets = vi.spyOn(kv, "get");
      const puts = vi.spyOn(kv, "put");
      gets.mockClear();
      puts.mockClear();

      await passPause();
      await Promise.all(tasks);

      expect(gets.mock.calls.map(([key]) => key)).toEqual([kvKeys.member(BOB)]);
      expect(puts).not.toHaveBeenCalled();
      expect(await readIndex()).toEqual([record(0)]);
      expect(errorLog).not.toHaveBeenCalled();
    });

    it.each([
      { case: "is in another family", pointer: "wxyz-9876" },
      { case: "is in no family", pointer: null },
    ])("settles when the user $case", async ({ pointer }) => {
      const tasks = await start();
      if (pointer !== null) await kv.put(kvKeys.member(BOB), pointer);

      await passPause();
      await Promise.all(tasks);

      expect(await readIndex()).toEqual([]);
      expect(errorLog).not.toHaveBeenCalled();
    });

    it("settles when the pointer cannot be read", async () => {
      const tasks = await start();
      await kv.put(kvKeys.member(BOB), FAMILY_ID);
      const get = kv.get.bind(kv) as (...args: unknown[]) => Promise<unknown>;
      vi.spyOn(kv, "get").mockImplementation((async (...args: unknown[]) => {
        if (args[0] === kvKeys.member(BOB)) {
          throw new Error(`KV GET failed: 503 Service Unavailable ${args[0]}`);
        }
        return get(...args);
      }) as never);

      await passPause();
      await Promise.all(tasks);

      expect(await readIndex()).toEqual([]);
      expect(errorLog).not.toHaveBeenCalled();
    });
  });
});
