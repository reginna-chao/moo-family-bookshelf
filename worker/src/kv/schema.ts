/** KV key builders (`kvKeys`), record types and TTL constants. Key → value → TTL: .claude/rules/backend.md
 *  → KV Key Patterns; `qr:{token}` (QrTokenRecord, 300s; an operator-written rescue record 3600s): docs/architecture.md → KV Key 設計. */
import { MAX_BOOK_ID_LENGTH } from "moo-family-bookshelf-shared/api/bookId";
import type {
  AutoSyncInterval,
  FloatingIconSize,
} from "moo-family-bookshelf-shared/api/accountSettingsValues";

/** Cloudflare KV rejects any `expirationTtl` below 60 seconds. */
export const KV_MIN_TTL_SECONDS = 60;

export enum BoolFlag {
  FALSE = 0,
  TRUE = 1,
}

export enum BorrowStatus {
  PENDING = 0,
  LENT = 1,
  RETURNED = 2,
  REJECTED = 3,
  CANCELLED = 4,
}

export interface BorrowRequest {
  requestId: string;
  familyId: string;
  borrowerId: string;
  borrowerName: string;
  ownerId: string;
  bookId: string;
  bookTitle: string;
  bookAuthor: string;
  bookCoverUrl: string;
  status: BorrowStatus;
  createdAt: string;
  updatedAt: string;
}

/**
 * Value stored at `borrow:{requestId}` since the borrow index was
 * denormalised: a pointer to the family whose `borrows:family:{familyId}`
 * index holds the actual record.
 *
 * Its only reader is `PATCH /api/borrow/:requestId`, which starts from a bare
 * requestId and needs the owning family before it can touch the index.
 *
 * Legacy values are full `BorrowRequest` objects. They are a SUPERSET of this
 * shape — `familyId` is present on both — so the pointer read serves them
 * unchanged, and nothing else on them is ever read. See
 * .claude/rules/backend.md → KV Key Patterns (borrow index) for why they are not rewritten.
 */
export interface BorrowPointer {
  familyId: string;
}

/**
 * Borrow statuses that can no longer transition: the request is finished and
 * only its history value remains. These are the ONLY records `trimBorrowIndex`
 * (`services/borrowIndex.ts`) may evict — PENDING and LENT are still
 * actionable and are kept at any count.
 */
export const TERMINAL_BORROW_STATUSES: ReadonlySet<BorrowStatus> = new Set([
  BorrowStatus.RETURNED,
  BorrowStatus.REJECTED,
  BorrowStatus.CANCELLED,
]);

/**
 * How many TERMINAL borrow records a family's index keeps PER `borrowerId`,
 * newest first by `updatedAt`.
 *
 * Re-exported from `shared/src/borrow/history.ts`, which owns the value: the
 * same number is rendered in the Extension / PWA borrow tabs
 * (`BORROW_HISTORY_HINT_OUTGOING` / `BORROW_HISTORY_HINT_INCOMING` in that
 * module), and a hint that disagreed with the trim would promise the user
 * history that is already deleted. Importers here keep this path.
 *
 * The index is a single KV value rewritten on every borrow write, so its size
 * is both the read cost of `GET /api/family/:id/borrow` and the write cost of
 * every create / status update. Without a cap it grows forever: before this
 * bound existed, a family that had borrowed for a year paid for every
 * historical record on every request.
 *
 * PER BORROWER, not per family: a family-wide cap would let the most active
 * member's finished borrows evict everyone else's history, i.e. one member
 * silently destroying another's records on shared data. Grouping by borrower
 * means a member can only ever push out their OWN oldest entries. The
 * family-level bound is therefore (members × 50) terminal records plus every
 * live one, not a flat 50.
 *
 * 50 is a display bound, not a storage one — it is roughly what a member
 * scrolls through in the borrow tab's history area, and a household of two to
 * a handful of members generates that over months, so the cap is invisible in
 * ordinary use. User-visible consequence, stated in CHANGELOG.md and now shown
 * in the borrow tab itself: each member's finished-borrow history shows at most
 * 50 items and older ones are removed (their `borrow:{requestId}` keys are
 * deleted with them). Active requests are never affected.
 */
