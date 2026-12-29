/** Public-shelf snapshot writes + list resolver + read-side current-sharing filter, shared by the `user`
 *  and `publicShelf` routes. Rationale: .claude/rules/backend.md → KV Key Patterns (public shelves). */
import {
  kvKeys,
  BoolFlag,
  KV_MIN_TTL_SECONDS,
  type BookEntry,
  type PublicShelf,
  type PublicShelfSnapshot,
  type PublicShelvesRecord,
  type UserBooksRecord,
} from "../kv/schema";
import { hasPublicSnapshot } from "../kv/publicShelves";
import { sanitizeCoverUrl, sanitizeReadmooUrl } from "../utils/validation";
import { withoutSeries } from "moo-family-bookshelf-shared/api/bookSeries";
import { visibleShelfBooks } from "moo-family-bookshelf-shared/publicShelf/shelfList";

/**
 * Where a resolved shelf list came from:
 * - `pointer`: the `publicshelves:{userId}` key (migrated user).
 * - `legacy`: the `user:{userId}.publicSharing` field (not migrated yet).
 * - `none`: neither exists — the user has never created a public shelf.
 */
export type PublicShelvesSource = "pointer" | "legacy" | "none";

export interface ResolvedPublicShelves {
  shelves: PublicShelf[];
  source: PublicShelvesSource;
}

/**
 * Single source of truth for the lazy-migration fallback rule. PURE on purpose:
 * callers fetch the two KV values themselves, so a caller that needs both can
 * read them in parallel while the public read path can stay pointer-first:
 * resolving its list touches `user:{userId}` only on a pointer miss. A migrated
 * owner's record is read separately for the current-sharing filter, and only
 * once the list check has passed.
 *
 * A non-null pointer record is ALWAYS authoritative — including when its
 * `shelves` array is empty, which means "migrated, all shelves deleted". Never
 * fall back past it, or deleting the last shelf would resurrect the legacy list.
 *
 * The `Array.isArray` checks are the "validate at system boundaries" guard for
 * first-hand KV data: both inputs are `kv.get(..., "json")` casts that nothing
 * validates, and this runs on the PUBLIC read path, so a corrupted record must
 * fail CLOSED (empty list ⇒ 404) instead of throwing a TypeError into a 500.
 * Container shape only — element fields (e.g. `expiresAt`) stay unvalidated;
 * see the liveness guard's monotonic comparison in `routes/publicShelf.ts`.
 */
export function resolvePublicShelves(
  pointer: PublicShelvesRecord | null,
  legacy: Pick<UserBooksRecord, "publicSharing"> | null,
): ResolvedPublicShelves {
  if (pointer) {
    // A corrupted pointer still WINS — falling past it would resurrect the
    // legacy list — it just degrades to "no shelves" instead of throwing.
    const shelves = Array.isArray(pointer.shelves) ? pointer.shelves : [];
    return { shelves, source: "pointer" };
  }
  const legacyShelves = legacy?.publicSharing?.shelves;
  if (Array.isArray(legacyShelves)) {
    return { shelves: legacyShelves, source: "legacy" };
  }
  return { shelves: [], source: "none" };
}

/**
 * Read-side filter of `GET /api/public/:shareToken` (#461): a snapshot book is served only while the
 * owner's current record has that bookId shared and `shelf` — the current list's entry — still selects
 * it. Keeps the snapshot's order and its own fields; a book the snapshot lacks stays out until the next
 * save rebuilds it. Rationale: docs/architecture.md → 公開書櫃的寫入與撤銷.
 */
export function keepCurrentlySharedBooks(
  shelf: Pick<PublicShelf, "selectionMode" | "bookIds">,
  snapshotBooks: BookEntry[],
  currentBooks: BookEntry[],
): BookEntry[] {
  const visibleIds = new Set(
    visibleShelfBooks(shelf, currentBooks).map((b) => b.bookId),
  );
  return snapshotBooks.filter((b) => visibleIds.has(b.bookId));
}

/** Remaining lifetime in seconds, `undefined` = never expires; under `KV_MIN_TTL_SECONDS` ⇒ 0 (expired),
 *  so the caller never makes a put KV would refuse. .claude/rules/backend.md → KV Key Patterns. */
