import { OpenAPIHono, createRoute } from "@hono/zod-openapi";
import type { Context, TypedResponse } from "hono";
import { ACCESS_CODE_HEADER } from "moo-family-bookshelf-shared/publicShelf/accessCode";
import type { Env } from "../utils/env";
import {
  BoolFlag,
  MAX_PUBLIC_SHELVES,
  type PublicShelf,
  type PublicShelfSelection,
  type PublicShelfSnapshot,
  type PublicShelvesRecord,
  type UserBooksRecord,
} from "../kv/schema";
import {
  getPublicShelves,
  putPublicShelves,
  getPublicSnapshot,
  hasPublicSnapshot,
  deletePublicSnapshot,
} from "../kv/publicShelves";
import { getAccountDeletingMark } from "../kv/accountDeleting";
import { getUserBooksRecord } from "../kv/users";
import {
  sanitizePublicShelfTitle,
  isValidExpiresDays,
  sanitizeCoverUrl,
  sanitizeReadmooUrl,
  isJsonObject,
  parseRequiredBoolFlag,
} from "../utils/validation";
import { getAuthenticatedUserId } from "../middleware/auth";
import { enforcePerUserRateLimit } from "../middleware/rateLimit";
import { defaultHook, jsonRes } from "../utils/openapi";
import { jsonError, type ErrorBody } from "../utils/errors";
import {
  UserIdParam,
  UserShelfParams,
  ShareTokenParam,
} from "../schemas/common";
import {
  canHoldSnapshot,
  writePublicSnapshot,
  resolvePublicShelves,
  keepCurrentlySharedBooks,
} from "../services/publicShelf";
import {
  applyAccessCode,
  checkAccessCode,
  renewAccessCode,
} from "../services/publicShelfAccess";
import {
  applyShelfSelection,
  parseShelfSelection,
} from "../services/publicShelfSelection";

// ── Helpers ────────────────────────────────────────────────────

/** Shared per-userId write ceiling for the four public-shelf write handlers. */
export const PUBLIC_SHELF_WRITE_LIMIT = {
  scope: "public-shelf",
  max: 30,
  windowSec: 3600,
} as const;

function generateShareToken(): string {
  return crypto.randomUUID().replace(/-/g, "");
}

function authGuard(
  c: Context<{ Bindings: Env }>,
  userId: string,
): (Response & TypedResponse<ErrorBody, 401 | 403, "json">) | null {
  const authUserId = getAuthenticatedUserId(c);
  if (!authUserId) {
    return jsonError(c, 401, "UNAUTHORIZED", "Authentication required");
  }
  if (authUserId !== userId) {
    return jsonError(c, 403, "FORBIDDEN", "Cannot access another user's data");
  }
  return null;
}

function publicShelfNotFound(
  c: Context<{ Bindings: Env }>,
): Response & TypedResponse<ErrorBody, 404, "json"> {
  return jsonError(
    c,
    404,
    "PUBLIC_SHELF_NOT_FOUND",
    "Public shelf not found or expired",
  );
}

/** The 403 for a shelf whose code was not sent or does not match, or `null` to go on. It names no title,
 *  book or id. */
function accessCodeRefusal(
  c: Context<{ Bindings: Env }>,
  shelf: PublicShelf,
): (Response & TypedResponse<ErrorBody, 403, "json">) | null {
  const verdict = checkAccessCode(shelf, c.req.header(ACCESS_CODE_HEADER));
  if (verdict === "ok") return null;
  if (verdict === "required") {
    return jsonError(
      c,
      403,
      "ACCESS_CODE_REQUIRED",
      "This public shelf requires an access code",
    );
  }
  return jsonError(c, 403, "ACCESS_CODE_INVALID", "Incorrect access code");
}

/** The single call site of `putPublicShelves`: `publicshelves:{userId}` has one writer domain, the four
 *  handlers below. Rationale: .claude/rules/backend.md → KV Key Patterns (single-writer domain). */