export { BORROW_HISTORY_KEEP } from "moo-family-bookshelf-shared/borrow/history";

/**
 * How many PENDING borrow requests ONE borrower may have open in a family at a
 * time. Enforced at the create boundary (`409 TOO_MANY_PENDING_REQUESTS` in
 * `routes/borrow.ts`; per item, as a `rejected` code, in
 * `routes/borrowBatch.ts`), never by eviction. Defined in
 * `shared/src/borrow/limits.ts`, because the clients check it before sending.
 *
 * PENDING records are deliberately exempt from {@link BORROW_HISTORY_KEEP} —
 * evicting one would strand a request the owner still has to answer — so they
 * are the one part of the index a single member could otherwise grow without
 * bound, and that index is ONE KV value every family member reads on every
 * borrow list. This is the ceiling that closes it.
 *
 * Keyed on the CALLER's own pending count (Inv-6): nobody else's traffic can
 * spend a member's allowance, and clearing it is entirely in the member's own
 * hands (cancel, or wait for the owner to answer). LENT stays uncapped — each
 * one required the owner's explicit approval and represents a book actually out
 * on loan.
 */
export { BORROW_MAX_PENDING_PER_BORROWER } from "moo-family-bookshelf-shared/borrow/limits";

/**
 * `borrowedbooks:{userId}` — real ids of the books this account has borrowed,
 * oldest first. Persistent, no TTL; tied to the user, not the family, and
 * deleted with the account. Written in the background by `rememberLoans`
 * (`services/borrowedBooks.ts`), because the family index keeps only the newest
 * `BORROW_HISTORY_KEEP` finished records and drops a leaver's.
 */
export interface BorrowedBooksRecord {
  bookIds: string[];
}

/** Cap on `BorrowedBooksRecord.bookIds`, first remembered dropped first; at ≤ 35 bytes per id the value stays ≤ ~70KB. */
export const MAX_BORROWED_BOOK_IDS = 2000;

export const kvKeys = {
  user: (userId: string) => `user:${userId}`,
  family: (familyId: string) => `family:${familyId}`,
  member: (userId: string) => `member:${userId}`,
  kicked: (familyId: string, userId: string) => `kicked:${familyId}:${userId}`,
  auth: (userId: string) => `auth:${userId}`,
  // `tokenHash` = `hashAuthToken(token)`.
  authToken: (tokenHash: string) => `token:${tokenHash}`,
  // Under the `token:` prefix on purpose: the KV backup already ignores it (`IGNORED`, scripts/kv-backup/format.mjs).
  accountDeleted: (tokenHash: string) => `token:deleted:${tokenHash}`,
  // Same prefix, same reason; a `token:{hash}` tail is 64 hex chars, so it cannot collide. List prefix: `accountDeleting("")`.
  accountDeleting: (userId: string) => `token:deleting:${userId}`,
  // One per `token:{hash}` (#431), listed by revoke-all; the list prefix is always `authTokenIndex(userId, "")`.
  authTokenIndex: (userId: string, tokenHash: string) =>
    `tokenidx:${userId}:${tokenHash}`,
  verify: (userId: string) => `verify:${userId}`,
  verifyFail: (userId: string, callerKey: string) =>
    `verifyfail:${userId}:${callerKey}`,
  otp: (userId: string) => `otp:${userId}`,
  qrToken: (token: string) => `qr:${token}`,
  borrow: (requestId: string) => `borrow:${requestId}`,
  borrowsByFamily: (familyId: string) => `borrows:family:${familyId}`,
  borrowedBooks: (userId: string) => `borrowedbooks:${userId}`,
  publicShelves: (userId: string) => `publicshelves:${userId}`,
  newBookDefault: (userId: string) => `newbookdefault:${userId}`,
  accountSettings: (userId: string) => `settings:${userId}`,
  // Device push addresses; not backed up (`IGNORED`, scripts/kv-backup/format.mjs).
  pushSubscriptions: (userId: string) => `push:${userId}`,
  publicShelf: (token: string) => `public:${token}`,
} as const;

