import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import app from "../../src/index";
import { createMockKV, getPutTtl } from "../helpers/mockKv";
import { seedAuthToken } from "../helpers/auth";
import { watchKvOps } from "../helpers/kvOps";
import { createRateLimitBindings } from "../helpers/rateLimitBindings";
import {
  BoolFlag,
  kvKeys,
  type BookEntry,
  type PublicShelf,
  type UserBooksRecord,
  type PublicShelfSnapshot,
  type PublicShelvesRecord,
} from "../../src/kv/schema";
import {
  peekPerUserRateLimit,
  RATE_LIMITED_MESSAGE,
} from "../../src/middleware/rateLimit";
import { PUBLIC_SHELF_WRITE_LIMIT } from "../../src/routes/publicShelf";

/**
 * Public shelves: the four authenticated write handlers (create / update /
 * reset-token / delete), the anonymous `GET /api/public/:shareToken` read, the
 * URL sanitize on both sides, the per-userId write ceiling, the expiry
 * backstop and snapshot liveness. The pointer-key regression suite is
 * `publicShelfPointer.test.ts`.
 *
 * Cover fixtures: `BEACON_HOST` is an attacker-controlled cover host. Every
 * anonymous public-shelf visitor's browser fetches the cover URLs a snapshot
 * carries, so an off-whitelist host that reaches a snapshot is a tracking
 * beacon — the P0 the sanitize chokepoint (`buildSnapshot` in
 * `src/services/publicShelf.ts`) guards. `CONTROL_COVER` is the whitelisted
 * cover of book3 (shared), the control in every sanitize case: the chokepoint
 * must blank ONLY the off-whitelist value, never scrub covers wholesale.
 *
 * Legacy seeding: `seedUserWithShelves` seeds the LEGACY shelf list —
 * `user:{userId}.publicSharing` — with no auth token, for the suites that only
 * exercise the public read path. No `publicshelves:{userId}` pointer key is
 * written, so every case seeded this way pins the UN-MIGRATED owner: the read
 * paths must fall back to this field (`resolvePublicShelves`) and keep such an
 * owner's existing public links working until their first public-shelf write
 * migrates them. Omit `shelves` entirely to seed a record with NO
 * `publicSharing` block (the shape every account carries before it ever
 * creates a public shelf); pass `[]` for a record whose shelves were all
 * removed. It is needed because a snapshot is served only while the owner's
 * shelf list still carries its shelfId under the SAME share token, with a
 * deadline the snapshot does not OUTLIVE — see the liveness suite. A
 * hand-seeded snapshot with no matching shelf list is an orphan and answers
 * 404. `pointerShelves` returns the shelves the AUTHORITATIVE
 * `publicshelves:{userId}` pointer key lists, or `null` when the user has
 * never been migrated to it: since the lost-update fix, this key — not
 * `user:{userId}` — is what the four write handlers write and what every
 * reader resolves first, so assertions about "the shelf list after a write
 * handler ran" belong there. An EMPTY pointer list is the "migrated, no
 * shelves" state — it outranks any legacy field, which is what stops a later
 * books save from re-listing a deleted shelf.
 *
 * Write-side sanitize (coverUrl): a `user:{id}` record written BEFORE the
 * cover-host whitelist shipped can still carry an attacker-chosen coverUrl.
 * The books write paths scrub it only on the owner's NEXT sync — but the three
 * snapshot-minting public-shelf handlers hand that raw record straight to the
 * snapshot writer, so without the sanitize inside `buildSnapshot` any of them
 * could publish a fresh beaconing `public:{shareToken}` snapshot for a record
 * whose owner never syncs books again. One case per minting handler; the
 * books-sync refresh path is covered under "PUT /api/user/:id/books
 * side-effect". WRITE side only: every case starts from a poisoned
 * `user:{id}` record and pins that the snapshot is MINTED clean; the READ
 * side — a snapshot already STORED poisoned, which no write path can reach any
 * more — is the read-side scrub suite that follows each write-side one.
 * `poisonStoredCover` writes an off-whitelist cover DIRECTLY into the stored
 * `user:{userId}` record, bypassing every books handler — the shape of a
 * record poisoned before the whitelist existed. It targets book1, which is
 * SHARED and therefore a candidate for publication; book3 keeps CONTROL_COVER.
 *
 * Write-side sanitize (readmooUrl): twin of the coverUrl chokepoint suite for
 * the OTHER attacker-controlled URL field. A `user:{id}` record written BEFORE
 * the Readmoo domain whitelist shipped can still carry an off-whitelist
 * `readmooUrl`, which the PWA renders as a clickable `<a href>` — a phishing /
 * arbitrary-redirect lure served to anonymous strangers under a legitimate
 * book title. The three snapshot-minting handlers hand `buildSnapshot` a RAW
 * record read, so without the sanitize inside it any of them would publish a
 * fresh poisoned snapshot for a record whose owner never syncs books again.
 * `poisonStoredReadmooUrl` mirrors `poisonStoredCover` for the link (book3
 * keeps its whitelisted link). The chokepoint sanitizes the two URL fields
 * independently: a blanked link must not take the book's legitimate cover
 * down with it; the expected cover is read back off the shared fixture so the
 * two cannot drift.
 *
 * Chokepoint proofs (both write-side suites): the handler writes no books
 * record, so the poison is still sitting in `user:{id}` — the snapshot is
 * clean because of the chokepoint, not because something scrubbed KV first.
 * The update case checks the new title to prove the snapshot really was
 * rebuilt from the poisoned record — a handler that skipped the rewrite would
 * leave the pre-poison snapshot and pass the URL assertions for the wrong
 * reason.
 *
 * Read-side scrub (coverUrl): read-side twin of the write-side suite, and not
 * a duplicate of it: the write-side chokepoint only governs snapshots minted
 * AFTER the whitelist shipped. One minted BEFORE it keeps its attacker-chosen
 * coverUrl until the shelf is refreshed — and a PERMANENT snapshot has no TTL
 * and may never be refreshed at all, so it would beacon every anonymous
 * visitor indefinitely. The PWA's CSP `img-src` does not close that:
 * `_headers` only takes effect on a host that parses it, and self-hosting the
 * PWA elsewhere is a documented selling point. So the scrub happens on the way
 * out, as a response transform: the handler keeps its zero-KV-write invariant
 * and the stored snapshot is NOT repaired.
 *
 * Read-side scrub (readmooUrl): the same argument for the link — a PERMANENT
 * snapshot minted before the whitelist would keep offering anonymous visitors
 * a clickable lure indefinitely, and no CSP substitutes for this one:
 * `img-src` never constrained a navigation.
 *
 * Read-side fixtures (both scrub suites): `storedBooks` is the books the
 * STORED snapshot carries — one per URL shape the scrub has to answer for:
 * book1 poisoned before the whitelist existed, book3 whitelisted (the control
 * that must survive byte-identical), and a scraper placeholder with an empty
 * value. It is derived from the shared fixture, so a `BookEntry` field change
 * breaks there too. `seedPoisonedSnapshot` seeds the poisoned PERMANENT
 * snapshot DIRECTLY into `public:{shareToken}`, bypassing every write path on
 * purpose: `buildSnapshot` would have blanked the URL, so no handler alive
 * today can produce this state — only a snapshot minted before the whitelist
 * shipped carries it. The pointer key is seeded alongside it because the
 * liveness guard 404s any snapshot the owner's CURRENT shelf list does not
 * back, and a `user:{id}` record holding those same books as shared because the
 * current-sharing filter 404s a missing record and hides a book the record does
 * not share (#461); without both the request would never reach the scrub for
 * these books, passing the "no beacon / phishing host in the body" assertions
 * for entirely the wrong reason. Anti-tautology anchor: the response is clean
 * because THIS handler scrubbed it, not because something rewrote KV first. A
 * lazy repair write would also hand an anonymous stranger a key to have
 * written. (DEV_MODE elides the per-IP counter put — see the scope caveat in
 * `helpers/kvOps.ts`; the trail is the handler's own writes.)
 *
 * Per-userId write ceiling: the four authenticated write handlers share ONE
 * per-userId counter, so a single account cannot drain the Worker's daily KV
 * write quota by rotating source addresses — reset-token alone costs 4 KV
 * operations per call. These cases run WITHOUT DEV_MODE, which every other
 * case in this file sets: DEV_MODE short-circuits `enforcePerUserRateLimit`,
 * so the ceiling would never fire. Setup that must not spend the budget still
 * goes through the DEV_MODE helpers on purpose. `PUBLIC_SHELF_WRITE_LIMIT` is
 * the very options object the four `enforcePerUserRateLimit` call sites in
 * `src/routes/publicShelf.ts` spread, imported rather than copied — so the
 * boundary cases (last write admitted, next one refused) track any change to
 * the ceiling instead of silently drifting from it; the counter KEY is
 * likewise always derived through the production key builder
 * (`peekPerUserRateLimit`). The suite's `prodRequest` is `request` WITHOUT
 * `DEV_MODE`, so the live limiters run — and WITH the Rate Limiting bindings
 * a production deploy carries, so the per-IP tier is counted by the platform
 * instead of falling back to a KV counter; the `public-shelf` ceiling under
 * test is hourly, so it has no binding at all and stays on KV by design. Its
 * `WRITE_ENDPOINTS` table holds the four write endpoints of USER_ID, each
 * acting on an existing shelf; `token` is a parameter so the same table can
 * drive the ceiling cases and the auth-ordering cases (no token → 401, someone
 * else's token → 403).
 *
 * Non-object bodies (#239): a JSON body that parses but is not an object
 * carries no fields, so create and update read it as `{}` — before that, a
 * bare `null` threw on `body.title` and answered 500. The rows are the JSON
 * spellings of every non-object value; the response must equal the `{}`
 * body's, exactly.
 *
 * Expiry backstop: KV TTL is the primary expiry mechanism, but a snapshot can
 * outlive its shelf (e.g. reset-token's final delete failed) — and this mock
 * KV never expires a key at all, which is exactly the orphan situation the
 * handler's own `expiresAt` check has to answer for. The suite's
 * `seedSnapshot` seeds a snapshot AND the live shelf backing it, so every row
 * isolates the `expiresAt` boundary: with a live shelf, a 404 can only come
 * from the deadline, never from the liveness guard (which would 404 a
 * permanent snapshot whose shelf is gone — see the liveness suite).
 *
 * Snapshot liveness (legacy owner): a snapshot can outlive the shelf it
 * belongs to — its share token is rotated, its shelf deleted, or the whole
 * account removed while the `public:` key survives a failed cleanup write. For
 * a PERMANENT snapshot (`expiresAt: null`) nothing else can ever retire it —
 * no KV TTL, no deadline — so it would stay publicly readable forever. The
 * handler therefore validates EVERY surviving snapshot against the owner's
 * CURRENT shelf list on read (since the pointer-key fix; it used to skip
 * time-limited ones) and answers exactly like a token that never existed.
 * Every case in that suite seeds the shelf list through the LEGACY
 * `user:{userId}.publicSharing` field and writes NO pointer key, so the whole
 * describe doubles as the un-migrated owner's coverage: their links must keep
 * resolving through the fallback, whose one `user:{userId}` read also feeds the
 * current-sharing filter (#461), so a hit costs the same three reads as a
 * migrated owner's.
 *
 * Liveness fixtures: `convertedShelfEntry` is the SAME shelf after the owner
 * converted it to time-limited — identical shelfId and share token, only a
 * deadline added; the deadline is in the FUTURE on purpose (the shelf is
 * perfectly alive), so a 404 can only come from the permanent snapshot
 * contradicting the record, never from expiry. That is the one orphan the
 * record still points straight at: reached when the update handler rewrote
 * the record to time-limited and its snapshot rewrite failed, leaving a
 * TTL-less permanent snapshot under the live token — which would otherwise
 * outlive, and contradict, the owner's own setting. `timedShelfEntry` is a
 * time-limited shelf whose deadline the CALLER pins, so the shelf entry and
 * the snapshot it backs can carry the byte-same `expiresAt`. The guard is
 * MONOTONIC rather than strict: an equal — or earlier — snapshot deadline is
 * live, while one that OUTLIVES the shelf answers 404, which is what the
 * "converted to time-limited" orphan row (permanent snapshot, time-limited
 * shelf) relies on; the four-way table lives in `publicShelfPointer.test.ts`.
 * `ORPHAN_CASES` lists every way a permanent snapshot can outlive the shelf it
 * belongs to; the snapshot itself is identical in all of them — only the
 * owner's record differs, which is exactly what the guard reads. The read
 * path stays side-effect free: a stranger must never be able to drive a KV
 * write, so the dead snapshot is refused, not cleaned up (handler scope only —
 * see `watchKvOps`).
 *
 * Liveness, migrated and time-limited: when the update handler's snapshot
 * rewrite SUCCEEDS on a permanent → time-limited conversion, the stored
 * snapshot carries the new deadline, so the liveness guard is out of the
 * picture and the conversion is invisible to readers — driven through the
 * API, not hand-seeded, so a handler that stopped rewriting the snapshot
 * fails. That owner IS migrated (the create handler wrote the pointer key), so
 * the guard resolves the shelf list from `publicshelves:{id}` alone and never
 * falls back to the books record; `user:{id}` is read once AFTER the guard, for
 * the current-sharing filter (#461). The guard now runs for a time-limited
 * snapshot too, and the pinned four-key read trail (with the deletion mark, #468) is what the hit costs. The
 * old guard skipped time-limited snapshots entirely; it now validates every surviving
 * one: with the un-migrated owner's list seeded and LIVE, the answer is still
 * 200 and only the read trail shows the guard ran. A deliberately pinned
 * behaviour change: a time-limited snapshot with a live deadline and no shelf
 * list backing it at all was admitted by the old permanent-only guard until
 * KV TTL / expiresAt eventually retired it; the guard now covers every
 * snapshot, so it is dead on arrival.
 *
 * Books-sync refresh (scope, named honestly): the books-side coverUrl case
 * covers the REFRESH path only — a poisoned cover arriving in a PUT body,
 * which `parseBooks` already blanks before the record is stored, so the
 * refreshed snapshot inherits a clean value. It is defence in depth rather
 * than the chokepoint's own failing check: a record poisoned BEFORE the
 * whitelist shipped never passes through there, and is covered by the "Public
 * snapshot coverUrl sanitize" suite.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

let kv: KVNamespace;

const USER_ID = "a".repeat(64);
const OTHER_USER_ID = "b".repeat(64);
const AUTH_TOKEN = "f".repeat(64);
const OTHER_AUTH_TOKEN = "e".repeat(64);

function request(
  method: string,
  path: string,
  opts?: { body?: string; token?: string },
) {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (opts?.token) headers["Authorization"] = `Bearer ${opts.token}`;
  const init: RequestInit = { method, headers };
  if (opts?.body) init.body = opts.body;
  return app.request(path, init, { KV: kv, DEV_MODE: "1" });
}

/** An attacker-controlled cover host — a tracking beacon if it reaches a snapshot.
 *  See the header → "Cover fixtures". */