async function writePublicShelves(
  kv: KVNamespace,
  userId: string,
  shelves: PublicShelf[],
): Promise<void> {
  const record: PublicShelvesRecord = { shelves };
  await putPublicShelves(kv, userId, record);
}

/** Shelf list: pointer key, else `user:{userId}`, whose record is handed back so the public read's filter
 *  never reads it twice. `fallbackRecord` is null on a pointer hit (and on a miss with no record). */
async function readPublicShelvesWithFallback(
  kv: KVNamespace,
  userId: string,
): Promise<{ shelves: PublicShelf[]; fallbackRecord: UserBooksRecord | null }> {
  const pointer = await getPublicShelves(kv, userId);
  if (pointer) {
    return {
      shelves: resolvePublicShelves(pointer, null).shelves,
      fallbackRecord: null,
    };
  }
  const record = await getUserBooksRecord(kv, userId);
  return {
    shelves: resolvePublicShelves(null, record).shelves,
    fallbackRecord: record,
  };
}

/** Shelf list for the list-only paths (list, DELETE). See docs/architecture.md → 公開書櫃的寫入與撤銷. */
async function readPublicShelves(
  kv: KVNamespace,
  userId: string,
): Promise<PublicShelf[]> {
  const { shelves } = await readPublicShelvesWithFallback(kv, userId);
  return shelves;
}

interface ShelfLookup {
  record: UserBooksRecord;
  shelves: PublicShelf[];
  idx: number;
}

/** Locate a shelf for update / reset-token: pointer key + books record in parallel (a missing record
 *  is "not found"). DELETE never comes here — docs/architecture.md → 公開書櫃的寫入與撤銷. */
async function findShelf(
  kv: KVNamespace,
  userId: string,
  shelfId: string,
): Promise<ShelfLookup | null> {
  const [pointer, record] = await Promise.all([
    getPublicShelves(kv, userId),
    getUserBooksRecord(kv, userId),
  ]);
  if (!record) return null;
  const { shelves } = resolvePublicShelves(pointer, record);
  const idx = shelves.findIndex((s) => s.shelfId === shelfId);
  if (idx === -1) return null;
  return { record, shelves, idx };
}

/** Does a snapshot promise a LONGER lifetime than its shelf? `null` = permanent = +∞, so a permanent
 *  shelf is never outlived; against a time-limited one, a permanent or later snapshot is. */
function snapshotOutlivesShelf(
  snapshotExpiresAt: number | null,
  shelfExpiresAt: number | null,
): boolean {
  if (shelfExpiresAt === null) return false; // shelf permanent: nothing outlives it
  return snapshotExpiresAt === null || snapshotExpiresAt > shelfExpiresAt;
}

/** The shelf this snapshot belongs to, or `null` when it is dead. Live = the owner's list still has `shelfId`
 *  with THIS token and the snapshot does not outlive it. .claude/rules/backend.md → KV Key Patterns. */
function findLiveShelf(
  snapshot: PublicShelfSnapshot,
  shareToken: string,
  shelves: PublicShelf[],
): PublicShelf | null {
  const shelf = shelves.find((s) => s.shelfId === snapshot.shelfId);
  if (!shelf || shelf.shareToken !== shareToken) return null;
  if (snapshotOutlivesShelf(snapshot.expiresAt, shelf.expiresAt)) return null;
  return shelf;
}

/** The field errors POST and PUT share, checked in this order: title, expiresDays, book selection, access code. */
const INVALID_TITLE = {
  code: "INVALID_TITLE",
  message: "Title must be 1–60 characters",
};
const INVALID_EXPIRES_DAYS = {
  code: "INVALID_EXPIRES_DAYS",
  message: "expiresDays must be 7, 30, 60, 90, or null",
};
const INVALID_BOOK_SELECTION = {
  code: "INVALID_BOOK_SELECTION",
  message:
    "selectionMode must be all-shared (without bookIds) or explicit with a valid bookIds list",
};
const INVALID_ACCESS_CODE_ENABLED = {
  code: "INVALID_ACCESS_CODE_ENABLED",
  message: "accessCodeEnabled must be 0 or 1",
};