export interface FamilyMember {
  userId: string;
  displayName: string;
  canLend: BoolFlag; // 0 = false, 1 = true. Default TRUE for backward compat.
  readmooName?: string; // Readmoo display name for lending automation
}

export interface FamilyRecord {
  familyId: string;
  ownerId: string;
  members: FamilyMember[];
  maxMembers: number;
  createdAt: string;
  apiEndpoint?: string;
}

/**
 * Raw member shape from KV — may lack fields added after initial release
 * (e.g. `canLend`, `readmooName` added in v1.1.0).
 */
export type RawFamilyMember = Omit<FamilyMember, "canLend" | "readmooName"> & {
  canLend?: BoolFlag;
  readmooName?: string;
};

/** Raw family record from KV — may lack fields added after initial release. */
export type RawFamilyRecord = Omit<Partial<FamilyRecord>, "members"> & {
  familyId: string;
  members: RawFamilyMember[];
  createdAt: string;
};

/** Find a member by userId in the members array. */
export function findMember(
  members: readonly FamilyMember[],
  userId: string,
): FamilyMember | undefined {
  return members.find((m) => m.userId === userId);
}

/** Check if a userId exists in the members array. */
export function hasMember(members: FamilyMember[], userId: string): boolean {
  return members.some((m) => m.userId === userId);
}

export function normalizeFamilyRecord(record: RawFamilyRecord): FamilyRecord {
  if (record.members.length === 0) {
    throw new Error("Corrupted family record: members array is empty");
  }
  const firstMember = record.members[0];
  const ownerId =
    record.ownerId ??
    (typeof firstMember === "string" ? firstMember : firstMember.userId);

  // Backward compat: add canLend default for members that lack it
  const members: FamilyMember[] = record.members.map((m) => ({
    ...m,
    canLend: m.canLend ?? BoolFlag.TRUE,
  }));

  const normalized: FamilyRecord = {
    ...record,
    ownerId,
    members,
    maxMembers: record.maxMembers ?? 2,
  };
  return normalized;
}

/**
 * Kicked tombstone TTL: 6 hours in seconds (21600).
 *
 * Owner-initiated member removal (`DELETE /api/family/:id/member/:uid`, when the
 * target is NOT the caller) writes `kicked:{familyId}:{userId}`. While that key
 * lives, `POST /api/family/:id/join` refuses the removed userId with
 * 403 MEMBER_REMOVED — otherwise the removed member's client, which retries the
 * join automatically, silently re-adds itself moments after being removed.
 *
 * The window bounds how long the removal stays server-enforced with NO ONE
 * acting: after expiry a rejoin with the sync code is possible again, which is
 * the legitimate re-add path (security-ux Invariant 4 requires immediate removal
 * from the member list, not a permanent ban).
 *
 * A removal made by mistake does not have to be waited out. The owner can delete
 * this key on demand via `DELETE /api/family/:id/kicked/:uid` (owner-only,
 * idempotent, `routes/family.ts`), after which the user may rejoin with the sync
 * code immediately — lifting the ban does not re-add them. The TTL is therefore
 * the unattended recovery bound, not the only remedy. Still deliberately
 * hours-scale rather than days: while the tombstone lives the removed user
 * cannot return at all (the sync code and a QR token are both refused), so an
 * owner who is unreachable would otherwise strand them for days.
 *
 * Comfortably above `KV_MIN_TTL_SECONDS` (60), and an integer, so the KV `put`
 * cannot be rejected for a sub-minimum `expirationTtl`.
 */
export const KICKED_TOMBSTONE_TTL_SECONDS = 6 * 60 * 60;

