/**
 * "A missing snapshot is never rebuilt" (docs/architecture.md → 找不到就不重建) and
 * the partial failures of every multi-step public-shelf write.
 *
 * THE STALE WRITE-BACK. The shelf list is read whole and written whole, with no
 * CAS, so a second device holding a list up to 60 seconds old can put a revoked
 * shelf back on it. The mock KV has no propagation lag, so `REVOCATIONS` keeps the
 * raw list from before the revocation and writes it back by hand: exactly the
 * bytes such a device would write. The snapshot is gone by then, and its absence is
 * the only thing left that says the link was revoked. Every case keeps a second,
 * live shelf beside the revoked one as the control: it proves the save really did
 * refresh snapshots.
 *
 * EXPIRY. The mock never expires a key, so `expireShelf` moves the clock past the
 * deadline and deletes the snapshot, as KV's TTL would. Only Date is faked. An
 * expired shelf writes snapshot first, list second: a failure in between leaves the
 * list saying "expired", so the owner can press again. A live shelf keeps the
 * other order (list first), because there the list is what narrows access.
 *
 * REOPENED ELSEWHERE. A books save that still reads the pre-reopen list sees an
 * expired shelf. It must leave that shelf alone: the old code deleted the snapshot
 * the reopen had just written, and nothing would bring it back. The case puts the
 * fresh list back after the save, which is the list becoming visible everywhere.
 *
 * Failures are injected with `failFirstWriteTo`, so the retry in the same case
 * goes through.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import app from "../../src/index";
import { createMockKV } from "../helpers/mockKv";
import { seedAuthToken } from "../helpers/auth";
import { failFirstWriteTo, watchKvOps } from "../helpers/kvOps";
import { ALICE } from "../helpers/ids";
import {
  BoolFlag,
  kvKeys,
  type BookEntry,
  type PublicShelf,
  type PublicShelvesRecord,
  type UserBooksRecord,
} from "../../src/kv/schema";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

const USER = ALICE;
const SHELVES_PATH = `/api/user/${USER}/public-shelf`;
const LIST_KEY = kvKeys.publicShelves(USER);
const NOW = Date.parse("2026-03-01T12:00:00.000Z");
const DAY_MS = 86_400_000;
const B1 = "210439468000101";
const B2 = "210439468000102";

let kv: KVNamespace;
let authToken: string;

async function call(
  method: string,
  path: string,
  body?: unknown,
): Promise<Response> {
  const init: RequestInit = {
    method,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${authToken}`,
    },
  };
  if (body !== undefined) init.body = JSON.stringify(body);
  return app.request(path, init, { KV: kv, DEV_MODE: "1" });
}

async function dataOf(res: Response, status: number): Promise<Json> {
  expect(res.status).toBe(status);
  return ((await res.json()) as Json).data;
}

async function expectError(
  res: Response,
  status: number,
  code: string,
): Promise<void> {
  expect(res.status).toBe(status);
  expect(((await res.json()) as Json).error.code).toBe(code);
}

function makeBook(bookId: string, isShared: BoolFlag): BookEntry {
  return {
    bookId,
    title: `Title ${bookId}`,
    author: "Author",
    isbn: "",
    coverUrl: "",
    readmooUrl: "",
    category: "",
    isShared,
  };
}

async function createShelf(
  title: string,
  expiresDays: number | null = null,
): Promise<PublicShelf> {
  const res = await call("POST", SHELVES_PATH, { title, expiresDays });
  return (await dataOf(res, 201)).shelf;
}

const shelfPath = (shelf: PublicShelf) => `${SHELVES_PATH}/${shelf.shelfId}`;
const deleteShelf = (shelf: PublicShelf) => call("DELETE", shelfPath(shelf));
const resetShelf = (shelf: PublicShelf) =>
  call("POST", `${shelfPath(shelf)}/reset-token`);
const updateShelf = (shelf: PublicShelf, body: unknown) =>
  call("PUT", shelfPath(shelf), body);

const rawList = () => kv.get(LIST_KEY);
const rawSnapshot = (token: string) => kv.get(kvKeys.publicShelf(token));
const snapshotKey = (shelf: PublicShelf) =>
  kvKeys.publicShelf(shelf.shareToken);

async function writeBack(list: string | null): Promise<void> {
  if (list === null) throw new Error("no list to write back");
  await kv.put(LIST_KEY, list);
}

async function storedShelves(): Promise<PublicShelf[]> {
  const record = await kv.get<PublicShelvesRecord>(LIST_KEY, "json");
  return record?.shelves ?? [];
}

const readLink = (token: string) => call("GET", `/api/public/${token}`);

async function publicBookIds(token: string): Promise<string[]> {
  const data = await dataOf(await readLink(token), 200);
  return data.books.map((b: Json) => b.bookId);
}

/** Both saves un-share B1, so a refreshed snapshot is told apart from an untouched one. */
const BOOKS_SAVES: { save: string; run: () => Promise<Response> }[] = [
  {
    save: "PUT",
    run: () =>
      call("PUT", `/api/user/${USER}/books`, {
        books: [makeBook(B1, BoolFlag.FALSE), makeBook(B2, BoolFlag.TRUE)],
      }),
  },
  {
    save: "PATCH",
    run: () =>
      call("PATCH", `/api/user/${USER}/books`, {
        changes: [{ bookId: B1, isShared: BoolFlag.FALSE }],
      }),
  },
];

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  kv = createMockKV();
  authToken = await seedAuthToken(kv, USER);
  const record: UserBooksRecord = {
    schemaVersion: 1,
    userId: USER,
    displayName: "Alice",
    books: [makeBook(B1, BoolFlag.TRUE), makeBook(B2, BoolFlag.TRUE)],
    lastUpdated: new Date(NOW).toISOString(),
  };
  await kv.put(kvKeys.user(USER), JSON.stringify(record));
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