/** `undefined` = not sent (the only absent value); `null` = invalid, `null` itself included. */
function parseAccessCodeEnabled(value: unknown): BoolFlag | null | undefined {
  return value === undefined ? undefined : parseRequiredBoolFlag(value);
}

function expiresAtFrom(expiresDays: number | null, now: number): number | null {
  return expiresDays ? now + expiresDays * 86_400_000 : null;
}

/** The fields a PUT body names; an absent one is left as stored. */
interface ShelfEdit {
  title?: string;
  expiresDays?: number | null;
  selection: PublicShelfSelection | null;
  accessCodeEnabled?: BoolFlag;
}

type ShelfEditResult =
  { ok: true; edit: ShelfEdit } | { ok: false; code: string; message: string };

function parseShelfEdit(body: Record<string, unknown>): ShelfEditResult {
  const { title, expiresDays, selectionMode, bookIds, accessCodeEnabled } =
    body;
  const fields = [
    title,
    expiresDays,
    selectionMode,
    bookIds,
    accessCodeEnabled,
  ];
  if (fields.every((v) => v === undefined)) {
    return {
      ok: false,
      code: "INVALID_PAYLOAD",
      message: "At least one of title or expiresDays is required",
    };
  }

  const edit: ShelfEdit = { selection: null };
  if (title !== undefined) {
    const sanitized = sanitizePublicShelfTitle(title);
    if (sanitized === null) return { ok: false, ...INVALID_TITLE };
    edit.title = sanitized;
  }
  if (expiresDays !== undefined) {
    if (!isValidExpiresDays(expiresDays)) {
      return { ok: false, ...INVALID_EXPIRES_DAYS };
    }
    edit.expiresDays = expiresDays;
  }
  const parsed = parseShelfSelection(body);
  if (!parsed.ok) return { ok: false, ...INVALID_BOOK_SELECTION };
  edit.selection = parsed.selection;
  const enabled = parseAccessCodeEnabled(accessCodeEnabled);
  if (enabled === null) return { ok: false, ...INVALID_ACCESS_CODE_ENABLED };
  edit.accessCodeEnabled = enabled;
  return { ok: true, edit };
}

function applyShelfEdit(shelf: PublicShelf, edit: ShelfEdit): PublicShelf {
  const next = edit.selection
    ? applyShelfSelection(shelf, edit.selection)
    : { ...shelf };
  if (edit.title !== undefined) next.title = edit.title;
  if (edit.expiresDays !== undefined) {
    next.expiresDays = edit.expiresDays;
    next.expiresAt = expiresAtFrom(edit.expiresDays, Date.now());
  }
  if (edit.accessCodeEnabled === undefined) return next;
  return applyAccessCode(next, edit.accessCodeEnabled);
}

/** Store an edited shelf. `false` = nothing written: the shelf is live but its snapshot is gone, so the
 *  link counts as revoked. Write orders: docs/architecture.md → 找不到就不重建. */
async function saveEditedShelf(
  kv: KVNamespace,
  userId: string,
  { record, shelves, idx }: ShelfLookup,
  edited: PublicShelf,
): Promise<boolean> {
  const stored = shelves[idx];
  const list = shelves.map((s, i) => (i === idx ? edited : s));

  if (!canHoldSnapshot(stored)) {
    // Expired: snapshot first, so a failed list put leaves it expired and the owner can press again.
    await writePublicSnapshot(kv, userId, edited, record.books);
    await writePublicShelves(kv, userId, list);
    return true;
  }

  if (!(await hasPublicSnapshot(kv, stored.shareToken))) return false;
  await writePublicShelves(kv, userId, list);
  await writePublicSnapshot(kv, userId, edited, record.books);
  return true;
}

// ── Route definitions (authenticated) ────────────────────────