/**
 * Value stored at `kicked:{familyId}:{userId}`.
 *
 * Only the key's PRESENCE gates joins — the join handler never parses this
 * value. Both fields are diagnostic (support / audit: who removed whom, when),
 * so a corrupted or legacy-shaped value still blocks the rejoin.
 */
export interface KickedRecord {
  /** ISO timestamp of the removal. */
  removedAt: string;
  /** userId of the owner who performed the removal. */
  removedBy: string;
}

export interface BookEntry {
  bookId: string;
  title: string;
  author: string;
  isbn: string;
  coverUrl: string;
  readmooUrl: string;
  category: string;
  isShared: number; // BoolFlag: 0 = false, 1 = true
  isArchived?: number;
  // Readmoo series: all three present or all absent (shared `parseBookSeries`).
  seriesId?: string;
  seriesTitle?: string;
  seriesOrder?: number;
}

/** `all-shared` = every shared book; `explicit` = the shared ones among `bookIds`. */
export type SelectionMode = "all-shared" | "explicit";

export interface PublicShelf {
  shelfId: string;
  shareToken: string;
  title: string;
  expiresDays: number | null;
  createdAt: number;
  expiresAt: number | null;
  selectionMode: SelectionMode;
  /** Only on an `explicit` shelf; never written on an `all-shared` one. */
  bookIds?: string[];
  /** The code a visitor must send, plaintext; absent = none needed. Never copied into the
   *  `public:{shareToken}` snapshot. Rules: `services/publicShelfAccess.ts`. */
  accessCode?: string;
}

/** Which books a shelf shows, as sent on create and update. */
export type PublicShelfSelection =
  | { selectionMode: "all-shared" }
  | { selectionMode: "explicit"; bookIds: string[] };

/**
 * `publicshelves:{userId}` — the single source of truth for a user's public
 * shelves (and therefore for every live share token).
 *
 * Split out of `user:{userId}` on purpose: that record is a read-modify-write
 * blob with no CAS, and the books hot path (`PUT`/`PATCH /api/user/:id/books`)
 * rewrites it wholesale. With the shelf list living inside it, a books sync
 * carrying a stale read (KV cross-colo reads can lag ~60s) could roll a
 * revoked share token back to life and re-publish a snapshot the owner had
 * just deleted. Only the four public-shelf write handlers write THIS key, so
 * no books/family-prefs save can ever roll it back. (`deleteAccountKeys` and
 * `wipeAccountData` in `services/accountDeletion.ts` additionally `delete` it as
 * part of whole-account teardown — a wipe, not a list write.)
 *
 * Lazy migration: absent key ⇒ fall back to the legacy
 * `UserBooksRecord.publicSharing` field; the next public-shelf write handler
 * call creates it. See `resolvePublicShelves` in `services/publicShelf.ts`.
 */
export interface PublicShelvesRecord {
  shelves: PublicShelf[];
}

export interface PublicShelfSnapshot {
  userId: string;
  shelfId: string;
  title: string;
  books: BookEntry[];
  createdAt: number;
  expiresAt: number | null;
}

/** Shelves per account, expired ones included. */
export const MAX_PUBLIC_SHELVES = 5;

export interface UserBooksRecord {
  schemaVersion: number;
  userId: string;
  displayName: string;
  books: BookEntry[];
  lastUpdated: string;
  /** LEGACY public-shelf list, superseded by `publicshelves:{userId}`: only the lazy-migration read fallback,
   *  never given a new value. See .claude/rules/backend.md → KV Key Patterns (public shelves). */
  publicSharing?: { shelves: PublicShelf[] };
  /** Per-viewer private family-shelf prefs (v1.5.0+), copy-scoped `"{ownerId}:{bookId}"` refs: `hidden` from
   *  the viewer's own view, `favorites` (我的最愛, v1.6.0+). Each list capped at `MAX_FAMILY_PREF_ENTRIES`. */
  familyShelfPrefs?: { hidden: string[]; favorites: string[] };
  /** SERVER-OWNED (#312): real ids of books removed while NOT shared, oldest first, capped at
   *  `MAX_REMOVED_UNSHARED_BOOK_IDS`. Only the books PUT computes it; a client-sent value is ignored. */
  removedUnsharedBookIds?: string[];
}