const BEACON_HOST = "evil.example.com";
const BEACON_COVER = `https://${BEACON_HOST}/beacon.gif`;

/** Whitelisted cover of book3 (shared): the control in every sanitize case.
 *  See the header → "Cover fixtures". */
const CONTROL_COVER = "https://cdn.readmoo.com/cover3.jpg";

function sampleBooks(): UserBooksRecord["books"] {
  return [
    {
      bookId: "book1",
      title: "Shared Book",
      author: "Author A",
      isbn: "111",
      coverUrl: "https://cdn.readmoo.com/cover1.jpg",
      readmooUrl: "https://readmoo.com/book/book1",
      category: "fiction",
      isShared: BoolFlag.TRUE,
    },
    {
      bookId: "book2",
      title: "Private Book",
      author: "Author B",
      isbn: "222",
      coverUrl: "https://cdn.readmoo.com/cover2.jpg",
      readmooUrl: "https://readmoo.com/book/book2",
      category: "non-fiction",
      isShared: BoolFlag.FALSE,
    },
    {
      bookId: "book3",
      title: "Another Shared",
      author: "Author C",
      isbn: "333",
      coverUrl: CONTROL_COVER,
      readmooUrl: "https://readmoo.com/book/book3",
      category: "fiction",
      isShared: BoolFlag.TRUE,
    },
  ];
}

async function seedUser(userId: string, token: string) {
  const record: UserBooksRecord = {
    schemaVersion: 1,
    userId,
    displayName: "Test User",
    books: sampleBooks(),
    lastUpdated: new Date().toISOString(),
  };
  await kv.put(kvKeys.user(userId), JSON.stringify(record));
  await seedAuthToken(kv, userId, { token });
}

/** Seed the LEGACY shelf list (no pointer key ⇒ an UN-MIGRATED owner); omit
 *  `shelves` for no `publicSharing` block. See the header → "Legacy seeding". */
async function seedUserWithShelves(userId: string, shelves?: PublicShelf[]) {
  const record: UserBooksRecord = {
    schemaVersion: 1,
    userId,
    displayName: "Test User",
    books: sampleBooks(),
    lastUpdated: new Date().toISOString(),
    publicSharing: shelves ? { shelves } : undefined,
  };
  await kv.put(kvKeys.user(userId), JSON.stringify(record));
}

/** Seed `user:{userId}` holding exactly these books, for a hand-seeded snapshot.
 *  See the header → "Read-side fixtures". */
async function seedBooksRecord(userId: string, books: BookEntry[]) {
  const record: UserBooksRecord = {
    schemaVersion: 1,
    userId,
    displayName: "Test User",
    books,
    lastUpdated: new Date().toISOString(),
  };
  await kv.put(kvKeys.user(userId), JSON.stringify(record));
}

/** The shelves the AUTHORITATIVE pointer key lists, or `null` if never migrated.
 *  See the header → "Legacy seeding". */
async function pointerShelves(userId: string): Promise<PublicShelf[] | null> {
  const pointer = await kv.get<PublicShelvesRecord>(
    kvKeys.publicShelves(userId),
    "json",
  );
  return pointer ? pointer.shelves : null;
}

async function seedMember(userId: string, familyId: string) {
  await kv.put(kvKeys.member(userId), familyId);
}

async function createShelf(
  userId: string,
  token: string,
  opts?: { title?: string; expiresDays?: number | null; bookIds?: string[] },
): Promise<Json> {
  const body = {
    title: opts?.title ?? "我的公開書櫃",
    expiresDays: opts?.expiresDays !== undefined ? opts.expiresDays : 30,
    ...(opts?.bookIds && { selectionMode: "explicit", bookIds: opts.bookIds }),
  };
  const res = await request("POST", `/api/user/${userId}/public-shelf`, {
    body: JSON.stringify(body),
    token,
  });
  return { res, json: (await res.json()) as Json };
}

beforeEach(() => {
  kv = createMockKV();
});

// ── POST /api/user/:id/public-shelf ───────────────────────────