const getPublicShelvesRoute = createRoute({
  method: "get",
  path: "/{id}/public-shelf",
  tags: ["PublicShelf"],
  summary: "List user public shelves",
  request: {
    params: UserIdParam,
  },
  responses: {
    200: jsonRes("List of public shelves"),
    400: jsonRes("Invalid input"),
    401: jsonRes("Unauthorized"),
    403: jsonRes("Forbidden"),
  },
});

const createPublicShelfRoute = createRoute({
  method: "post",
  path: "/{id}/public-shelf",
  tags: ["PublicShelf"],
  summary: "Create a public shelf",
  request: {
    params: UserIdParam,
  },
  responses: {
    201: jsonRes("Public shelf created"),
    400: jsonRes("Invalid input"),
    401: jsonRes("Unauthorized"),
    403: jsonRes("Forbidden"),
    409: jsonRes("Max shelves reached"),
    429: jsonRes("Rate limited"),
  },
});

const updatePublicShelfRoute = createRoute({
  method: "put",
  path: "/{id}/public-shelf/{shelfId}",
  tags: ["PublicShelf"],
  summary: "Update a public shelf",
  request: {
    params: UserShelfParams,
  },
  responses: {
    200: jsonRes("Updated public shelf"),
    400: jsonRes("Invalid input"),
    401: jsonRes("Unauthorized"),
    403: jsonRes("Forbidden"),
    404: jsonRes("Shelf not found"),
    409: jsonRes("Public link missing"),
    429: jsonRes("Rate limited"),
  },
});

const resetTokenRoute = createRoute({
  method: "post",
  path: "/{id}/public-shelf/{shelfId}/reset-token",
  tags: ["PublicShelf"],
  summary: "Reset public shelf share token",
  request: {
    params: UserShelfParams,
  },
  responses: {
    200: jsonRes("Token reset successfully"),
    400: jsonRes("Invalid input"),
    401: jsonRes("Unauthorized"),
    403: jsonRes("Forbidden"),
    404: jsonRes("Shelf not found"),
    429: jsonRes("Rate limited"),
  },
});

const deletePublicShelfRoute = createRoute({
  method: "delete",
  path: "/{id}/public-shelf/{shelfId}",
  tags: ["PublicShelf"],
  summary: "Delete a public shelf",
  request: {
    params: UserShelfParams,
  },
  responses: {
    204: { description: "Shelf deleted" },
    400: jsonRes("Invalid input"),
    401: jsonRes("Unauthorized"),
    403: jsonRes("Forbidden"),
    404: jsonRes("Shelf not found"),
    429: jsonRes("Rate limited"),
  },
});

// ── Route definitions (public query) ─────────────────────────

const getPublicSnapshotRoute = createRoute({
  method: "get",
  path: "/public/{shareToken}",
  tags: ["PublicShelf"],
  summary: "Get public shelf by share token",
  request: {
    params: ShareTokenParam,
  },
  responses: {
    200: jsonRes("Public shelf snapshot"),
    400: jsonRes("Invalid token"),
    403: jsonRes("Access code required or incorrect"),
    404: jsonRes("Shelf not found or expired"),
  },
});

// ── Authenticated routes (mounted at /api/user) ───────────────

export const publicShelfRoutes = new OpenAPIHono<{ Bindings: Env }>({
  defaultHook,
});

// GET /api/user/:id/public-shelf
publicShelfRoutes.openapi(getPublicShelvesRoute, async (c) => {
  // Format already enforced by UserIdParam (400 INVALID_USER_ID).
  const { id: userId } = c.req.valid("param");

  const denied = authGuard(c, userId);
  if (denied) return denied;

  // Pointer key first; the books record is read only for an un-migrated owner.
  const shelves = await readPublicShelves(c.env.KV, userId);
  // `maxShelves` also tells a client that this server knows book selection, `accessCodeSupported` that it
  // checks access codes.
  return c.json({
    data: {
      shelves,
      maxShelves: MAX_PUBLIC_SHELVES,
      accessCodeSupported: BoolFlag.TRUE,
    },
  });
});