/**
 * Cap on `UserBooksRecord.removedUnsharedBookIds` — the newest entries are
 * kept. With each id at most `MAX_REMOVED_UNSHARED_BOOK_ID_LENGTH` (32) chars,
 * an entry serializes to ≤ 35 bytes (quotes + comma), so the list is ≤ ~35KB.
 * No time-based expiry: a tombstone only ever keeps a book unshared.
 */
export const MAX_REMOVED_UNSHARED_BOOK_IDS = 1000;

/** Longest bookId ever tombstoned (real Readmoo ids are 15 digits); a longer id is never listed.
 *  Equals the shared storable-id bound `MAX_BOOK_ID_LENGTH`. */
export const MAX_REMOVED_UNSHARED_BOOK_ID_LENGTH = MAX_BOOK_ID_LENGTH;

/**
 * `newbookdefault:{userId}` — the per-user "newly synced books default to
 * shared" setting (#238). Persistent, no TTL. TRUE ⇒ the Extension marks books
 * new to the server as shared at sync time; absent / unreadable / FALSE ⇒
 * default-closed.
 *
 * Split out of `user:{userId}` for the same reason as `publicshelves:{userId}`:
 * that record is a read-modify-write blob with no CAS, so any books / prefs
 * write carrying a stale read could roll an "off" back to "on". Single writer:
 * `PUT /api/user/:id/new-book-default`; `GET /api/user/:id/books` merges it into
 * its response; `DELETE /api/user/:id` deletes it.
 */
export interface NewBookDefaultRecord {
  newBookDefaultShared: BoolFlag;
}

/**
 * `settings:{userId}` — the four settings that follow the account across
 * browsers and the PWA (#460). Persistent, no TTL; every field optional, an
 * absent one meaning "never set on the server". Tied to the user, not the
 * family (security-ux Invariant 5). Single writer:
 * `PATCH /api/user/:id/settings`; `DELETE /api/user/:id` deletes it.
 */
export interface AccountSettingsRecord {
  syncArchived?: BoolFlag;
  autoSyncInterval?: AutoSyncInterval;
  storePageChipEnabled?: BoolFlag;
  floatingIconSize?: FloatingIconSize;
}

/**
 * One browser push subscription in `push:{userId}`. `p256dh` / `auth` are the
 * subscription's base64url keys; `refreshedAt` is the last time a device
 * re-registered it or a delivery to it succeeded, and an entry older than
 * `PUSH_SUBSCRIPTION_MAX_AGE_SEC` is dropped on read. `tokenHash` is the
 * `hashAuthToken` of the login that registered it: nothing is sent to the entry
 * once `token:{tokenHash}` is gone. Never returned or logged.
 */
export interface PushSubscriptionEntry {
  endpoint: string;
  p256dh: string;
  auth: string;
  tokenHash: string;
  createdAt: string;
  refreshedAt: string;
}

/**
 * `push:{userId}` — the account's push subscriptions, one per device. Writers:
 * `PUT` / `POST .../push/remove` (`routes/userPush.ts`), the borrow-notify
 * write-back (`services/borrowNotify.ts`) and the account teardown.
 */
export interface PushSubscriptionRecord {
  subscriptions: PushSubscriptionEntry[];
}

/** Subscriptions kept per account; registering one more drops the least recently refreshed. */
export const MAX_PUSH_SUBSCRIPTIONS = 10;

/** 30 days: an entry not refreshed for this long is dropped, and the key's `expirationTtl` on every write. */
export const PUSH_SUBSCRIPTION_MAX_AGE_SEC = 30 * 24 * 60 * 60;