describe("POST /api/user/:id/public-shelf", () => {
  it("creates a shelf and returns 201 with correct fields", async () => {
    await seedUser(USER_ID, AUTH_TOKEN);

    const { res, json } = await createShelf(USER_ID, AUTH_TOKEN);

    expect(res.status).toBe(201);
    expect(json.data.shelf.shelfId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
    expect(json.data.shelf.shareToken).toMatch(/^[a-f0-9]{32}$/);
    expect(json.data.shelf.title).toBe("我的公開書櫃");
    expect(json.data.shelf.expiresDays).toBe(30);
    expect(json.data.shelf.selectionMode).toBe("all-shared");
    expect(json.data.shelf.createdAt).toBeTypeOf("number");
    expect(json.data.shelf.expiresAt).toBeTypeOf("number");
  });

  it("writes a public snapshot with only shared books", async () => {
    await seedUser(USER_ID, AUTH_TOKEN);

    const { json } = await createShelf(USER_ID, AUTH_TOKEN);
    const token = json.data.shelf.shareToken;

    const snapshot = (await kv.get(
      kvKeys.publicShelf(token),
      "json",
    )) as PublicShelfSnapshot;
    expect(snapshot).not.toBeNull();
    expect(snapshot.books).toHaveLength(2);
    expect(
      snapshot.books.every((b: Json) => b.isShared === BoolFlag.TRUE),
    ).toBe(true);
    expect(snapshot.title).toBe("我的公開書櫃");
  });

  it("creates a permanent shelf (expiresDays=null)", async () => {
    await seedUser(USER_ID, AUTH_TOKEN);

    const { res, json } = await createShelf(USER_ID, AUTH_TOKEN, {
      expiresDays: null,
    });

    expect(res.status).toBe(201);
    expect(json.data.shelf.expiresDays).toBeNull();
    expect(json.data.shelf.expiresAt).toBeNull();

    const snapshot = (await kv.get(
      kvKeys.publicShelf(json.data.shelf.shareToken),
      "json",
    )) as PublicShelfSnapshot;
    expect(snapshot.expiresAt).toBeNull();
  });

  it("returns 400 for empty title", async () => {
    await seedUser(USER_ID, AUTH_TOKEN);

    const res = await request("POST", `/api/user/${USER_ID}/public-shelf`, {
      body: JSON.stringify({ title: "", expiresDays: 30 }),
      token: AUTH_TOKEN,
    });

    expect(res.status).toBe(400);
    const json = (await res.json()) as Json;
    expect(json.error.code).toBe("INVALID_TITLE");
  });

  it("returns 400 for invalid expiresDays", async () => {
    await seedUser(USER_ID, AUTH_TOKEN);

    const res = await request("POST", `/api/user/${USER_ID}/public-shelf`, {
      body: JSON.stringify({ title: "Test", expiresDays: 15 }),
      token: AUTH_TOKEN,
    });

    expect(res.status).toBe(400);
    const json = (await res.json()) as Json;
    expect(json.error.code).toBe("INVALID_EXPIRES_DAYS");
  });

  it("returns 401 without auth token", async () => {
    await seedUser(USER_ID, AUTH_TOKEN);

    const res = await request("POST", `/api/user/${USER_ID}/public-shelf`, {
      body: JSON.stringify({ title: "Test", expiresDays: 30 }),
    });

    expect(res.status).toBe(401);
  });

  it("returns 403 when token belongs to different user", async () => {
    await seedUser(USER_ID, AUTH_TOKEN);
    await seedUser(OTHER_USER_ID, OTHER_AUTH_TOKEN);

    const res = await request("POST", `/api/user/${USER_ID}/public-shelf`, {
      body: JSON.stringify({ title: "Test", expiresDays: 30 }),
      token: OTHER_AUTH_TOKEN,
    });

    expect(res.status).toBe(403);
  });

  it("creates five shelves of mixed types, each with its own link, and answers the sixth 409", async () => {
    await seedUser(USER_ID, AUTH_TOKEN);
    const expected: { token: string; bookIds: string[] }[] = [];
    for (const [i, bookIds] of [
      null,
      ["book1"],
      null,
      ["book3"],
      ["book3", "book1"],
    ].entries()) {
      const { res, json } = await createShelf(USER_ID, AUTH_TOKEN, {
        title: `書單 ${i + 1}`,
        bookIds: bookIds ?? undefined,
      });
      expect(res.status).toBe(201);
      expected.push({
        token: json.data.shelf.shareToken,
        // The snapshot follows the owner's book order, not the order of the picks.
        bookIds: ["book1", "book3"].filter(
          (id) => bookIds?.includes(id) ?? true,
        ),
      });
    }
    const listBefore = await kv.get(kvKeys.publicShelves(USER_ID));

    const { res, json } = await createShelf(USER_ID, AUTH_TOKEN, {
      title: "第六份",
    });

    expect(res.status).toBe(409);
    expect(json.error.code).toBe("MAX_SHELVES_REACHED");
    expect(await kv.get(kvKeys.publicShelves(USER_ID))).toBe(listBefore);
    expect((await pointerShelves(USER_ID))?.map((s) => s.title)).toEqual([
      "書單 1",
      "書單 2",
      "書單 3",
      "書單 4",
      "書單 5",
    ]);
    for (const { token, bookIds } of expected) {
      const page = await request("GET", `/api/public/${token}`);
      expect(page.status).toBe(200);
      const { data } = (await page.json()) as Json;
      expect(data.books.map((b: Json) => b.bookId)).toEqual(bookIds);
    }
  });

  it("counts an expired shelf against the limit, and deleting one frees a place", async () => {
    await seedUser(USER_ID, AUTH_TOKEN);
    for (let i = 0; i < 5; i += 1) await createShelf(USER_ID, AUTH_TOKEN);
    const shelves = (await pointerShelves(USER_ID)) ?? [];
    shelves[0].expiresAt = Date.now() - 1;
    await kv.put(kvKeys.publicShelves(USER_ID), JSON.stringify({ shelves }));

    expect((await createShelf(USER_ID, AUTH_TOKEN)).res.status).toBe(409);

    const deleted = await request(
      "DELETE",
      `/api/user/${USER_ID}/public-shelf/${shelves[0].shelfId}`,
      { token: AUTH_TOKEN },
    );
    expect(deleted.status).toBe(204);
    expect((await createShelf(USER_ID, AUTH_TOKEN)).res.status).toBe(201);
  });

  it("returns 400 when user has no books record", async () => {
    await seedAuthToken(kv, USER_ID, { token: AUTH_TOKEN });

    const { res, json } = await createShelf(USER_ID, AUTH_TOKEN);

    expect(res.status).toBe(400);
    expect(json.error.code).toBe("USER_NOT_FOUND");
  });
});

// ── GET /api/user/:id/public-shelf ────────────────────────────

describe("GET /api/user/:id/public-shelf", () => {
  it("returns empty shelves when none exist", async () => {
    await seedUser(USER_ID, AUTH_TOKEN);

    const res = await request("GET", `/api/user/${USER_ID}/public-shelf`, {
      token: AUTH_TOKEN,
    });

    expect(res.status).toBe(200);
    const json = (await res.json()) as Json;
    expect(json.data).toEqual({
      shelves: [],
      maxShelves: 5,
      accessCodeSupported: BoolFlag.TRUE,
    });
  });

  it("returns existing shelf", async () => {
    await seedUser(USER_ID, AUTH_TOKEN);
    await createShelf(USER_ID, AUTH_TOKEN);

    const res = await request("GET", `/api/user/${USER_ID}/public-shelf`, {
      token: AUTH_TOKEN,
    });

    expect(res.status).toBe(200);
    const json = (await res.json()) as Json;
    expect(json.data.shelves).toHaveLength(1);
    expect(json.data.shelves[0].title).toBe("我的公開書櫃");
    expect(json.data.maxShelves).toBe(5);
  });

  it("returns 401 without auth", async () => {
    const res = await request("GET", `/api/user/${USER_ID}/public-shelf`);
    expect(res.status).toBe(401);
  });

  it("returns 403 for other user", async () => {
    await seedUser(USER_ID, AUTH_TOKEN);
    await seedUser(OTHER_USER_ID, OTHER_AUTH_TOKEN);

    const res = await request("GET", `/api/user/${USER_ID}/public-shelf`, {
      token: OTHER_AUTH_TOKEN,
    });
    expect(res.status).toBe(403);
  });
});

// ── PUT /api/user/:id/public-shelf/:shelfId ───────────────────

describe("PUT /api/user/:id/public-shelf/:shelfId", () => {
  it("updates title and reflects in snapshot", async () => {
    await seedUser(USER_ID, AUTH_TOKEN);
    const { json: created } = await createShelf(USER_ID, AUTH_TOKEN);
    const shelfId = created.data.shelf.shelfId;
    const shareToken = created.data.shelf.shareToken;

    const res = await request(
      "PUT",
      `/api/user/${USER_ID}/public-shelf/${shelfId}`,
      {
        body: JSON.stringify({ title: "新標題" }),
        token: AUTH_TOKEN,
      },
    );

    expect(res.status).toBe(200);
    const json = (await res.json()) as Json;
    expect(json.data.shelf.title).toBe("新標題");

    const snapshot = (await kv.get(
      kvKeys.publicShelf(shareToken),
      "json",
    )) as PublicShelfSnapshot;
    expect(snapshot.title).toBe("新標題");
  });

  it("updates expiresDays and recalculates expiresAt from now", async () => {
    await seedUser(USER_ID, AUTH_TOKEN);
    const { json: created } = await createShelf(USER_ID, AUTH_TOKEN, {
      expiresDays: 30,
    });
    const shelfId = created.data.shelf.shelfId;

    const before = Date.now();
    const res = await request(
      "PUT",
      `/api/user/${USER_ID}/public-shelf/${shelfId}`,
      {
        body: JSON.stringify({ expiresDays: 90 }),
        token: AUTH_TOKEN,
      },
    );
    const after = Date.now();

    expect(res.status).toBe(200);
    const json = (await res.json()) as Json;
    expect(json.data.shelf.expiresDays).toBe(90);
    const expectedMin = before + 90 * 86_400_000;
    const expectedMax = after + 90 * 86_400_000;
    expect(json.data.shelf.expiresAt).toBeGreaterThanOrEqual(expectedMin);
    expect(json.data.shelf.expiresAt).toBeLessThanOrEqual(expectedMax);
  });

  it("returns 400 when neither title nor expiresDays provided", async () => {
    await seedUser(USER_ID, AUTH_TOKEN);
    const { json: created } = await createShelf(USER_ID, AUTH_TOKEN);

    const res = await request(
      "PUT",
      `/api/user/${USER_ID}/public-shelf/${created.data.shelf.shelfId}`,
      {
        body: JSON.stringify({}),
        token: AUTH_TOKEN,
      },
    );

    expect(res.status).toBe(400);
    const json = (await res.json()) as Json;
    expect(json.error.code).toBe("INVALID_PAYLOAD");
  });

  it("returns 404 for non-existent shelfId", async () => {
    await seedUser(USER_ID, AUTH_TOKEN);

    const fakeShelfId = "12345678-1234-4123-8123-123456789abc";
    const res = await request(
      "PUT",
      `/api/user/${USER_ID}/public-shelf/${fakeShelfId}`,
      {
        body: JSON.stringify({ title: "Test" }),
        token: AUTH_TOKEN,
      },
    );

    expect(res.status).toBe(404);
    const json = (await res.json()) as Json;
    expect(json.error.code).toBe("SHELF_NOT_FOUND");
  });
});

// ── POST /api/user/:id/public-shelf/:shelfId/reset-token ──────

describe("POST reset-token", () => {
  it("generates a new token different from old one", async () => {
    await seedUser(USER_ID, AUTH_TOKEN);
    const { json: created } = await createShelf(USER_ID, AUTH_TOKEN);
    const shelfId = created.data.shelf.shelfId;
    const oldToken = created.data.shelf.shareToken;

    const res = await request(
      "POST",
      `/api/user/${USER_ID}/public-shelf/${shelfId}/reset-token`,
      {
        token: AUTH_TOKEN,
      },
    );

    expect(res.status).toBe(200);
    const json = (await res.json()) as Json;
    expect(json.data.shelf.shareToken).not.toBe(oldToken);
    expect(json.data.shelf.shareToken).toMatch(/^[a-f0-9]{32}$/);
    expect(json.data.shelf.shelfId).toBe(shelfId);
  });

  it("deletes old token KV and creates new one", async () => {
    await seedUser(USER_ID, AUTH_TOKEN);
    const { json: created } = await createShelf(USER_ID, AUTH_TOKEN);
    const shelfId = created.data.shelf.shelfId;
    const oldToken = created.data.shelf.shareToken;

    const res = await request(
      "POST",
      `/api/user/${USER_ID}/public-shelf/${shelfId}/reset-token`,
      {
        token: AUTH_TOKEN,
      },
    );
    const json = (await res.json()) as Json;
    const newToken = json.data.shelf.shareToken;

    const oldSnapshot = await kv.get(kvKeys.publicShelf(oldToken));
    expect(oldSnapshot).toBeNull();

    const newSnapshot = (await kv.get(
      kvKeys.publicShelf(newToken),
      "json",
    )) as PublicShelfSnapshot;
    expect(newSnapshot).not.toBeNull();
    expect(newSnapshot.books).toHaveLength(2);
  });

  it("returns 404 for non-existent shelfId", async () => {
    await seedUser(USER_ID, AUTH_TOKEN);

    const fakeShelfId = "12345678-1234-4123-8123-123456789abc";
    const res = await request(
      "POST",
      `/api/user/${USER_ID}/public-shelf/${fakeShelfId}/reset-token`,
      {
        token: AUTH_TOKEN,
      },
    );

    expect(res.status).toBe(404);
  });
});

// ── Public snapshot coverUrl sanitize (buildSnapshot chokepoint) ─
// WRITE side only. See the header → "Write-side sanitize (coverUrl)".

describe("Public snapshot coverUrl sanitize", () => {
  /** Poison book1's stored cover DIRECTLY, bypassing every books handler.
   *  See the header → "Write-side sanitize (coverUrl)". */
  async function poisonStoredCover(userId: string): Promise<void> {
    const record = await kv.get<UserBooksRecord>(kvKeys.user(userId), "json");
    if (!record) throw new Error(`no seeded books record for ${userId}`);
    const target = record.books.find((b) => b.bookId === "book1");
    if (!target) throw new Error("fixture no longer contains book1");
    target.coverUrl = BEACON_COVER;
    await kv.put(kvKeys.user(userId), JSON.stringify(record));
  }

  async function readSnapshot(
    shareToken: string,
  ): Promise<PublicShelfSnapshot> {
    const snapshot = await kv.get<PublicShelfSnapshot>(
      kvKeys.publicShelf(shareToken),
      "json",
    );
    if (!snapshot) throw new Error(`no snapshot stored for ${shareToken}`);
    return snapshot;
  }

  function coverOf(
    snapshot: PublicShelfSnapshot,
    bookId: string,
  ): string | undefined {
    return snapshot.books.find((b) => b.bookId === bookId)?.coverUrl;
  }

  /** Poisoned book published with a blank cover; the control one untouched. */
  function expectSanitized(snapshot: PublicShelfSnapshot): void {
    expect(coverOf(snapshot, "book1")).toBe("");
    expect(coverOf(snapshot, "book3")).toBe(CONTROL_COVER);
  }

  /** Nothing an anonymous visitor receives mentions the beacon host. */
  async function expectPublicReadClean(shareToken: string): Promise<void> {
    const res = await request("GET", `/api/public/${shareToken}`);
    expect(res.status).toBe(200);
    expect(await res.text()).not.toContain(BEACON_HOST);
  }

  it("blanks a poisoned coverUrl when create mints the shelf's first snapshot", async () => {
    await seedUser(USER_ID, AUTH_TOKEN);
    await poisonStoredCover(USER_ID);

    const { res, json } = await createShelf(USER_ID, AUTH_TOKEN);
    expect(res.status).toBe(201);
    const shareToken = json.data.shelf.shareToken;

    expectSanitized(await readSnapshot(shareToken));
    await expectPublicReadClean(shareToken);

    // The poison is still in `user:{id}`: clean because of the chokepoint.
    // See the header → "Chokepoint proofs".
    const record = await kv.get<UserBooksRecord>(kvKeys.user(USER_ID), "json");
    const stored = record?.books.find((b) => b.bookId === "book1");
    expect(stored?.coverUrl).toBe(BEACON_COVER);
  });

  it("blanks a poisoned coverUrl when update rewrites the snapshot", async () => {
    await seedUser(USER_ID, AUTH_TOKEN);
    const { json: created } = await createShelf(USER_ID, AUTH_TOKEN);
    const { shelfId, shareToken } = created.data.shelf;

    // Poisoned AFTER the shelf exists, so only the update's snapshot rewrite
    // can carry the value onto the public surface.
    await poisonStoredCover(USER_ID);

    const res = await request(
      "PUT",
      `/api/user/${USER_ID}/public-shelf/${shelfId}`,
      { body: JSON.stringify({ title: "新標題" }), token: AUTH_TOKEN },
    );
    expect(res.status).toBe(200);

    const snapshot = await readSnapshot(shareToken);
    // Proves the snapshot was rebuilt from the poisoned record.
    // See the header → "Chokepoint proofs".
    expect(snapshot.title).toBe("新標題");
    expectSanitized(snapshot);
    await expectPublicReadClean(shareToken);
  });

  it("blanks a poisoned coverUrl when reset-token republishes under the new token", async () => {
    await seedUser(USER_ID, AUTH_TOKEN);
    const { json: created } = await createShelf(USER_ID, AUTH_TOKEN);
    const { shelfId, shareToken: oldToken } = created.data.shelf;

    await poisonStoredCover(USER_ID);

    const res = await request(
      "POST",
      `/api/user/${USER_ID}/public-shelf/${shelfId}/reset-token`,
      { token: AUTH_TOKEN },
    );
    expect(res.status).toBe(200);
    const newToken = ((await res.json()) as Json).data.shelf.shareToken;
    expect(newToken).not.toBe(oldToken);

    // `readSnapshot` throws when the new token has no snapshot, so reaching the
    // assertions proves this handler minted a fresh one from the raw record.
    expectSanitized(await readSnapshot(newToken));
    await expectPublicReadClean(newToken);
  });
});

// ── GET /api/public/:shareToken — coverUrl read-side scrub ────
// See the header → "Read-side scrub (coverUrl)".

describe("GET /api/public/:shareToken — coverUrl read-side scrub", () => {
  const SHARE_TOKEN = "beadbeadbeadbeadbeadbeadbeadbead";
  const SHELF_ID = "12345678-1234-4123-8123-123456789abc";
  const SNAPSHOT_TITLE = "永久公開書櫃";
  const CREATED_AT = Date.parse("2026-02-01T00:00:00.000Z");
  const NO_COVER_BOOK_ID = "book-nocover";

  /** The stored snapshot's books: poisoned book1, control book3, an empty cover.
   *  See the header → "Read-side fixtures". */
  function storedBooks(): BookEntry[] {
    const shared = sampleBooks().filter((b) => b.isShared === BoolFlag.TRUE);
    const poisoned = shared.find((b) => b.bookId === "book1");
    const control = shared.find((b) => b.bookId === "book3");
    if (!poisoned || !control) {
      throw new Error("fixture no longer carries book1 + book3 as shared");
    }
    poisoned.coverUrl = BEACON_COVER;
    return [
      poisoned,
      control,
      { ...control, bookId: NO_COVER_BOOK_ID, title: "No Cover", coverUrl: "" },
    ];
  }

  /** Seed the poisoned PERMANENT snapshot DIRECTLY, plus the pointer key and books record
   *  backing it. See the header → "Read-side fixtures". */
  async function seedPoisonedSnapshot(): Promise<void> {
    const snapshot: PublicShelfSnapshot = {
      userId: USER_ID,
      shelfId: SHELF_ID,
      title: SNAPSHOT_TITLE,
      books: storedBooks(),
      createdAt: CREATED_AT,
      expiresAt: null,
    };
    await kv.put(kvKeys.publicShelf(SHARE_TOKEN), JSON.stringify(snapshot));

    const pointer: PublicShelvesRecord = {
      shelves: [
        {
          shelfId: SHELF_ID,
          shareToken: SHARE_TOKEN,
          title: SNAPSHOT_TITLE,
          expiresDays: null,
          createdAt: CREATED_AT,
          expiresAt: null,
          selectionMode: "all-shared",
        },
      ],
    };
    await kv.put(kvKeys.publicShelves(USER_ID), JSON.stringify(pointer));
    await seedBooksRecord(USER_ID, storedBooks());
  }

  /** The anonymous read, RAW body kept — a host leaks through any field. */
  async function fetchPublicShelf(): Promise<{ body: string; json: Json }> {
    const res = await request("GET", `/api/public/${SHARE_TOKEN}`);
    expect(res.status).toBe(200);
    const body = await res.text();
    return { body, json: JSON.parse(body) as Json };
  }

  function servedBook(json: Json, bookId: string): Json | undefined {
    return json.data.books.find((b: Json) => b.bookId === bookId);
  }

  async function storedCover(bookId: string): Promise<string | undefined> {
    const snapshot = await kv.get<PublicShelfSnapshot>(
      kvKeys.publicShelf(SHARE_TOKEN),
      "json",
    );
    return snapshot?.books.find((b) => b.bookId === bookId)?.coverUrl;
  }

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    {
      label: "blanks a beacon cover a pre-whitelist snapshot still stores",
      bookId: "book1",
      served: "",
    },
    {
      label: "returns the whitelisted cover beside it byte-identical",
      bookId: "book3",
      served: CONTROL_COVER,
    },
    {
      label: "leaves an empty placeholder cover empty",
      bookId: NO_COVER_BOOK_ID,
      served: "",
    },
  ])("$label", async ({ bookId, served }) => {
    // One seeded snapshot carries all three shapes, so each row also proves the
    // scrub is per-BOOK — never a wholesale blanking of the response.
    await seedPoisonedSnapshot();

    const { json } = await fetchPublicShelf();

    expect(servedBook(json, bookId)?.coverUrl).toBe(served);
  });

  it("keeps the poisoned book itself, with every field but its cover intact", async () => {
    await seedPoisonedSnapshot();
    const poisoned = storedBooks()[0];

    const { json } = await fetchPublicShelf();

    // Sanitize, never drop: the visitor still sees the book (id, title, and the
    // rest byte-identical), it just renders as the normal no-cover state.
    expect(servedBook(json, "book1")).toEqual({ ...poisoned, coverUrl: "" });
  });

  it("leaks the beacon host nowhere in the response body", async () => {
    await seedPoisonedSnapshot();

    const { body } = await fetchPublicShelf();

    // Not in a cover, not in a title, not in a stray carried-over field.
    expect(body).not.toContain(BEACON_HOST);
  });

  it("returns every non-cover field of the snapshot unchanged", async () => {
    await seedPoisonedSnapshot();

    const { json } = await fetchPublicShelf();

    expect(json.data.title).toBe(SNAPSHOT_TITLE);
    expect(json.data.createdAt).toBe(CREATED_AT);
    expect(json.data.expiresAt).toBeNull();
    // A one-to-one map: no book dropped, none reordered, nothing filtered out.
    expect(json.data.books.map((b: Json) => b.bookId)).toEqual([
      "book1",
      "book3",
      NO_COVER_BOOK_ID,
    ]);
  });

  it("scrubs on the way out only — the stored snapshot keeps the poison and the handler writes nothing", async () => {
    await seedPoisonedSnapshot();
    const ops = watchKvOps(kv);

    const { json } = await fetchPublicShelf();

    expect(servedBook(json, "book1")?.coverUrl).toBe("");
    // Anti-tautology anchor: clean because THIS handler scrubbed it, KV untouched.
    // See the header → "Read-side fixtures".
    expect(await storedCover("book1")).toBe(BEACON_COVER);
    expect(ops.writeTrail()).toEqual([]);
  });
});