// POST /api/user/:id/public-shelf
publicShelfRoutes.openapi(createPublicShelfRoute, async (c) => {
  // Format already enforced by UserIdParam (400 INVALID_USER_ID).
  const { id: userId } = c.req.valid("param");

  const denied = authGuard(c, userId);
  if (denied) return denied;

  // Shared "public-shelf" ceiling (30/hr across the four write handlers): bounds one account's burn
  // rate, not a hard bound. See docs/architecture.md → 每帳號寫入上限能擋住什麼.
  const rateLimitResponse = await enforcePerUserRateLimit(c, {
    userId,
    ...PUBLIC_SHELF_WRITE_LIMIT,
  });
  if (rateLimitResponse) return rateLimitResponse;

  let parsed: unknown;
  try {
    parsed = await c.req.json();
  } catch {
    return jsonError(c, 400, "INVALID_JSON", "Request body must be valid JSON");
  }
  // A non-object JSON body (`null`, a primitive, an array) reads as `{}`, so it gets the
  // missing-title 400 below instead of throwing on `body.title` (500).
  const body: Record<string, unknown> = isJsonObject(parsed) ? parsed : {};

  const title = sanitizePublicShelfTitle(body.title);
  if (title === null) {
    return jsonError(c, 400, INVALID_TITLE.code, INVALID_TITLE.message);
  }
  const { expiresDays } = body;
  if (!isValidExpiresDays(expiresDays)) {
    return jsonError(
      c,
      400,
      INVALID_EXPIRES_DAYS.code,
      INVALID_EXPIRES_DAYS.message,
    );
  }
  const parsedSelection = parseShelfSelection(body);
  if (!parsedSelection.ok) {
    return jsonError(
      c,
      400,
      INVALID_BOOK_SELECTION.code,
      INVALID_BOOK_SELECTION.message,
    );
  }
  const accessCodeEnabled = parseAccessCodeEnabled(body.accessCodeEnabled);
  if (accessCodeEnabled === null) {
    return jsonError(
      c,
      400,
      INVALID_ACCESS_CODE_ENABLED.code,
      INVALID_ACCESS_CODE_ENABLED.message,
    );
  }

  // Pointer key + books record in parallel: the shelf list comes from the
  // resolver, the record is still what makes a snapshot possible at all.
  const [pointer, record] = await Promise.all([
    getPublicShelves(c.env.KV, userId),
    getUserBooksRecord(c.env.KV, userId),
  ]);
  if (!record) {
    return jsonError(
      c,
      400,
      "USER_NOT_FOUND",
      "User books must be synced before creating a public shelf",
    );
  }

  const { shelves } = resolvePublicShelves(pointer, record);
  if (shelves.length >= MAX_PUBLIC_SHELVES) {
    return jsonError(
      c,
      409,
      "MAX_SHELVES_REACHED",
      `Maximum ${MAX_PUBLIC_SHELVES} public shelf(s) allowed`,
    );
  }

  const now = Date.now();
  const openShelf: PublicShelf = {
    shelfId: crypto.randomUUID(),
    shareToken: generateShareToken(),
    title,
    expiresDays,
    createdAt: now,
    expiresAt: expiresAtFrom(expiresDays, now),
    ...(parsedSelection.selection ?? { selectionMode: "all-shared" }),
  };
  const shelf = applyAccessCode(openShelf, accessCodeEnabled ?? BoolFlag.FALSE);

  // Snapshot FIRST: once the list is visible its snapshot can be found (#468). A failed list put removes the
  // snapshot here, since a retry mints a new token. See docs/architecture.md → 公開書櫃的寫入與撤銷.
  await writePublicSnapshot(c.env.KV, userId, shelf, record.books);
  try {
    // Writes the pointer key only (never `user:{userId}`); after a legacy fallback this write IS the
    // lazy migration. Rationale: .claude/rules/backend.md → KV Key Patterns.
    await writePublicShelves(c.env.KV, userId, [...shelves, shelf]);
  } catch (err) {
    await deletePublicSnapshot(c.env.KV, shelf.shareToken).catch(() => {
      console.error("PUBLIC_SHELF_SNAPSHOT_CLEANUP_FAILED");
    });
    throw err;
  }

  return c.json({ data: { shelf } }, 201);
});