/**
 * Max entries allowed in a single familyShelfPrefs list (v1.5.0+).
 *
 * This is a PER-LIST cap: `hidden` and `favorites` are each capped at this
 * count independently. Enforced by `parseFamilyPrefs` in `routes/user.ts`,
 * which returns 400 INVALID_PAYLOAD when a deduped present list exceeds it.
 *
 * Sizing rationale — kept reachable under the body guard:
 *   The request-body guard in `index.ts` is per-route (`bodyLimitFor` in
 *   `utils/bodyLimit.ts`); `/family-prefs` keeps the 256KB default
 *   (`DEFAULT_MAX_BODY_SIZE`) — only the books PUT gets 2MB. That guard is the
 *   *outer* defense and rejects oversized bodies with 413 before they reach
 *   this handler. Each valid entry is `"{64-hex ownerId}:{bookId}"`, the
 *   bookId at most `MAX_FAMILY_PREF_BOOK_ID_LENGTH` (32) chars. In JSON
 *   (quotes + comma) a 15-digit Readmoo id costs ~83 bytes and a 32-char
 *   ASCII bookId 100 bytes, so a list stays ≤ ~300KB (a bookId of chars JSON
 *   must escape, ≤ 6 bytes each, raises that to ≤ 260 bytes/entry, ~780KB).
 *   An over-limit payload of 3001 refs with 15-digit ids is ~249KB < 256KB
 *   (shorter test ids, less), so it slips past the body guard and actually
 *   triggers the 400 branch here — keeping that branch reachable and testable
 *   over the real HTTP path; 3001 max-length refs (~300KB) hit the 413 first
 *   on `/family-prefs` (the books PUT's 2MB still reaches 400). A larger cap
 *   (e.g. 10000) would always be pre-empted by the 413 guard, making the 400
 *   branch dead code. Real hidden counts are far smaller than 3000, so this
 *   cap is ample headroom.
 *
 *   Per-list cap vs whole-body guard: the 256KB guard measures the WHOLE
 *   request body, while this cap is PER-LIST. Over-capping BOTH lists at once
 *   (`{ hidden: 3001, favorites: 3001 }`, ≥ ~2 × 3001 × 69 bytes even with the
 *   shortest ids) exceeds 256KB and is pre-empted by the 413 guard, so it never
 *   reaches the 400 branch. The 400 branch stays reachable via a SINGLE
 *   over-capped list of short or 15-digit ids (the other list small or
 *   absent), which stays under 256KB.
 */
export { FAMILY_PREF_MAX_ENTRIES as MAX_FAMILY_PREF_ENTRIES } from "moo-family-bookshelf-shared/familyShelf/prefLimits";

/**
 * Longest bookId accepted in a familyShelfPrefs ref `"{ownerId}:{bookId}"`
 * (#316); real Readmoo ids are 15 digits, legacy ones 7–8. Without it the
 * entry COUNT cap alone bounded nothing per entry. Over ⇒ 400 INVALID_PAYLOAD.
 * Equals the shared storable-id bound `MAX_BOOK_ID_LENGTH`, so every book a
 * books PUT can store fits in a ref. The ref's bookId stays `.{1,N}`, not
 * `isRealBookId`: grandfathered legacy 7–8-digit ids (kept by
 * `dropNewMalformedBookIds`) must remain hideable.
 */
export const MAX_FAMILY_PREF_BOOK_ID_LENGTH = MAX_BOOK_ID_LENGTH;

/** Value of `token:{hash}` (#425), where hash = `hashAuthToken(token)`; the token itself is never stored. */
export interface AuthTokenRecord {
  userId: string;
  /** ISO time of the mint; the absolute cap counts from here. */
  createdAt: string;
  /** Epoch ms matching this put's `expirationTtl`; refresh skips the write when its target is within an hour. */
  expiresAt: number;
}