// ── A revoked shelf written back by a stale list ──────────────

const REVOCATIONS = [
  { how: "deleted", revoke: deleteShelf, status: 204 },
  { how: "reset", revoke: resetShelf, status: 200 },
];

/** Revoke one of two shelves, then put the pre-revocation list back. See the header → "THE STALE WRITE-BACK". */
async function seedWrittenBack({
  revoke,
  status,
}: (typeof REVOCATIONS)[number]): Promise<{
  revoked: PublicShelf;
  control: PublicShelf;
}> {
  const revoked = await createShelf("已撤銷");
  const control = await createShelf("對照");
  expect((await readLink(revoked.shareToken)).status).toBe(200);
  const staleList = await rawList();
  expect((await revoke(revoked)).status).toBe(status);
  await writeBack(staleList);
  expect((await storedShelves())[0].shareToken).toBe(revoked.shareToken);
  return { revoked, control };
}

describe("A revoked shelf that a stale list put back", () => {
  it.each(
    REVOCATIONS.flatMap((revocation) =>
      BOOKS_SAVES.map((save) => ({ ...revocation, ...save })),
    ),
  )("stays a dead link after a books $save when it was $how", async (row) => {
    const { revoked, control } = await seedWrittenBack(row);
    const ops = watchKvOps(kv);

    expect((await row.run()).status).toBe(200);

    expect(ops.writeTrail()).toEqual([
      `put ${kvKeys.user(USER)}`,
      `put ${snapshotKey(control)}`,
    ]);
    expect(await rawSnapshot(revoked.shareToken)).toBeNull();
    await expectError(
      await readLink(revoked.shareToken),
      404,
      "PUBLIC_SHELF_NOT_FOUND",
    );
    expect(await publicBookIds(control.shareToken)).toEqual([B2]);
  });

  const EDITS: { edit: string; body: object }[] = [
    { edit: "title", body: { title: "新名稱" } },
    { edit: "deadline", body: { expiresDays: 30 } },
    { edit: "picks", body: { selectionMode: "explicit", bookIds: [B1] } },
  ];

  it.each(
    REVOCATIONS.flatMap((revocation) =>
      EDITS.map((edit) => ({ ...revocation, ...edit })),
    ),
  )(
    "answers a $edit edit 409 PUBLIC_LINK_MISSING and writes nothing when it was $how",
    async (row) => {
      const { revoked, control } = await seedWrittenBack(row);
      const listBefore = await rawList();
      const ops = watchKvOps(kv);

      const res = await updateShelf(revoked, row.body);

      await expectError(res, 409, "PUBLIC_LINK_MISSING");
      expect(ops.writeTrail()).toEqual([]);
      expect(await rawList()).toBe(listBefore);
      expect(await rawSnapshot(revoked.shareToken)).toBeNull();
      // Control: the same edit of the shelf whose snapshot is there goes through.
      expect((await updateShelf(control, row.body)).status).toBe(200);
    },
  );

  it("can be deleted again", async () => {
    const { revoked, control } = await seedWrittenBack(REVOCATIONS[0]);

    expect((await deleteShelf(revoked)).status).toBe(204);

    expect((await storedShelves()).map((s) => s.shelfId)).toEqual([
      control.shelfId,
    ]);
  });

  it.each(REVOCATIONS)(
    "gets a working link from a reset when it was $how, and the old one stays dead",
    async (row) => {
      const { revoked } = await seedWrittenBack(row);

      const { shelf } = await dataOf(await resetShelf(revoked), 200);

      expect(shelf.shareToken).not.toBe(revoked.shareToken);
      expect(await publicBookIds(shelf.shareToken)).toEqual([B1, B2]);
      expect((await readLink(revoked.shareToken)).status).toBe(404);
      expect((await updateShelf(shelf, { title: "新名稱" })).status).toBe(200);
    },
  );
});