// ── Public snapshot readmooUrl sanitize (buildSnapshot chokepoint) ─
// WRITE side only. See the header → "Write-side sanitize (readmooUrl)".

describe("Public snapshot readmooUrl sanitize", () => {
  const PHISHING_HOST = "phish.example.com";
  const PHISHING_LINK = `https://${PHISHING_HOST}/login`;
  /** book3's whitelisted link from `sampleBooks()` — the control that survives. */
  const CONTROL_LINK = "https://readmoo.com/book/book3";

  /** Poison book1's stored link DIRECTLY, bypassing every books handler.
   *  See the header → "Write-side sanitize (readmooUrl)". */
  async function poisonStoredReadmooUrl(userId: string): Promise<void> {
    const record = await kv.get<UserBooksRecord>(kvKeys.user(userId), "json");
    if (!record) throw new Error(`no seeded books record for ${userId}`);
    const target = record.books.find((b) => b.bookId === "book1");
    if (!target) throw new Error("fixture no longer contains book1");
    target.readmooUrl = PHISHING_LINK;
    await kv.put(kvKeys.user(userId), JSON.stringify(record));
  }

  async function readSnapshot(
    shareToken: string,
  ): Promise<PublicShelfSnapshot> {
    const snapshot = await kv.get<PublicShelfSnapshot>(
      kvKeys.publicShelf(shareToken),
      "json",
    );
    if (!snapshot) throw new Error(`no snapshot stored for ${shareToken}`);
    return snapshot;
  }

  function linkOf(
    snapshot: PublicShelfSnapshot,
    bookId: string,
  ): string | undefined {
    return snapshot.books.find((b) => b.bookId === bookId)?.readmooUrl;
  }

  /** Poisoned book published with a blank link; the control one untouched. */
  function expectSanitized(snapshot: PublicShelfSnapshot): void {
    expect(linkOf(snapshot, "book1")).toBe("");
    expect(linkOf(snapshot, "book3")).toBe(CONTROL_LINK);
  }

  /** Nothing an anonymous visitor receives mentions the phishing host. */
  async function expectPublicReadClean(shareToken: string): Promise<void> {
    const res = await request("GET", `/api/public/${shareToken}`);
    expect(res.status).toBe(200);
    expect(await res.text()).not.toContain(PHISHING_HOST);
  }

  it("blanks a poisoned readmooUrl when create mints the shelf's first snapshot", async () => {
    await seedUser(USER_ID, AUTH_TOKEN);
    await poisonStoredReadmooUrl(USER_ID);

    const { res, json } = await createShelf(USER_ID, AUTH_TOKEN);
    expect(res.status).toBe(201);
    const shareToken = json.data.shelf.shareToken;

    expectSanitized(await readSnapshot(shareToken));
    await expectPublicReadClean(shareToken);

    // The poison is still in `user:{id}`: clean because of the chokepoint.
    // See the header → "Chokepoint proofs".
    const record = await kv.get<UserBooksRecord>(kvKeys.user(USER_ID), "json");
    const stored = record?.books.find((b) => b.bookId === "book1");
    expect(stored?.readmooUrl).toBe(PHISHING_LINK);
  });

  it("blanks a poisoned readmooUrl when update rewrites the snapshot", async () => {
    await seedUser(USER_ID, AUTH_TOKEN);
    const { json: created } = await createShelf(USER_ID, AUTH_TOKEN);
    const { shelfId, shareToken } = created.data.shelf;

    // Poisoned AFTER the shelf exists, so only the update's snapshot rewrite
    // can carry the value onto the public surface.
    await poisonStoredReadmooUrl(USER_ID);

    const res = await request(
      "PUT",
      `/api/user/${USER_ID}/public-shelf/${shelfId}`,
      { body: JSON.stringify({ title: "新標題" }), token: AUTH_TOKEN },
    );
    expect(res.status).toBe(200);

    const snapshot = await readSnapshot(shareToken);
    // Proves the snapshot was rebuilt from the poisoned record.
    // See the header → "Chokepoint proofs".
    expect(snapshot.title).toBe("新標題");
    expectSanitized(snapshot);
    await expectPublicReadClean(shareToken);
  });

  it("blanks a poisoned readmooUrl when reset-token republishes under the new token", async () => {
    await seedUser(USER_ID, AUTH_TOKEN);
    const { json: created } = await createShelf(USER_ID, AUTH_TOKEN);
    const { shelfId, shareToken: oldToken } = created.data.shelf;

    await poisonStoredReadmooUrl(USER_ID);

    const res = await request(
      "POST",
      `/api/user/${USER_ID}/public-shelf/${shelfId}/reset-token`,
      { token: AUTH_TOKEN },
    );
    expect(res.status).toBe(200);
    const newToken = ((await res.json()) as Json).data.shelf.shareToken;
    expect(newToken).not.toBe(oldToken);

    // `readSnapshot` throws when the new token has no snapshot, so reaching the
    // assertions proves this handler minted a fresh one from the raw record.
    expectSanitized(await readSnapshot(newToken));
    await expectPublicReadClean(newToken);
  });

  it("keeps the whitelisted cover of the same book while blanking only its link", async () => {
    await seedUser(USER_ID, AUTH_TOKEN);
    await poisonStoredReadmooUrl(USER_ID);

    const { json } = await createShelf(USER_ID, AUTH_TOKEN);
    const snapshot = await readSnapshot(json.data.shelf.shareToken);

    // The two URL fields are sanitized independently; the cover comes off the
    // fixture. See the header → "Write-side sanitize (readmooUrl)".
    const fixtureCover = sampleBooks().find(
      (b) => b.bookId === "book1",
    )?.coverUrl;
    expect(fixtureCover).toBeTruthy();
    const published = snapshot.books.find((b) => b.bookId === "book1");
    expect(published?.coverUrl).toBe(fixtureCover);
    expect(published?.readmooUrl).toBe("");
    expect(published?.title).toBe("Shared Book");
  });
});

// ── GET /api/public/:shareToken — readmooUrl read-side scrub ──
// See the header → "Read-side scrub (readmooUrl)".