// PUT /api/user/:id/public-shelf/:shelfId
publicShelfRoutes.openapi(updatePublicShelfRoute, async (c) => {
  // Format already enforced by UserShelfParams (400 INVALID_USER_ID, then
  // INVALID_SHELF_ID).
  const { id: userId, shelfId } = c.req.valid("param");

  const denied = authGuard(c, userId);
  if (denied) return denied;

  // Shared "public-shelf" per-userId write ceiling (30/hr across all four write
  // handlers) — see the create handler for the KV-quota rationale.
  const rateLimitResponse = await enforcePerUserRateLimit(c, {
    userId,
    ...PUBLIC_SHELF_WRITE_LIMIT,
  });
  if (rateLimitResponse) return rateLimitResponse;

  let parsed: unknown;
  try {
    parsed = await c.req.json();
  } catch {
    return jsonError(c, 400, "INVALID_JSON", "Request body must be valid JSON");
  }
  // Non-object JSON body ⇒ `{}` ⇒ the no-fields INVALID_PAYLOAD 400 below (a
  // bare `null` used to throw here and answer 500) — same rule as create.
  const result = parseShelfEdit(isJsonObject(parsed) ? parsed : {});
  if (!result.ok) return jsonError(c, 400, result.code, result.message);

  const found = await findShelf(c.env.KV, userId, shelfId);
  if (!found) {
    return jsonError(c, 404, "SHELF_NOT_FOUND", "Public shelf not found");
  }

  const shelf = applyShelfEdit(found.shelves[found.idx], result.edit);
  if (!(await saveEditedShelf(c.env.KV, userId, found, shelf))) {
    return jsonError(
      c,
      409,
      "PUBLIC_LINK_MISSING",
      "This shelf's public link no longer exists; reset the link to get a new one",
    );
  }

  return c.json({ data: { shelf } });
});

// POST /api/user/:id/public-shelf/:shelfId/reset-token
publicShelfRoutes.openapi(resetTokenRoute, async (c) => {
  // Format already enforced by UserShelfParams (400 INVALID_USER_ID, then
  // INVALID_SHELF_ID).
  const { id: userId, shelfId } = c.req.valid("param");

  const denied = authGuard(c, userId);
  if (denied) return denied;

  // Shared "public-shelf" per-userId write ceiling (30/hr across all four write
  // handlers) — see the create handler for the KV-quota rationale.
  const rateLimitResponse = await enforcePerUserRateLimit(c, {
    userId,
    ...PUBLIC_SHELF_WRITE_LIMIT,
  });
  if (rateLimitResponse) return rateLimitResponse;

  const found = await findShelf(c.env.KV, userId, shelfId);
  if (!found) {
    return jsonError(c, 404, "SHELF_NOT_FOUND", "Public shelf not found");
  }

  const { record, shelves, idx } = found;
  const oldToken = shelves[idx].shareToken;
  const newToken = generateShareToken();
  // A shelf with a code gets a new one together with the new link, in the same list write.
  const shelf = renewAccessCode({ ...shelves[idx], shareToken: newToken });

  // New snapshot → shelf list → old-snapshot delete (a failed delete leaves an orphan the guard
  // refuses). See docs/architecture.md → 公開書櫃的寫入與撤銷.
  await writePublicSnapshot(c.env.KV, userId, shelf, record.books);

  shelves[idx] = shelf;
  await writePublicShelves(c.env.KV, userId, shelves);

  await deletePublicSnapshot(c.env.KV, oldToken);

  return c.json({ data: { shelf } });
});