// ── Expired shelves ───────────────────────────────────────────

/** Move past the shelf's deadline and drop its snapshot, as KV's TTL would. */
async function expireShelf(shelf: PublicShelf): Promise<void> {
  if (shelf.expiresAt === null) throw new Error("a permanent shelf");
  vi.setSystemTime(shelf.expiresAt + DAY_MS);
  await kv.delete(snapshotKey(shelf));
}

async function createExpiredShelf(): Promise<PublicShelf> {
  const shelf = await createShelf("七天", 7);
  await expireShelf(shelf);
  expect((await readLink(shelf.shareToken)).status).toBe(404);
  return shelf;
}

const reopen = (shelf: PublicShelf) =>
  updateShelf(shelf, { expiresDays: shelf.expiresDays });

describe("Reopening an expired shelf", () => {
  it("restores the original link for a full period counted from now", async () => {
    const shelf = await createExpiredShelf();

    const { shelf: reopened } = await dataOf(await reopen(shelf), 200);

    expect(reopened).toStrictEqual({
      ...shelf,
      expiresAt: Date.now() + 7 * DAY_MS,
    });
    expect(await publicBookIds(shelf.shareToken)).toEqual([B1, B2]);
  });

  it.each([
    { step: "snapshot", key: (s: PublicShelf) => snapshotKey(s) },
    { step: "list", key: () => LIST_KEY },
  ])(
    "leaves it expired and its link dead when the $step write fails, and works on the next press",
    async ({ key }) => {
      const shelf = await createExpiredShelf();
      const listBefore = await rawList();
      failFirstWriteTo(kv, "put", key(shelf));

      expect((await reopen(shelf)).status).toBe(500);

      expect(await rawList()).toBe(listBefore);
      await expectError(
        await readLink(shelf.shareToken),
        404,
        "PUBLIC_SHELF_NOT_FOUND",
      );

      expect((await reopen(shelf)).status).toBe(200);
      expect(await publicBookIds(shelf.shareToken)).toEqual([B1, B2]);
    },
  );

  it.each([
    { label: "expired", leftMs: -DAY_MS, first: "snapshot" },
    { label: "59 seconds from expiry", leftMs: 59_000, first: "snapshot" },
    { label: "60 seconds from expiry", leftMs: 60_000, first: "list" },
  ])(
    "writes the $first first for a shelf $label",
    async ({ leftMs, first }) => {
      const shelf = await createShelf("七天", 7);
      vi.setSystemTime(shelf.expiresAt! - leftMs);
      const ops = watchKvOps(kv);

      expect((await reopen(shelf)).status).toBe(200);

      const writes = [`put ${snapshotKey(shelf)}`, `put ${LIST_KEY}`];
      expect(ops.writeTrail()).toEqual(
        first === "snapshot" ? writes : writes.reverse(),
      );
    },
  );

  it.each(BOOKS_SAVES)(
    "keeps the link open when a books $save still reads the expired list",
    async ({ run }) => {
      const shelf = await createExpiredShelf();
      const staleList = await rawList();
      expect((await reopen(shelf)).status).toBe(200);
      const freshList = await rawList();
      const snapshot = await rawSnapshot(shelf.shareToken);
      await writeBack(staleList);

      expect((await run()).status).toBe(200);

      expect(await rawSnapshot(shelf.shareToken)).toBe(snapshot);
      await writeBack(freshList);
      // B1 was un-shared by that save: the read side hides it from the old snapshot.
      expect(await publicBookIds(shelf.shareToken)).toEqual([B2]);
    },
  );

  it("lets an expired shelf be renamed without opening its link", async () => {
    const shelf = await createExpiredShelf();

    const { shelf: renamed } = await dataOf(
      await updateShelf(shelf, { title: "新名稱" }),
      200,
    );

    expect(renamed).toStrictEqual({ ...shelf, title: "新名稱" });
    expect(await rawSnapshot(shelf.shareToken)).toBeNull();
    expect((await readLink(shelf.shareToken)).status).toBe(404);
  });

  it("opens only the new link when the shelf was reset while expired", async () => {
    const shelf = await createExpiredShelf();
    const { shelf: reset } = await dataOf(await resetShelf(shelf), 200);
    expect((await readLink(reset.shareToken)).status).toBe(404);

    expect((await reopen(reset)).status).toBe(200);

    expect(await publicBookIds(reset.shareToken)).toEqual([B1, B2]);
    expect((await readLink(shelf.shareToken)).status).toBe(404);
  });
});