describe("GET /api/public/:shareToken — readmooUrl read-side scrub", () => {
  const SHARE_TOKEN = "cafecafecafecafecafecafecafecafe";
  const SHELF_ID = "87654321-4321-4321-8321-cba987654321";
  const SNAPSHOT_TITLE = "永久公開書櫃";
  const CREATED_AT = Date.parse("2026-02-01T00:00:00.000Z");
  const NO_LINK_BOOK_ID = "book-nolink";

  const PHISHING_HOST = "phish.example.com";
  const PHISHING_LINK = `https://${PHISHING_HOST}/login`;
  /** book3's whitelisted link from `sampleBooks()` — the control that survives. */
  const CONTROL_LINK = "https://readmoo.com/book/book3";

  /** The stored snapshot's books: poisoned book1, control book3, an empty link.
   *  See the header → "Read-side fixtures". */
  function storedBooks(): BookEntry[] {
    const shared = sampleBooks().filter((b) => b.isShared === BoolFlag.TRUE);
    const poisoned = shared.find((b) => b.bookId === "book1");
    const control = shared.find((b) => b.bookId === "book3");
    if (!poisoned || !control) {
      throw new Error("fixture no longer carries book1 + book3 as shared");
    }
    poisoned.readmooUrl = PHISHING_LINK;
    return [
      poisoned,
      control,
      { ...control, bookId: NO_LINK_BOOK_ID, title: "No Link", readmooUrl: "" },
    ];
  }

  /** Seed the poisoned PERMANENT snapshot DIRECTLY, plus the pointer key and books record
   *  backing it. See the header → "Read-side fixtures". */
  async function seedPoisonedSnapshot(): Promise<void> {
    const snapshot: PublicShelfSnapshot = {
      userId: USER_ID,
      shelfId: SHELF_ID,
      title: SNAPSHOT_TITLE,
      books: storedBooks(),
      createdAt: CREATED_AT,
      expiresAt: null,
    };
    await kv.put(kvKeys.publicShelf(SHARE_TOKEN), JSON.stringify(snapshot));

    const pointer: PublicShelvesRecord = {
      shelves: [
        {
          shelfId: SHELF_ID,
          shareToken: SHARE_TOKEN,
          title: SNAPSHOT_TITLE,
          expiresDays: null,
          createdAt: CREATED_AT,
          expiresAt: null,
          selectionMode: "all-shared",
        },
      ],
    };
    await kv.put(kvKeys.publicShelves(USER_ID), JSON.stringify(pointer));
    await seedBooksRecord(USER_ID, storedBooks());
  }

  /** The anonymous read, RAW body kept — a host leaks through any field. */
  async function fetchPublicShelf(): Promise<{ body: string; json: Json }> {
    const res = await request("GET", `/api/public/${SHARE_TOKEN}`);
    expect(res.status).toBe(200);
    const body = await res.text();
    return { body, json: JSON.parse(body) as Json };
  }

  function servedBook(json: Json, bookId: string): Json | undefined {
    return json.data.books.find((b: Json) => b.bookId === bookId);
  }

  async function storedLink(bookId: string): Promise<string | undefined> {
    const snapshot = await kv.get<PublicShelfSnapshot>(
      kvKeys.publicShelf(SHARE_TOKEN),
      "json",
    );
    return snapshot?.books.find((b) => b.bookId === bookId)?.readmooUrl;
  }

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    {
      label: "blanks a phishing link a pre-whitelist snapshot still stores",
      bookId: "book1",
      served: "",
    },
    {
      label: "returns the whitelisted link beside it byte-identical",
      bookId: "book3",
      served: CONTROL_LINK,
    },
    {
      label: "leaves an empty placeholder link empty",
      bookId: NO_LINK_BOOK_ID,
      served: "",
    },
  ])("$label", async ({ bookId, served }) => {
    // One seeded snapshot carries all three shapes, so each row also proves the
    // scrub is per-BOOK — never a wholesale blanking of the response.
    await seedPoisonedSnapshot();

    const { json } = await fetchPublicShelf();

    expect(servedBook(json, bookId)?.readmooUrl).toBe(served);
  });

  it("keeps the poisoned book itself, with every field but its link intact", async () => {
    await seedPoisonedSnapshot();
    const poisoned = storedBooks()[0];

    const { json } = await fetchPublicShelf();

    // Sanitize, never drop: the visitor still sees the book (id, title, cover
    // and the rest byte-identical), the link just renders as unavailable.
    expect(servedBook(json, "book1")).toEqual({ ...poisoned, readmooUrl: "" });
  });

  it("leaks the phishing host nowhere in the response body", async () => {
    await seedPoisonedSnapshot();

    const { body } = await fetchPublicShelf();

    // Not in a link, not in a title, not in a stray carried-over field.
    expect(body).not.toContain(PHISHING_HOST);
  });

  it("returns every non-book field of the snapshot unchanged", async () => {
    await seedPoisonedSnapshot();

    const { json } = await fetchPublicShelf();

    expect(json.data.title).toBe(SNAPSHOT_TITLE);
    expect(json.data.createdAt).toBe(CREATED_AT);
    expect(json.data.expiresAt).toBeNull();
    // A one-to-one map: no book dropped, none reordered, nothing filtered out.
    expect(json.data.books.map((b: Json) => b.bookId)).toEqual([
      "book1",
      "book3",
      NO_LINK_BOOK_ID,
    ]);
  });

  it("scrubs on the way out only — the stored snapshot keeps the poison and the handler writes nothing", async () => {
    await seedPoisonedSnapshot();
    const ops = watchKvOps(kv);

    const { json } = await fetchPublicShelf();

    expect(servedBook(json, "book1")?.readmooUrl).toBe("");
    // Anti-tautology anchor: clean because THIS handler scrubbed it, KV untouched.
    // See the header → "Read-side fixtures".
    expect(await storedLink("book1")).toBe(PHISHING_LINK);
    expect(ops.writeTrail()).toEqual([]);
  });
});

// ── DELETE /api/user/:id/public-shelf/:shelfId ────────────────

describe("DELETE /api/user/:id/public-shelf/:shelfId", () => {
  it("empties the pointer key and deletes the snapshot without touching user:{id}", async () => {
    await seedUser(USER_ID, AUTH_TOKEN);
    const { json: created } = await createShelf(USER_ID, AUTH_TOKEN);
    const shelfId = created.data.shelf.shelfId;
    const shareToken = created.data.shelf.shareToken;
    const recordBefore = await kv.get(kvKeys.user(USER_ID));

    const res = await request(
      "DELETE",
      `/api/user/${USER_ID}/public-shelf/${shelfId}`,
      {
        token: AUTH_TOKEN,
      },
    );

    expect(res.status).toBe(204);

    // An EMPTY pointer list ("migrated, no shelves") outranks any legacy field.
    // See the header → "Legacy seeding".
    expect(await pointerShelves(USER_ID)).toEqual([]);

    // The books record is not a shelf-list writer anymore: byte-unchanged.
    expect(await kv.get(kvKeys.user(USER_ID))).toBe(recordBefore);

    const snapshot = await kv.get(kvKeys.publicShelf(shareToken));
    expect(snapshot).toBeNull();
  });

  it("returns 404 for non-existent shelfId", async () => {
    await seedUser(USER_ID, AUTH_TOKEN);

    const fakeShelfId = "12345678-1234-4123-8123-123456789abc";
    const res = await request(
      "DELETE",
      `/api/user/${USER_ID}/public-shelf/${fakeShelfId}`,
      {
        token: AUTH_TOKEN,
      },
    );

    expect(res.status).toBe(404);
  });
});

// ── Per-userId public-shelf write ceiling ─────────────────────
// See the header → "Per-userId write ceiling".

/** The production ceiling options, imported rather than copied.
 *  See the header → "Per-userId write ceiling". */
const {
  scope: WRITE_SCOPE,
  max: WRITE_MAX,
  windowSec: WRITE_WINDOW_SECONDS,
} = PUBLIC_SHELF_WRITE_LIMIT;

/** Exactly mid-window, so the counter cannot roll over mid-test. */
const PINNED_WRITE_NOW = Date.parse("2026-01-01T00:30:00.000Z");