// DELETE /api/user/:id/public-shelf/:shelfId
publicShelfRoutes.openapi(deletePublicShelfRoute, async (c) => {
  // Format already enforced by UserShelfParams (400 INVALID_USER_ID, then
  // INVALID_SHELF_ID).
  const { id: userId, shelfId } = c.req.valid("param");

  const denied = authGuard(c, userId);
  if (denied) return denied;

  // Shared "public-shelf" per-userId write ceiling (30/hr across all four write
  // handlers) — see the create handler for the KV-quota rationale.
  const rateLimitResponse = await enforcePerUserRateLimit(c, {
    userId,
    ...PUBLIC_SHELF_WRITE_LIMIT,
  });
  if (rateLimitResponse) return rateLimitResponse;

  // Shelf list ONLY, not `findShelf`: revocation must work without `user:{userId}` and costs no books
  // read. See docs/architecture.md → 公開書櫃的寫入與撤銷.
  const shelves = await readPublicShelves(c.env.KV, userId);
  const idx = shelves.findIndex((s) => s.shelfId === shelfId);
  if (idx === -1) {
    return jsonError(c, 404, "SHELF_NOT_FOUND", "Public shelf not found");
  }

  const token = shelves[idx].shareToken;

  // Pointer key FIRST (it IS the revocation), snapshot delete LAST: both partial failures fail closed.
  // An empty `shelves` array means migrated. See docs/architecture.md → 公開書櫃的寫入與撤銷.
  shelves.splice(idx, 1);
  await writePublicShelves(c.env.KV, userId, shelves);

  await deletePublicSnapshot(c.env.KV, token);

  return c.body(null, 204);
});

// ── Public query route (mounted at /api) ──────────────────────

export const publicQueryRoutes = new OpenAPIHono<{ Bindings: Env }>({
  defaultHook,
});

// GET /api/public/:shareToken
publicQueryRoutes.openapi(getPublicSnapshotRoute, async (c) => {
  // Format already enforced by ShareTokenParam (400 INVALID_TOKEN).
  const { shareToken } = c.req.valid("param");

  const snapshot = await getPublicSnapshot(c.env.KV, shareToken);
  if (!snapshot) return publicShelfNotFound(c);

  // Guards: snapshot miss → expiresAt backstop → list check → deletion mark → access code → record read; all
  // but the code answer like a miss. Rationale: .claude/rules/backend.md → KV Key Patterns.
  if (snapshot.expiresAt !== null && snapshot.expiresAt <= Date.now()) {
    return publicShelfNotFound(c);
  }

  // Side-effect-free: a dead orphan is never deleted here. A rotated token can 404 for ~60s on a colo
  // caching the old list. See docs/architecture.md → 公開書櫃的寫入與撤銷.
  const { shelves, fallbackRecord } = await readPublicShelvesWithFallback(
    c.env.KV,
    snapshot.userId,
  );
  const shelf = findLiveShelf(snapshot, shareToken, shelves);
  if (!shelf) return publicShelfNotFound(c);

  // A deletion in progress hides the link before the sweep reaches it (#468). Sequential, no write.
  if ((await getAccountDeletingMark(c.env.KV, snapshot.userId)) !== null) {
    return publicShelfNotFound(c);
  }

  // Against the LISTED shelf, so switching a code on or off needs no snapshot write.
  const refused = accessCodeRefusal(c, shelf);
  if (refused) return refused;

  // Sequential, after the list check: a migrated owner's dead token never pays to parse a large record,
  // and an un-migrated owner's record (null only when the list check already failed) is read exactly once.
  const record =
    fallbackRecord ?? (await getUserBooksRecord(c.env.KV, snapshot.userId));
  if (!record || !Array.isArray(record.books)) return publicShelfNotFound(c);

  return c.json({
    data: {
      title: snapshot.title,
      // Read-side twin of the scrub for pre-whitelist snapshots; response transform only, no KV write.
      // Rationale: .claude/rules/backend.md → KV Key Patterns (public-shelf paragraph).
      books: keepCurrentlySharedBooks(shelf, snapshot.books, record.books).map(
        (b) => ({
          ...b,
          coverUrl: sanitizeCoverUrl(b.coverUrl),
          readmooUrl: sanitizeReadmooUrl(b.readmooUrl),
        }),
      ),
      createdAt: snapshot.createdAt,
      expiresAt: snapshot.expiresAt,
    },
  });
});