// ── Partial failures of the other writes ──────────────────────

describe("A step that fails", () => {
  it("editing a live shelf: a failed list write changes nothing", async () => {
    const shelf = await createShelf("書單");
    const snapshot = await rawSnapshot(shelf.shareToken);
    failFirstWriteTo(kv, "put", LIST_KEY);

    expect((await updateShelf(shelf, { title: "新名稱" })).status).toBe(500);

    expect(await storedShelves()).toStrictEqual([shelf]);
    expect(await rawSnapshot(shelf.shareToken)).toBe(snapshot);
  });

  it("DELETE, list write: the shelf and its link are untouched, and a retry deletes both", async () => {
    const shelf = await createShelf("書單");
    failFirstWriteTo(kv, "put", LIST_KEY);

    expect((await deleteShelf(shelf)).status).toBe(500);
    expect(await storedShelves()).toStrictEqual([shelf]);
    expect((await readLink(shelf.shareToken)).status).toBe(200);

    expect((await deleteShelf(shelf)).status).toBe(204);
    expect((await readLink(shelf.shareToken)).status).toBe(404);
  });

  it("DELETE, snapshot delete: the link is already dead and the shelf is gone", async () => {
    const shelf = await createShelf("書單");
    failFirstWriteTo(kv, "delete", snapshotKey(shelf));

    expect((await deleteShelf(shelf)).status).toBe(500);

    expect(await storedShelves()).toEqual([]);
    expect(await rawSnapshot(shelf.shareToken)).not.toBeNull();
    expect((await readLink(shelf.shareToken)).status).toBe(404);
    await expectError(await deleteShelf(shelf), 404, "SHELF_NOT_FOUND");
  });

  it.each([
    { step: "new snapshot", key: (k: string) => k.startsWith("public:") },
    { step: "list", key: (k: string) => k === LIST_KEY },
  ])(
    "reset-token, $step write: the old link keeps working and no other link opens",
    async ({ key }) => {
      const shelf = await createShelf("書單");
      failFirstWriteTo(kv, "put", key);

      expect((await resetShelf(shelf)).status).toBe(500);

      expect(await storedShelves()).toStrictEqual([shelf]);
      const { keys } = await kv.list({ prefix: "public:" });
      for (const { name } of keys) {
        const token = name.slice("public:".length);
        const expected = token === shelf.shareToken ? 200 : 404;
        expect((await readLink(token)).status).toBe(expected);
      }
      expect(keys.map(({ name }) => name)).toContain(snapshotKey(shelf));
    },
  );

  it("reset-token, old snapshot delete: the old link is dead and the new one works", async () => {
    const shelf = await createShelf("書單");
    failFirstWriteTo(kv, "delete", snapshotKey(shelf));

    expect((await resetShelf(shelf)).status).toBe(500);

    const [stored] = await storedShelves();
    expect(stored.shareToken).not.toBe(shelf.shareToken);
    expect(await rawSnapshot(shelf.shareToken)).not.toBeNull();
    expect((await readLink(shelf.shareToken)).status).toBe(404);
    expect((await readLink(stored.shareToken)).status).toBe(200);
  });
});