describe("Public shelf per-userId write ceiling", () => {
  /** {@link request} WITHOUT `DEV_MODE`, with the production bindings injected.
   *  See the header → "Per-userId write ceiling". */
  async function prodRequest(
    method: string,
    path: string,
    opts?: { body?: string; token?: string },
  ): Promise<Response> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (opts?.token) headers["Authorization"] = `Bearer ${opts.token}`;
    const init: RequestInit = { method, headers };
    if (opts?.body) init.body = opts.body;
    return app.request(path, init, {
      KV: kv,
      ...createRateLimitBindings().bindings,
    });
  }

  const createBody = (title = "共用額度") =>
    JSON.stringify({ title, expiresDays: 30 });

  /** `token` is always explicit — an omitted one means "send no credentials". */
  function createWrite(token: string | undefined, title?: string) {
    return prodRequest("POST", `/api/user/${USER_ID}/public-shelf`, {
      body: createBody(title),
      token,
    });
  }

  /** Counter key of the user's CURRENT window, via the production builder. */
  async function writeCounterKey(userId: string): Promise<string> {
    const reading = await peekPerUserRateLimit(kv, {
      userId,
      scope: WRITE_SCOPE,
      max: WRITE_MAX,
      windowSec: WRITE_WINDOW_SECONDS,
    });
    return reading.key;
  }

  /** Writes charged to the account so far, or null if never charged. */
  async function writesCharged(userId: string): Promise<number | null> {
    const raw = await kv.get(await writeCounterKey(userId));
    return raw === null ? null : parseInt(raw, 10);
  }

  /** Every public-shelf counter key currently in KV, whatever the userId. */
  async function counterKeys(): Promise<string[]> {
    const listed = await kv.list();
    return listed.keys
      .map((k: { name: string }) => k.name)
      .filter((name: string) =>
        name.startsWith(`ratelimit:user:${WRITE_SCOPE}:`),
      );
  }

  /** Pre-spend `used` slots — far cheaper than 30 real writes. */
  async function spendWriteBudget(userId: string, used: number): Promise<void> {
    await kv.put(await writeCounterKey(userId), String(used), {
      expirationTtl: WRITE_WINDOW_SECONDS * 2,
    });
  }

  /** USER_ID's four write endpoints on an existing shelf; `token` lets one table
   *  drive the ceiling and auth-ordering cases (401 / 403). */
  const WRITE_ENDPOINTS: {
    label: string;
    call: (shelfId: string, token?: string) => Promise<Response>;
  }[] = [
    {
      label: "POST create",
      call: (_shelfId, token) => createWrite(token, "另一個書櫃"),
    },
    {
      label: "PUT update",
      call: (shelfId, token) =>
        prodRequest("PUT", `/api/user/${USER_ID}/public-shelf/${shelfId}`, {
          body: JSON.stringify({ title: "新標題" }),
          token,
        }),
    },
    {
      label: "POST reset-token",
      call: (shelfId, token) =>
        prodRequest(
          "POST",
          `/api/user/${USER_ID}/public-shelf/${shelfId}/reset-token`,
          { token },
        ),
    },
    {
      label: "DELETE",
      call: (shelfId, token) =>
        prodRequest("DELETE", `/api/user/${USER_ID}/public-shelf/${shelfId}`, {
          token,
        }),
    },
  ];

  /** Seed a user plus one shelf without spending any of the live budget. */
  async function seedUserWithShelf(): Promise<Json> {
    await seedUser(USER_ID, AUTH_TOKEN);
    const { json } = await createShelf(USER_ID, AUTH_TOKEN);
    return json.data.shelf;
  }

  beforeEach(() => {
    // Pin Date (timers stay real) so the 1-hour window cannot roll over between
    // seeding the counter and the request under test.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(PINNED_WRITE_NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("charges one slot per write and keeps the counter self-expiring", async () => {
    await seedUser(USER_ID, AUTH_TOKEN);

    const res = await createWrite(AUTH_TOKEN);

    expect(res.status).toBe(201);
    expect(await writesCharged(USER_ID)).toBe(1);
    // Without a TTL the counter would live in KV forever.
    expect(getPutTtl(kv, await writeCounterKey(USER_ID))).toBe(
      WRITE_WINDOW_SECONDS * 2,
    );
  });

  it.each(WRITE_ENDPOINTS)(
    "refuses $label with 429 once the shared window is spent",
    async ({ call }) => {
      const shelf = await seedUserWithShelf();
      await spendWriteBudget(USER_ID, WRITE_MAX);

      const res = await call(shelf.shelfId, AUTH_TOKEN);

      expect(res.status).toBe(429);
      const json = (await res.json()) as Json;
      expect(json.error.code).toBe("RATE_LIMITED");
      expect(json.error.message).toBe(RATE_LIMITED_MESSAGE);
      // The pinned clock sits exactly mid-window, so the back-off hint is half
      // the window — which also pins the window length end to end.
      expect(json.error.retryAfter).toBe(WRITE_WINDOW_SECONDS / 2);
      expect(res.headers.get("Retry-After")).toBe(
        String(json.error.retryAfter),
      );
      // A refused write must not extend the window.
      expect(await writesCharged(USER_ID)).toBe(WRITE_MAX);
    },
  );

  it("admits the last write the window has room for and refuses the next", async () => {
    const shelf = await seedUserWithShelf();
    await spendWriteBudget(USER_ID, WRITE_MAX - 1);

    const lastAllowed = await prodRequest(
      "PUT",
      `/api/user/${USER_ID}/public-shelf/${shelf.shelfId}`,
      { body: JSON.stringify({ title: "剛好用完" }), token: AUTH_TOKEN },
    );
    expect(lastAllowed.status).toBe(200);
    expect(await writesCharged(USER_ID)).toBe(WRITE_MAX);

    const overCeiling = await prodRequest(
      "PUT",
      `/api/user/${USER_ID}/public-shelf/${shelf.shelfId}`,
      { body: JSON.stringify({ title: "超過額度" }), token: AUTH_TOKEN },
    );
    expect(overCeiling.status).toBe(429);
  });

  it("counts create, update, reset-token and delete against ONE shared window", async () => {
    await seedUser(USER_ID, AUTH_TOKEN);
    await spendWriteBudget(USER_ID, WRITE_MAX - 4);

    const created = await createWrite(AUTH_TOKEN);
    expect(created.status).toBe(201);
    const shelfId = ((await created.json()) as Json).data.shelf.shelfId;

    const updated = await prodRequest(
      "PUT",
      `/api/user/${USER_ID}/public-shelf/${shelfId}`,
      { body: JSON.stringify({ title: "改名" }), token: AUTH_TOKEN },
    );
    expect(updated.status).toBe(200);

    const reset = await prodRequest(
      "POST",
      `/api/user/${USER_ID}/public-shelf/${shelfId}/reset-token`,
      { token: AUTH_TOKEN },
    );
    expect(reset.status).toBe(200);

    const removed = await prodRequest(
      "DELETE",
      `/api/user/${USER_ID}/public-shelf/${shelfId}`,
      { token: AUTH_TOKEN },
    );
    expect(removed.status).toBe(204);

    // Four different handlers, one counter.
    expect(await writesCharged(USER_ID)).toBe(WRITE_MAX);

    // The user now holds zero shelves, so this create is legal on every count
    // except the shared window — which is exactly what the scope enforces.
    const refused = await createWrite(AUTH_TOKEN, "超額的新書櫃");
    expect(refused.status).toBe(429);

    expect(await pointerShelves(USER_ID)).toEqual([]);
  });

  it("leaves the share token and its snapshot untouched when reset-token is refused", async () => {
    const shelf = await seedUserWithShelf();
    const snapshotBefore = await kv.get(kvKeys.publicShelf(shelf.shareToken));
    await spendWriteBudget(USER_ID, WRITE_MAX);

    const res = await prodRequest(
      "POST",
      `/api/user/${USER_ID}/public-shelf/${shelf.shelfId}/reset-token`,
      { token: AUTH_TOKEN },
    );
    expect(res.status).toBe(429);

    const shelves = await pointerShelves(USER_ID);
    expect(shelves?.[0].shareToken).toBe(shelf.shareToken);
    expect(await kv.get(kvKeys.publicShelf(shelf.shareToken))).toBe(
      snapshotBefore,
    );

    // ...and no snapshot was minted under a fresh token either.
    const listed = await kv.list();
    const snapshots = listed.keys.filter((k: { name: string }) =>
      k.name.startsWith("public:"),
    );
    expect(snapshots).toHaveLength(1);
  });

  it("keeps the shelf when a delete is refused", async () => {
    const shelf = await seedUserWithShelf();
    await spendWriteBudget(USER_ID, WRITE_MAX);

    const res = await prodRequest(
      "DELETE",
      `/api/user/${USER_ID}/public-shelf/${shelf.shelfId}`,
      { token: AUTH_TOKEN },
    );
    expect(res.status).toBe(429);

    expect(await pointerShelves(USER_ID)).toHaveLength(1);
    expect(await kv.get(kvKeys.publicShelf(shelf.shareToken))).not.toBeNull();
  });

  it("charges a write that is rejected later by validation", async () => {
    // The ceiling runs before body parsing, so a malformed-body flood costs the
    // attacker budget just like a valid one.
    await seedUser(USER_ID, AUTH_TOKEN);

    const res = await prodRequest("POST", `/api/user/${USER_ID}/public-shelf`, {
      body: JSON.stringify({ title: "", expiresDays: 30 }),
      token: AUTH_TOKEN,
    });

    expect(res.status).toBe(400);
    expect(((await res.json()) as Json).error.code).toBe("INVALID_TITLE");
    expect(await writesCharged(USER_ID)).toBe(1);
  });

  // Every non-object JSON body must answer exactly like `{}` (#239).
  // See the header → "Non-object bodies".
  const NON_OBJECT_BODIES: [string, string][] = [
    ["null", "null"],
    ["a number", "5"],
    ["a string", '"x"'],
    ["a boolean", "true"],
    ["an empty array", "[]"],
    ["an array holding a would-be body", '[{"title":"陣列裡的書櫃"}]'],
  ];

  // Contract copy — the missing-title / no-fields answers in
  // src/routes/publicShelf.ts (en dash in "1–60").
  const MISSING_TITLE = {
    error: { code: "INVALID_TITLE", message: "Title must be 1–60 characters" },
  };
  const NO_FIELDS = {
    error: {
      code: "INVALID_PAYLOAD",
      message: "At least one of title or expiresDays is required",
    },
  };

  it.each(NON_OBJECT_BODIES)(
    "answers create with %s body like an empty object: 400 INVALID_TITLE, charged",
    async (_label, body) => {
      await seedUser(USER_ID, AUTH_TOKEN);
      const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});

      const res = await prodRequest(
        "POST",
        `/api/user/${USER_ID}/public-shelf`,
        {
          body,
          token: AUTH_TOKEN,
        },
      );

      expect(res.status).toBe(400);
      expect(await res.json()).toEqual(MISSING_TITLE);
      // Charge-before-parse is unchanged: the ceiling ran first.
      expect(await writesCharged(USER_ID)).toBe(1);
      expect(errorLog).not.toHaveBeenCalled();
      expect(await pointerShelves(USER_ID)).toBeNull();

      // Positive companion: the `{}` body gets the very same answer.
      const empty = await prodRequest(
        "POST",
        `/api/user/${USER_ID}/public-shelf`,
        { body: "{}", token: AUTH_TOKEN },
      );
      expect(empty.status).toBe(400);
      expect(await empty.json()).toEqual(MISSING_TITLE);
    },
  );

  it.each(NON_OBJECT_BODIES)(
    "answers update with %s body like an empty object: 400 INVALID_PAYLOAD, charged",
    async (_label, body) => {
      const shelf = await seedUserWithShelf();
      const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
      const path = `/api/user/${USER_ID}/public-shelf/${shelf.shelfId}`;

      const res = await prodRequest("PUT", path, { body, token: AUTH_TOKEN });

      expect(res.status).toBe(400);
      expect(await res.json()).toEqual(NO_FIELDS);
      // Charge-before-parse is unchanged: the ceiling ran first.
      expect(await writesCharged(USER_ID)).toBe(1);
      expect(errorLog).not.toHaveBeenCalled();
      expect((await pointerShelves(USER_ID))?.[0].title).toBe(shelf.title);

      // Positive companion: the `{}` body gets the very same answer.
      const empty = await prodRequest("PUT", path, {
        body: "{}",
        token: AUTH_TOKEN,
      });
      expect(empty.status).toBe(400);
      expect(await empty.json()).toEqual(NO_FIELDS);
    },
  );

  it("answers 429 rather than 400 for a malformed body once the window is spent", async () => {
    await seedUser(USER_ID, AUTH_TOKEN);
    await spendWriteBudget(USER_ID, WRITE_MAX);

    const res = await prodRequest("POST", `/api/user/${USER_ID}/public-shelf`, {
      body: "{not json}",
      token: AUTH_TOKEN,
    });

    expect(res.status).toBe(429);
  });

  // The ceiling runs AFTER the auth check on purpose: a stranger must not be
  // able to spend the account owner's write budget.

  it.each(WRITE_ENDPOINTS)(
    "answers $label with 401 without charging the account",
    async ({ call }) => {
      const shelf = await seedUserWithShelf();

      const res = await call(shelf.shelfId);

      expect(res.status).toBe(401);
      expect(await writesCharged(USER_ID)).toBeNull();
      expect(await counterKeys()).toHaveLength(0);
    },
  );

  it.each(WRITE_ENDPOINTS)(
    "answers $label with 403 for another user's token without charging the victim",
    async ({ call }) => {
      const shelf = await seedUserWithShelf();
      await seedUser(OTHER_USER_ID, OTHER_AUTH_TOKEN);

      const res = await call(shelf.shelfId, OTHER_AUTH_TOKEN);

      expect(res.status).toBe(403);
      expect(await writesCharged(USER_ID)).toBeNull();
      expect(await writesCharged(OTHER_USER_ID)).toBeNull();
      expect(await counterKeys()).toHaveLength(0);
    },
  );

  it("counts each userId independently", async () => {
    await seedUser(USER_ID, AUTH_TOKEN);
    await seedUser(OTHER_USER_ID, OTHER_AUTH_TOKEN);
    await spendWriteBudget(USER_ID, WRITE_MAX);

    const blocked = await createWrite(AUTH_TOKEN);
    expect(blocked.status).toBe(429);

    const allowed = await prodRequest(
      "POST",
      `/api/user/${OTHER_USER_ID}/public-shelf`,
      { body: createBody(), token: OTHER_AUTH_TOKEN },
    );
    expect(allowed.status).toBe(201);
    expect(await writesCharged(OTHER_USER_ID)).toBe(1);
  });

  it("still serves the read paths when the write window is spent", async () => {
    const shelf = await seedUserWithShelf();
    await spendWriteBudget(USER_ID, WRITE_MAX);

    const list = await prodRequest("GET", `/api/user/${USER_ID}/public-shelf`, {
      token: AUTH_TOKEN,
    });
    expect(list.status).toBe(200);
    expect(((await list.json()) as Json).data.shelves).toHaveLength(1);

    const snapshot = await prodRequest(
      "GET",
      `/api/public/${shelf.shareToken}`,
    );
    expect(snapshot.status).toBe(200);
  });

  it("does not apply the write ceiling in dev mode", async () => {
    await seedUser(USER_ID, AUTH_TOKEN);
    await spendWriteBudget(USER_ID, WRITE_MAX);

    // Same request through the DEV_MODE helper — local wrangler dev and E2E
    // runs must not be throttled.
    const { res } = await createShelf(USER_ID, AUTH_TOKEN);

    expect(res.status).toBe(201);
    // Dev mode neither reads nor charges the counter.
    expect(await writesCharged(USER_ID)).toBe(WRITE_MAX);
  });
});

// ── GET /api/public/:shareToken ───────────────────────────────

describe("GET /api/public/:shareToken", () => {
  it("returns public shelf data without userId or shelfId", async () => {
    await seedUser(USER_ID, AUTH_TOKEN);
    const { json: created } = await createShelf(USER_ID, AUTH_TOKEN);
    const shareToken = created.data.shelf.shareToken;

    const res = await request("GET", `/api/public/${shareToken}`);

    expect(res.status).toBe(200);
    const json = (await res.json()) as Json;
    expect(json.data.title).toBe("我的公開書櫃");
    expect(json.data.books).toHaveLength(2);
    expect(json.data.createdAt).toBeTypeOf("number");
    expect(json.data).not.toHaveProperty("userId");
    expect(json.data).not.toHaveProperty("shelfId");
  });

  it("does not require authentication", async () => {
    await seedUser(USER_ID, AUTH_TOKEN);
    const { json: created } = await createShelf(USER_ID, AUTH_TOKEN);

    const res = await request(
      "GET",
      `/api/public/${created.data.shelf.shareToken}`,
    );
    expect(res.status).toBe(200);
  });

  it("returns 404 for non-existent token", async () => {
    const fakeToken = "a".repeat(32);
    const res = await request("GET", `/api/public/${fakeToken}`);

    expect(res.status).toBe(404);
    const json = (await res.json()) as Json;
    expect(json.error.code).toBe("PUBLIC_SHELF_NOT_FOUND");
  });

  it("returns 400 for invalid token format", async () => {
    const res = await request("GET", "/api/public/not-a-valid-token");

    expect(res.status).toBe(400);
    const json = (await res.json()) as Json;
    expect(json.error.code).toBe("INVALID_TOKEN");
  });
});

// ── GET /api/public/:shareToken — expiry backstop ─────────────
// See the header → "Expiry backstop".