function remainingTtlSeconds(expiresAt: number | null): number | undefined {
  if (expiresAt === null) return undefined;
  const remaining = Math.floor((expiresAt - Date.now()) / 1000);
  return remaining >= KV_MIN_TTL_SECONDS ? remaining : 0;
}

/** Can this shelf have a snapshot at all? False once expired or within KV's minimum TTL of expiring. */
export function canHoldSnapshot(
  shelf: Pick<PublicShelf, "expiresAt">,
): boolean {
  return remainingTtlSeconds(shelf.expiresAt) !== 0;
}

/** The sanitize half of the `buildSnapshot` chokepoint: shared books only, `coverUrl` AND `readmooUrl`
 *  re-sanitized, series fields dropped. Split off so one books save runs it once for all shelves. */
function publishableBooks(books: BookEntry[]): BookEntry[] {
  return books
    .filter((b) => b.isShared === BoolFlag.TRUE)
    .map((b) => ({
      ...withoutSeries(b),
      coverUrl: sanitizeCoverUrl(b.coverUrl),
      readmooUrl: sanitizeReadmooUrl(b.readmooUrl),
    }));
}

/** The single chokepoint for every `public:{shareToken}` snapshot: `publishable` is always the output of
 *  `publishableBooks`. Do not bypass — .claude/rules/backend.md → KV Key Patterns (public shelves). */
function buildSnapshot(
  userId: string,
  shelf: PublicShelf,
  publishable: BookEntry[],
): PublicShelfSnapshot {
  return {
    userId,
    shelfId: shelf.shelfId,
    title: shelf.title,
    books: visibleShelfBooks(shelf, publishable),
    createdAt: shelf.createdAt,
    expiresAt: shelf.expiresAt,
  };
}

/** The only `public:{shareToken}` put. `ttl` comes from `remainingTtlSeconds` and is never 0 here. */
async function putSnapshot(
  kv: KVNamespace,
  userId: string,
  shelf: PublicShelf,
  ttl: number | undefined,
  publishable: BookEntry[],
): Promise<void> {
  const snapshot = buildSnapshot(userId, shelf, publishable);
  const opts: KVNamespacePutOptions = {};
  if (ttl !== undefined) opts.expirationTtl = ttl;
  await kv.put(
    kvKeys.publicShelf(shelf.shareToken),
    JSON.stringify(snapshot),
    opts,
  );
}

/** Write one shelf's snapshot whether or not it exists — for the public-shelf write handlers. A shelf with
 *  too little time left has its snapshot deleted instead. */
export async function writePublicSnapshot(
  kv: KVNamespace,
  userId: string,
  shelf: PublicShelf,
  books: BookEntry[],
): Promise<void> {
  const ttl = remainingTtlSeconds(shelf.expiresAt);
  if (ttl === 0) {
    await kv.delete(kvKeys.publicShelf(shelf.shareToken));
    return;
  }
  await putSnapshot(kv, userId, shelf, ttl, publishableBooks(books));
}

/**
 * Bring existing snapshots in line with a books save. `shelves` must come from
 * `resolvePublicShelves`. Two rules keep a stale list from doing harm: a missing
 * snapshot is never created (the link was revoked), and a shelf that is expired
 * or about to be is left alone entirely — no check, no delete (it may just have
 * been reopened elsewhere). Rationale: docs/architecture.md → 找不到就不重建.
 */
export async function refreshPublicSnapshots(
  kv: KVNamespace,
  userId: string,
  shelves: PublicShelf[],
  books: BookEntry[],
): Promise<void> {
  const candidates = shelves
    .map((shelf) => ({ shelf, ttl: remainingTtlSeconds(shelf.expiresAt) }))
    .filter(({ ttl }) => ttl !== 0);
  if (candidates.length === 0) return;

  const present = await Promise.all(
    candidates.map(({ shelf }) => hasPublicSnapshot(kv, shelf.shareToken)),
  );
  const targets = candidates.filter((_, i) => present[i]);
  if (targets.length === 0) return;

  // Built once for all shelves: two URL checks per book is the expensive part.
  const publishable = publishableBooks(books);
  await Promise.all(
    targets.map(({ shelf, ttl }) =>
      putSnapshot(kv, userId, shelf, ttl, publishable),
    ),
  );
}