/** One device's token in `auth:{userId}`: `hash` is its `token:{hash}` key tail, `createdAt` the same as there. */
export interface AuthTokenEntry {
  hash: string;
  createdAt: string;
  /** `BoolFlag.TRUE`: this token was obtained through another token and proved no secret when minted (QR redeem,
   *  TTL-gap refresh). OPTIONAL (added after release): absent ⇒ unmarked, as every record written before it. */
  derived?: BoolFlag;
}

/** `auth:{userId}` as stored (#425): the account's tokens. `MAX_AUTH_TOKENS_PER_USER` is the mint's target; a race
 *  can leave the list briefly over it, and the next secret-proven mint brings it back. */
export interface StoredAuthRecord {
  tokens: AuthTokenEntry[];
  /** Epoch ms of the `verify:{userId}.secretUpdatedAt` the PIN/pattern rotation was written for (#378); a join
   *  that passed against an older verify record is refused. OPTIONAL: absent until such a rotation; later
   *  mints carry the previous record's value forward (`mintAuthToken`). */
  secretAt?: number;
}

/** `auth:{userId}` as read and normalized (`normalizeAuthRecord`, `services/authRecord.ts`). */
export type AuthRecord = StoredAuthRecord;

/** Token TTL: 90 days in seconds — the sliding lifetime of `token:{hash}`, renewed by refresh. */
export const TOKEN_TTL_SECONDS = 90 * 24 * 60 * 60;

/** Absolute token age cap: 180 days from `createdAt` (`code` accounts exempt). */
export const TOKEN_MAX_AGE_SECONDS = 180 * 24 * 60 * 60;

/** How long `token:deleted:{tokenHash}` answers a retried account deletion and refuses a TTL-gap refresh: 1 day (#462). */
export const ACCOUNT_DELETED_MARK_TTL_SECONDS = 24 * 60 * 60;

/** Value of `token:deleting:{userId}` (#468): an account deletion has started and is not finished. */
export interface AccountDeletingMark {
  /** Epoch ms the deletion (or its latest retry) wrote this mark. */
  startedAt: number;
  /** Share tokens known at that moment, kept across retries because `publicshelves:` may already be gone. */
  shareTokens: string[];
}

/** Upper bound of `token:deleting:{userId}`: 1 day. The sweep usually retires it earlier; this outlasts a daily KV quota reset. */
export const ACCOUNT_DELETING_MARK_TTL_SECONDS = 24 * 60 * 60;

/** A create or manual join is refused while a mark is younger than this (2 minutes): requests in flight when the deletion
 *  started should have landed and been wiped by then, and it outlasts the ~60s KV cache. An estimate, not measured. */
export const ACCOUNT_RECREATE_COOLDOWN_MS = 2 * 60 * 1000;

/** Tokens one account may hold at once (one per device); eviction order: `evictForNewToken`, `services/authTokens.ts`. */
export const MAX_AUTH_TOKENS_PER_USER = 5;

/** Refresh writes nothing when its target expiry is within this of the stored `expiresAt` (1 hour). */
export const TOKEN_RENEW_SKIP_WINDOW_MS = 60 * 60 * 1000;

/** OTP TTL: 5 minutes in seconds. */
export const OTP_TTL_SECONDS = 5 * 60;

/** QR token TTL: 5 minutes in seconds. An operator-written rescue record sets its own, 3600s (worker/DEPLOY.md). */
export const QR_TOKEN_TTL_SECONDS = 5 * 60;

export interface QrTokenRecord {
  userId: string;
  /** `hashAuthToken` of the token that minted it, equal to its `hash` in the `auth:` list (#425). OPTIONAL
   *  (added after release): absent, or an older `qr:`-salted value, matches no entry ⇒ never bypasses
   *  verification (`isQrBoundToListedToken`, `services/authRecord.ts`). */
  tokenHash?: string;
  /** `BoolFlag.TRUE`: an operator-issued rescue link, which skips verification (`passJoinVerificationGate`,
   *  `routes/family.ts`). Only written by hand into KV (worker/DEPLOY.md → 救援連結); `POST /qr-token` never writes it. */
  rescue?: BoolFlag;
}