describe("GET /api/public/:shareToken — expiry backstop", () => {
  const SHARE_TOKEN = "abcdef0123456789abcdef0123456789";
  const UNKNOWN_TOKEN = "0".repeat(32);
  const SHELF_ID = "12345678-1234-4123-8123-123456789abc";
  const PINNED_NOW = Date.parse("2026-03-01T12:00:00.000Z");
  const SNAPSHOT_TITLE = "快過期的書櫃";

  beforeEach(() => {
    // Pin Date (timers stay real) so "exactly now" is an exact boundary.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(PINNED_NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /** Seed a snapshot AND its live shelf, so a 404 can only come from the deadline.
   *  See the header → "Expiry backstop". */
  async function seedSnapshot(expiresAt: number | null): Promise<void> {
    const snapshot: PublicShelfSnapshot = {
      userId: USER_ID,
      shelfId: SHELF_ID,
      title: SNAPSHOT_TITLE,
      books: sampleBooks().filter((b) => b.isShared === BoolFlag.TRUE),
      createdAt: PINNED_NOW - 86_400_000,
      expiresAt,
    };
    await kv.put(kvKeys.publicShelf(SHARE_TOKEN), JSON.stringify(snapshot));
    await seedUserWithShelves(USER_ID, [
      {
        shelfId: SHELF_ID,
        shareToken: SHARE_TOKEN,
        title: SNAPSHOT_TITLE,
        expiresDays: expiresAt === null ? null : 7,
        createdAt: PINNED_NOW - 86_400_000,
        expiresAt,
        selectionMode: "all-shared",
      },
    ]);
  }

  it.each([
    {
      label: "expired an hour ago",
      expiresAt: PINNED_NOW - 3_600_000,
      status: 404,
    },
    { label: "expiring exactly now", expiresAt: PINNED_NOW, status: 404 },
    {
      label: "expiring in one millisecond",
      expiresAt: PINNED_NOW + 1,
      status: 200,
    },
    { label: "permanent (expiresAt null)", expiresAt: null, status: 200 },
  ])("answers $status for a snapshot $label", async ({ expiresAt, status }) => {
    await seedSnapshot(expiresAt);

    const res = await request("GET", `/api/public/${SHARE_TOKEN}`);

    expect(res.status).toBe(status);
  });

  it("answers an expired snapshot exactly like an unknown token", async () => {
    await seedSnapshot(PINNED_NOW - 1);

    const expired = await request("GET", `/api/public/${SHARE_TOKEN}`);
    const unknown = await request("GET", `/api/public/${UNKNOWN_TOKEN}`);

    // Indistinguishable: an expired token must not confirm it ever existed.
    expect(expired.status).toBe(unknown.status);
    expect(await expired.json()).toEqual(await unknown.json());
  });

  it("discloses neither title nor books once the snapshot has expired", async () => {
    await seedSnapshot(PINNED_NOW - 1);

    const res = await request("GET", `/api/public/${SHARE_TOKEN}`);

    expect(res.status).toBe(404);
    const json = (await res.json()) as Json;
    expect(json.error.code).toBe("PUBLIC_SHELF_NOT_FOUND");
    expect(json.data).toBeUndefined();
    const body = JSON.stringify(json);
    expect(body).not.toContain(SNAPSHOT_TITLE);
    expect(body).not.toContain("Shared Book");
  });

  it("refuses the expired snapshot without deleting it (read path stays side-effect free)", async () => {
    await seedSnapshot(PINNED_NOW - 1);

    const res = await request("GET", `/api/public/${SHARE_TOKEN}`);
    expect(res.status).toBe(404);

    expect(await kv.get(kvKeys.publicShelf(SHARE_TOKEN))).not.toBeNull();
  });

  it("stops serving a real shelf once its expiry passes", async () => {
    await seedUser(USER_ID, AUTH_TOKEN);
    const { json: created } = await createShelf(USER_ID, AUTH_TOKEN, {
      expiresDays: 7,
    });
    const shareToken = created.data.shelf.shareToken;

    const fresh = await request("GET", `/api/public/${shareToken}`);
    expect(fresh.status).toBe(200);

    // The mock never expires keys, so the snapshot survives its KV TTL — the
    // orphan case this backstop exists for.
    vi.setSystemTime(PINNED_NOW + 8 * 86_400_000);

    const stale = await request("GET", `/api/public/${shareToken}`);
    expect(stale.status).toBe(404);
    expect(((await stale.json()) as Json).error.code).toBe(
      "PUBLIC_SHELF_NOT_FOUND",
    );
  });
});

// ── GET /api/public/:shareToken — snapshot liveness (legacy owner) ────
// See the header → "Snapshot liveness (legacy owner)".

describe("GET /api/public/:shareToken — snapshot liveness (legacy owner)", () => {
  const PERM_TOKEN = "1a2b3c4d5e6f70819a2b3c4d5e6f7081";
  const ROTATED_TOKEN = "99887766554433221100ffeeddccbbaa";
  const TIMED_TOKEN = "0f1e2d3c4b5a69780f1e2d3c4b5a6978";
  const UNKNOWN_TOKEN = "0".repeat(32);
  const SHELF_ID = "12345678-1234-4123-8123-123456789abc";
  const OTHER_SHELF_ID = "abcdef01-2345-4678-89ab-cdef01234567";
  const SNAPSHOT_TITLE = "永久公開書櫃";
  const CREATED_AT = Date.parse("2026-02-01T00:00:00.000Z");
  const DAY_MS = 86_400_000;

  async function seedSnapshot(
    shareToken: string,
    expiresAt: number | null,
  ): Promise<void> {
    const snapshot: PublicShelfSnapshot = {
      userId: USER_ID,
      shelfId: SHELF_ID,
      title: SNAPSHOT_TITLE,
      books: sampleBooks().filter((b) => b.isShared === BoolFlag.TRUE),
      createdAt: CREATED_AT,
      expiresAt,
    };
    await kv.put(kvKeys.publicShelf(shareToken), JSON.stringify(snapshot));
  }

  /** A permanent shelf entry as the owner's record would list it. */
  function shelfEntry(shelfId: string, shareToken: string): PublicShelf {
    return {
      shelfId,
      shareToken,
      title: SNAPSHOT_TITLE,
      expiresDays: null,
      createdAt: CREATED_AT,
      expiresAt: null,
      selectionMode: "all-shared",
    };
  }

  /** The SAME shelf converted to time-limited, with a FUTURE deadline on purpose.
   *  See the header → "Liveness fixtures". */
  function convertedShelfEntry(
    shelfId: string,
    shareToken: string,
  ): PublicShelf {
    return {
      ...shelfEntry(shelfId, shareToken),
      expiresDays: 7,
      expiresAt: Date.now() + 7 * DAY_MS,
    };
  }

  /** A time-limited shelf whose deadline the CALLER pins (the guard is MONOTONIC).
   *  See the header → "Liveness fixtures". */
  function timedShelfEntry(
    shelfId: string,
    shareToken: string,
    expiresAt: number,
  ): PublicShelf {
    return { ...shelfEntry(shelfId, shareToken), expiresDays: 7, expiresAt };
  }

  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** Every way a permanent snapshot can outlive its shelf; only the owner's record
   *  differs, which is exactly what the guard reads. */
  const ORPHAN_CASES: { label: string; seedRecord: () => Promise<void> }[] = [
    {
      label: "the owner's account was deleted",
      seedRecord: () => Promise.resolve(),
    },
    {
      label: "the record no longer lists any shelf",
      seedRecord: () => seedUserWithShelves(USER_ID, []),
    },
    {
      label: "the record has no publicSharing block at all",
      seedRecord: () => seedUserWithShelves(USER_ID),
    },
    {
      label: "the shelf now points at a rotated token",
      seedRecord: () =>
        seedUserWithShelves(USER_ID, [shelfEntry(SHELF_ID, ROTATED_TOKEN)]),
    },
    {
      label: "only a different shelf carries the token",
      seedRecord: () =>
        seedUserWithShelves(USER_ID, [shelfEntry(OTHER_SHELF_ID, PERM_TOKEN)]),
    },
    {
      // The one orphan the record still points straight at (a failed rewrite).
      // See the header → "Liveness fixtures".
      label: "the shelf was converted to time-limited",
      seedRecord: () =>
        seedUserWithShelves(USER_ID, [
          convertedShelfEntry(SHELF_ID, PERM_TOKEN),
        ]),
    },
  ];

  it.each(ORPHAN_CASES)(
    "answers a permanent orphan exactly like an unknown token when $label",
    async ({ seedRecord }) => {
      await seedSnapshot(PERM_TOKEN, null);
      await seedRecord();
      const ops = watchKvOps(kv);

      const orphan = await request("GET", `/api/public/${PERM_TOKEN}`);
      const unknown = await request("GET", `/api/public/${UNKNOWN_TOKEN}`);

      // Byte-identical, not merely "both 404": an orphan must not confirm that
      // the token ever existed.
      expect(orphan.status).toBe(404);
      expect(orphan.status).toBe(unknown.status);
      expect(orphan.headers.get("content-type")).toBe(
        unknown.headers.get("content-type"),
      );
      const body = await orphan.text();
      expect(body).toBe(await unknown.text());
      expect(JSON.parse(body).error.code).toBe("PUBLIC_SHELF_NOT_FOUND");
      expect(body).not.toContain(SNAPSHOT_TITLE);
      expect(body).not.toContain("Shared Book");

      // Read path stays side-effect free: refused, not cleaned up (handler scope).
      // See the header → "Liveness fixtures".
      expect(ops.putKeys()).toEqual([]);
      expect(ops.deleteKeys()).toEqual([]);
      expect(await kv.get(kvKeys.publicShelf(PERM_TOKEN))).not.toBeNull();
    },
  );

  it("serves a permanent shelf its owner's record still lists", async () => {
    await seedSnapshot(PERM_TOKEN, null);
    await seedUserWithShelves(USER_ID, [shelfEntry(SHELF_ID, PERM_TOKEN)]);

    const res = await request("GET", `/api/public/${PERM_TOKEN}`);

    expect(res.status).toBe(200);
    const json = (await res.json()) as Json;
    expect(json.data.title).toBe(SNAPSHOT_TITLE);
    expect(json.data.books.map((b: Json) => b.bookId)).toEqual([
      "book1",
      "book3",
    ]);
    expect(json.data.createdAt).toBe(CREATED_AT);
    expect(json.data.expiresAt).toBeNull();
  });

  it("keeps serving a permanent shelf created through the API", async () => {
    await seedUser(USER_ID, AUTH_TOKEN);
    const { json: created } = await createShelf(USER_ID, AUTH_TOKEN, {
      expiresDays: null,
    });

    const res = await request(
      "GET",
      `/api/public/${created.data.shelf.shareToken}`,
    );

    expect(res.status).toBe(200);
    expect(((await res.json()) as Json).data.expiresAt).toBeNull();
  });

  it("refuses a permanent snapshot that reset-token failed to delete", async () => {
    await seedUser(USER_ID, AUTH_TOKEN);
    const { json: created } = await createShelf(USER_ID, AUTH_TOKEN, {
      expiresDays: null,
    });
    const { shelfId, shareToken: oldToken } = created.data.shelf;
    const orphanedSnapshot = (await kv.get(
      kvKeys.publicShelf(oldToken),
    )) as string;

    const reset = await request(
      "POST",
      `/api/user/${USER_ID}/public-shelf/${shelfId}/reset-token`,
      { token: AUTH_TOKEN },
    );
    const newToken = ((await reset.json()) as Json).data.shelf.shareToken;

    // The rotation's final `delete` is the last of four KV ops and can fail:
    // put the old snapshot back to stand in for that partial cleanup.
    await kv.put(kvKeys.publicShelf(oldToken), orphanedSnapshot);

    const rotated = await request("GET", `/api/public/${newToken}`);
    expect(rotated.status).toBe(200);

    const revoked = await request("GET", `/api/public/${oldToken}`);
    expect(revoked.status).toBe(404);
    expect(((await revoked.json()) as Json).error.code).toBe(
      "PUBLIC_SHELF_NOT_FOUND",
    );
  });

  it("keeps serving a permanent shelf successfully converted to time-limited", async () => {
    // Counterpart of the drift row: a SUCCESSFUL rewrite is invisible to readers.
    // See the header → "Liveness, migrated and time-limited".
    await seedUser(USER_ID, AUTH_TOKEN);
    const { json: created } = await createShelf(USER_ID, AUTH_TOKEN, {
      expiresDays: null,
    });
    const { shelfId, shareToken } = created.data.shelf;

    const converted = await request(
      "PUT",
      `/api/user/${USER_ID}/public-shelf/${shelfId}`,
      { body: JSON.stringify({ expiresDays: 7 }), token: AUTH_TOKEN },
    );
    expect(converted.status).toBe(200);

    const snapshot = (await kv.get(
      kvKeys.publicShelf(shareToken),
      "json",
    )) as PublicShelfSnapshot;
    expect(snapshot.expiresAt).not.toBeNull();

    const ops = watchKvOps(kv);
    const res = await request("GET", `/api/public/${shareToken}`);

    expect(res.status).toBe(200);
    const json = (await res.json()) as Json;
    expect(json.data.title).toBe("我的公開書櫃");
    expect(json.data.expiresAt).toBe(snapshot.expiresAt);
    // Migrated owner: the guard reads `publicshelves:{id}` alone, then the deletion mark, the filter `user:{id}`.
    // See the header → "Liveness, migrated and time-limited".
    expect(ops.getKeys()).toEqual([
      kvKeys.publicShelf(shareToken),
      kvKeys.publicShelves(USER_ID),
      kvKeys.accountDeleting(USER_ID),
      kvKeys.user(USER_ID),
    ]);
  });

  it("validates a time-limited snapshot against an un-migrated owner's legacy list", async () => {
    // The list is LIVE, so 200 — only the read trail shows the guard ran.
    // See the header → "Liveness, migrated and time-limited".
    const expiresAt = Date.now() + 7 * DAY_MS;
    await seedSnapshot(TIMED_TOKEN, expiresAt);
    await seedUserWithShelves(USER_ID, [
      timedShelfEntry(SHELF_ID, TIMED_TOKEN, expiresAt),
    ]);
    const ops = watchKvOps(kv);

    const res = await request("GET", `/api/public/${TIMED_TOKEN}`);

    expect(res.status).toBe(200);
    // Pointer key first, then `user:{id}`, which here resolves the list AND feeds
    // the filter; a first public-shelf write only moves that read after the guard. The deletion mark follows it.
    expect(ops.getKeys()).toEqual([
      kvKeys.publicShelf(TIMED_TOKEN),
      kvKeys.publicShelves(USER_ID),
      kvKeys.user(USER_ID),
      kvKeys.accountDeleting(USER_ID),
    ]);
  });

  it("pays exactly three extra reads for an un-migrated owner's permanent shelf", async () => {
    await seedSnapshot(PERM_TOKEN, null);
    await seedUserWithShelves(USER_ID, [shelfEntry(SHELF_ID, PERM_TOKEN)]);
    const ops = watchKvOps(kv);

    const res = await request("GET", `/api/public/${PERM_TOKEN}`);

    expect(res.status).toBe(200);
    expect(ops.getKeys()).toEqual([
      kvKeys.publicShelf(PERM_TOKEN),
      kvKeys.publicShelves(USER_ID),
      kvKeys.user(USER_ID),
      kvKeys.accountDeleting(USER_ID),
    ]);
    expect(ops.putKeys()).toEqual([]);
    expect(ops.deleteKeys()).toEqual([]);
  });

  it("refuses a time-limited orphan whose shelf is gone, which the permanent-only guard used to serve", async () => {
    // Behaviour change pinned deliberately: a live deadline, no shelf list ⇒ 404.
    // See the header → "Liveness, migrated and time-limited".
    await seedSnapshot(TIMED_TOKEN, Date.now() + DAY_MS);

    const res = await request("GET", `/api/public/${TIMED_TOKEN}`);

    expect(res.status).toBe(404);
    expect(((await res.json()) as Json).error.code).toBe(
      "PUBLIC_SHELF_NOT_FOUND",
    );
  });
});

// ── PUT /api/user/:id/books — snapshot sync side-effect ───────

describe("PUT /api/user/:id/books side-effect", () => {
  it("updates public snapshot when books change", async () => {
    await seedUser(USER_ID, AUTH_TOKEN);
    const { json: created } = await createShelf(USER_ID, AUTH_TOKEN);
    const shareToken = created.data.shelf.shareToken;

    // Verify initial snapshot has 2 shared books
    const snap1 = (await kv.get(
      kvKeys.publicShelf(shareToken),
      "json",
    )) as PublicShelfSnapshot;
    expect(snap1.books).toHaveLength(2);

    // Update books: make book2 shared, book1 unshared
    const updatedBooks = sampleBooks();
    updatedBooks[0].isShared = BoolFlag.FALSE;
    updatedBooks[1].isShared = BoolFlag.TRUE;

    const res = await request("PUT", `/api/user/${USER_ID}/books`, {
      body: JSON.stringify({
        schemaVersion: 1,
        userId: USER_ID,
        displayName: "Test User",
        books: updatedBooks,
      }),
      token: AUTH_TOKEN,
    });

    expect(res.status).toBe(200);

    // Verify snapshot updated
    const snap2 = (await kv.get(
      kvKeys.publicShelf(shareToken),
      "json",
    )) as PublicShelfSnapshot;
    expect(snap2.books).toHaveLength(2);
    const snapshotBookIds = snap2.books.map((b: Json) => b.bookId).sort();
    expect(snapshotBookIds).toEqual(["book2", "book3"]);
  });

  it("blanks an off-whitelist coverUrl on the books-sync snapshot refresh", async () => {
    // REFRESH path only (`parseBooks` blanks the PUT body first): defence in depth.
    // See the header → "Books-sync refresh".
    await seedUser(USER_ID, AUTH_TOKEN);
    const { json: created } = await createShelf(USER_ID, AUTH_TOKEN);
    const shareToken = created.data.shelf.shareToken;

    // book1 is SHARED, so its cover is published; book3 (also shared) keeps a
    // whitelisted cover as the control.
    const poisonedBooks = sampleBooks();
    poisonedBooks[0].coverUrl = BEACON_COVER;

    const res = await request("PUT", `/api/user/${USER_ID}/books`, {
      body: JSON.stringify({
        schemaVersion: 1,
        userId: USER_ID,
        displayName: "Test User",
        books: poisonedBooks,
      }),
      token: AUTH_TOKEN,
    });
    expect(res.status).toBe(200);

    const snapshot = (await kv.get(
      kvKeys.publicShelf(shareToken),
      "json",
    )) as PublicShelfSnapshot;
    const published = snapshot.books.find((b: Json) => b.bookId === "book1");
    expect(published?.coverUrl).toBe("");
    const control = snapshot.books.find((b: Json) => b.bookId === "book3");
    expect(control?.coverUrl).toBe(CONTROL_COVER);

    // And nothing the public read serves mentions the beacon host either.
    const publicRead = await request("GET", `/api/public/${shareToken}`);
    expect(publicRead.status).toBe(200);
    expect(await publicRead.text()).not.toContain(BEACON_HOST);
  });

  it("keeps the shelf list in the pointer key and writes no shelf list into the record", async () => {
    await seedUser(USER_ID, AUTH_TOKEN);
    const { json: created } = await createShelf(USER_ID, AUTH_TOKEN);

    const res = await request("PUT", `/api/user/${USER_ID}/books`, {
      body: JSON.stringify({
        schemaVersion: 1,
        userId: USER_ID,
        displayName: "Test User",
        books: sampleBooks(),
      }),
      token: AUTH_TOKEN,
    });

    expect(res.status).toBe(200);

    // The shelf survives the save — but in `publicshelves:{id}`, the key this
    // handler only ever READS.
    const shelves = await pointerShelves(USER_ID);
    expect(shelves).toHaveLength(1);
    expect(shelves?.[0].shareToken).toBe(created.data.shelf.shareToken);

    // The rebuilt record carries no shelf list at all: a migrated user has no
    // reader left for the legacy field, so it must not be re-written here.
    const record = (await kv.get(
      kvKeys.user(USER_ID),
      "json",
    )) as UserBooksRecord;
    expect(record.publicSharing).toBeUndefined();
  });
});

// ── PATCH /api/user/:id/books — snapshot sync side-effect ────

describe("PATCH /api/user/:id/books side-effect", () => {
  it("updates public snapshot when isShared changes via PATCH", async () => {
    await seedUser(USER_ID, AUTH_TOKEN);
    const { json: created } = await createShelf(USER_ID, AUTH_TOKEN);
    const shareToken = created.data.shelf.shareToken;

    // Initial snapshot: book1 (shared) + book3 (shared) = 2
    const snap1 = (await kv.get(
      kvKeys.publicShelf(shareToken),
      "json",
    )) as PublicShelfSnapshot;
    expect(snap1.books).toHaveLength(2);
    expect(snap1.books.map((b: Json) => b.bookId).sort()).toEqual([
      "book1",
      "book3",
    ]);

    // PATCH: unshare book1, share book2
    const res = await request("PATCH", `/api/user/${USER_ID}/books`, {
      body: JSON.stringify({
        changes: [
          { bookId: "book1", isShared: 0 },
          { bookId: "book2", isShared: 1 },
        ],
      }),
      token: AUTH_TOKEN,
    });

    expect(res.status).toBe(200);
    const json = (await res.json()) as Json;
    expect(json.data.ok).toBe(true);
    expect(json.data.applied).toBe(2);

    // Verify snapshot updated: book2 (now shared) + book3 (still shared)
    const snap2 = (await kv.get(
      kvKeys.publicShelf(shareToken),
      "json",
    )) as PublicShelfSnapshot;
    expect(snap2.books).toHaveLength(2);
    expect(snap2.books.map((b: Json) => b.bookId).sort()).toEqual([
      "book2",
      "book3",
    ]);
  });

  it("keeps the shelf list in the pointer key and strips it from the carried record", async () => {
    await seedUser(USER_ID, AUTH_TOKEN);
    const { json: created } = await createShelf(USER_ID, AUTH_TOKEN);

    const res = await request("PATCH", `/api/user/${USER_ID}/books`, {
      body: JSON.stringify({
        changes: [{ bookId: "book1", isShared: 0 }],
      }),
      token: AUTH_TOKEN,
    });

    expect(res.status).toBe(200);

    const shelves = await pointerShelves(USER_ID);
    expect(shelves).toHaveLength(1);
    expect(shelves?.[0].shareToken).toBe(created.data.shelf.shareToken);

    const record = (await kv.get(
      kvKeys.user(USER_ID),
      "json",
    )) as UserBooksRecord;
    expect(record.publicSharing).toBeUndefined();
  });
});

// ── DELETE /api/user/:id — cleanup ────────────────────────────

describe("DELETE /api/user/:id — public shelf cleanup", () => {
  it("deletes every public shelf's KV entries when user is deleted", async () => {
    await seedUser(USER_ID, AUTH_TOKEN);
    for (let i = 0; i < 5; i += 1) await createShelf(USER_ID, AUTH_TOKEN);

    // Verify the snapshots exist
    expect((await kv.list({ prefix: "public:" })).keys).toHaveLength(5);

    const res = await request("DELETE", `/api/user/${USER_ID}`, {
      token: AUTH_TOKEN,
    });

    expect(res.status).toBe(200);

    // Verify the snapshots were cleaned up
    expect((await kv.list({ prefix: "public:" })).keys).toEqual([]);
    expect(await kv.get(kvKeys.publicShelves(USER_ID))).toBeNull();
  });
});

// ── Auth refresh — familyId optional ──────────────────────────

describe("POST /api/auth/refresh — familyId optional", () => {
  it("refreshes token with familyId (backward-compatible)", async () => {
    const familyId = "abcd-1234";
    await seedUser(USER_ID, AUTH_TOKEN);
    await seedMember(USER_ID, familyId);

    const res = await request("POST", "/api/auth/refresh", {
      body: JSON.stringify({ userId: USER_ID, familyId }),
      token: AUTH_TOKEN,
    });

    expect(res.status).toBe(200);
    const json = (await res.json()) as Json;
    expect(json.data.token).toMatch(/^[a-f0-9]{64}$/);
  });

  it("refreshes token without familyId (new behavior)", async () => {
    await seedUser(USER_ID, AUTH_TOKEN);

    const res = await request("POST", "/api/auth/refresh", {
      body: JSON.stringify({ userId: USER_ID }),
      token: AUTH_TOKEN,
    });

    expect(res.status).toBe(200);
    const json = (await res.json()) as Json;
    expect(json.data.token).toMatch(/^[a-f0-9]{64}$/);
  });

  it("returns 401 when familyId provided but not a member", async () => {
    await seedUser(USER_ID, AUTH_TOKEN);

    const res = await request("POST", "/api/auth/refresh", {
      body: JSON.stringify({ userId: USER_ID, familyId: "abcd-1234" }),
      token: AUTH_TOKEN,
    });

    expect(res.status).toBe(401);
    const json = (await res.json()) as Json;
    expect(json.error.code).toBe("REFRESH_FAILED");
  });

  it("returns 401 without auth token", async () => {
    const res = await request("POST", "/api/auth/refresh", {
      body: JSON.stringify({ userId: USER_ID }),
    });

    expect(res.status).toBe(401);
  });
});