/** Verification method for PWA login. */
export type VerifyMethod = "pin" | "pattern" | "code" | "none";

/** `VerifyRecord.version` of a pepper-keyed hash: HMAC-SHA256(VERIFY_PEPPER, salt + secret). */
export const VERIFY_HASH_VERSION_PEPPER = 2;

export interface VerifyRecord {
  method: VerifyMethod;
  /** Hex hash of salt + secret, scheme per `version`. null when method is 'code' or 'none'. */
  hash: string | null;
  /** Random hex salt for hashing. null when method is 'code' or 'none'. */
  salt: string | null;
  /** Whether user has been prompted to set up verification (0 or 1). */
  prompted: number;
  /** Epoch ms of the last secret/method change (only `PUT /:id/verify` advances it); older failure streaks are
   *  void. OPTIONAL, absent ⇒ stays locked: .claude/rules/backend.md → Service, middleware and KV invariants. */
  secretUpdatedAt?: number;
  /**
   * Hash scheme of `hash`. OPTIONAL (added after release): absent or 1 =
   * SHA-256(salt + secret) (`hashSecret`); {@link VERIFY_HASH_VERSION_PEPPER} (2)
   * = HMAC-SHA256(pepper, salt + secret) (`hashSecretWithPepper`). Any other
   * value is refused by the gate with 503 VERIFY_UNAVAILABLE.
   */
  version?: number;
  /** v2 only: `pepperFingerprint` of the pepper that produced `hash`. OPTIONAL (added after release). */
  pepperId?: string;
}

/**
 * Verification failure accounting, scoped to a (target user, caller) pair and
 * stored under `verifyfail:{userId}:{callerKey}` with a TTL.
 *
 * Deliberately NOT part of `VerifyRecord`: the join endpoint is public and the
 * submitted userId is guessable, so a counter living on the account itself would
 * let any stranger lock the account owner out. Keying on the caller means an
 * attacker can only ever lock themselves out, and the TTL guarantees the entry
 * disappears on its own.
 */
export interface VerifyFailRecord {
  /** Consecutive failed verification attempts from this caller. */
  failCount: number;
  /** Lockout expiry timestamp (ms) for this caller. null if not locked. */
  lockedUntil: number | null;
  /** Epoch ms this caller's failure streak began, kept across a lockout; void if before `secretUpdatedAt`.
   *  OPTIONAL, absent ⇒ never void: .claude/rules/backend.md → Service, middleware and KV invariants. */
  startedAt?: number;
}

export interface OtpRecord {
  code: string;
  createdAt: string;
}

/** Max consecutive failures before lockout. */
export const VERIFY_MAX_FAILURES = 5;
/**
 * Lockout duration: 15 minutes in ms.
 *
 * INVARIANT: `VERIFY_LOCKOUT_MS === VERIFY_FAIL_TTL_SECONDS * 1000`. The entry
 * must expire exactly when the lockout ends. This is what makes it harmless for
 * `chargeFailure` to preserve `startedAt` across the lockout reset: the record
 * cannot outlive its own lockout, so the stale streak start is never reused.
 *
 * If they diverge:
 * - TTL SHORTER than the lockout → the entry vanishes mid-lockout and the
 *   lockout is silently truncated.
 * - TTL LONGER than the lockout → a failure arriving after the lockout ended
 *   continues the pre-lockout streak, so `startedAt` no longer describes the
 *   current streak and the `secretUpdatedAt` void comparison misjudges it.
 */
export const VERIFY_LOCKOUT_MS = 15 * 60 * 1000;
/**
 * TTL for `verifyfail:*` entries: 900s, matching the 15-minute lockout window.
 * Must stay equal to `VERIFY_LOCKOUT_MS` — see the invariant documented there.
 */
export const VERIFY_FAIL_TTL_SECONDS = 15 * 60;
