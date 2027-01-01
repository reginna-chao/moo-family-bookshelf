/** `POST /api/family/:id/borrow/batch` — several borrow requests in one index write. A partly accepted batch is
 *  a 200 with `rejected`. Contract: docs/architecture.md → 批次借閱. */
import { OpenAPIHono, createRoute } from "@hono/zod-openapi";
import type { Context } from "hono";
import { BORROW_BATCH_MAX_ITEMS } from "moo-family-bookshelf-shared/borrow/limits";
import type { Env } from "../utils/env";
import {
  findMember,
  normalizeFamilyRecord,
  type BorrowRequest,
  type FamilyMember,
} from "../kv/schema";
import { getFamilyRecord } from "../kv/families";
import { isActiveMember } from "../services/membership";
import { notifyBorrowEvent } from "../services/borrowNotify";
import { rememberLoans } from "../services/borrowedBooks";
import {
  isMemberLendingEnabled,
  parseBorrowItem,
  planBorrowBatch,
  type BorrowItem,
  type BorrowItemParse,
} from "../services/borrowCreate";
import {
  hasWriterLeft,
  settleDepartedWriter,
} from "../services/borrowDeparture";
import {
  readBorrowIndex,
  writeBorrowIndexAsMember,
  writeBorrowPointer,
} from "../services/borrowIndex";
import { runInBackground } from "../utils/background";
import { isJsonObject } from "../utils/validation";
import { getAuthenticatedUserId } from "../middleware/auth";
import { enforcePerUserRateLimit } from "../middleware/rateLimit";
import { defaultHook, jsonRes } from "../utils/openapi";
import { jsonError } from "../utils/errors";
import { FamilyIdParam } from "../schemas/common";

export const borrowBatchRoutes = new OpenAPIHono<{ Bindings: Env }>({
  defaultHook,
});

const createBorrowBatchRoute = createRoute({
  method: "post",
  path: "/family/{id}/borrow/batch",
  tags: ["Borrow"],
  summary: "Create several borrow requests at once",
  description:
    `Body: \`{ items }\`, 1 to ${BORROW_BATCH_MAX_ITEMS} items with the fields of the single-book route. ` +
    "One malformed item refuses the whole request; an item that cannot be " +
    "borrowed is returned in `rejected` with its code while the others are " +
    "created, so a partly accepted batch is a 200.",
  request: {
    params: FamilyIdParam,
  },
  responses: {
    200: jsonRes("Created requests and rejected items"),
    400: jsonRes("Invalid input"),
    401: jsonRes("Unauthorized"),
    403: jsonRes("Forbidden"),
    404: jsonRes("Family not found"),
    429: jsonRes("Rate limited"),
    500: jsonRes("Internal error"),
  },
});

type BorrowItemsParse =
  { ok: true; items: BorrowItem[] } | Extract<BorrowItemParse, { ok: false }>;

/** Validate the whole body, zero I/O; the first malformed item is the answer for the request. */
function parseBorrowItems(body: unknown): BorrowItemsParse {
  const rawItems = isJsonObject(body) ? body.items : undefined;
  if (
    !Array.isArray(rawItems) ||
    rawItems.length === 0 ||
    rawItems.length > BORROW_BATCH_MAX_ITEMS
  ) {
    return {
      ok: false,
      code: "INVALID_FIELDS",
      message: `items must be an array of 1 to ${BORROW_BATCH_MAX_ITEMS} borrow items`,
    };
  }

  const items: BorrowItem[] = [];
  for (const raw of rawItems as unknown[]) {
    const parsed = parseBorrowItem(raw);
    if (!parsed.ok) return parsed;
    items.push(parsed.item);
  }
  return { ok: true, items };
}

/** The ACTIVE users (#222) among the caller and the items' owners: one parallel pointer read per distinct
 *  LISTED user, none for an unlisted one, so made-up owner ids cost nothing. */
async function readActiveParties(
  kv: KVNamespace,
  familyId: string,
  callerId: string,
  items: readonly BorrowItem[],
  members: FamilyMember[],
): Promise<ReadonlySet<string>> {
  const userIds = [...new Set([callerId, ...items.map((i) => i.ownerId)])];
  const verdicts = await Promise.all(
    userIds.map((id) => isActiveMember(kv, familyId, id, members)),
  );
  return new Set(userIds.filter((_, index) => verdicts[index]));
}

/** Persist the accepted requests: ALL pointers first, then the index once, so a failure leaves only orphan
 *  pointers, never a PENDING ghost. Rationale: .claude/rules/backend.md → KV Key Patterns (borrow index). */
async function writeAcceptedRequests(
  kv: KVNamespace,
  familyId: string,
  existing: BorrowRequest[],
  accepted: BorrowRequest[],
  members: FamilyMember[],
): Promise<{ dropped: BorrowRequest[] }> {
  await Promise.all(
    accepted.map((r) => writeBorrowPointer(kv, r.requestId, familyId)),
  );
  return writeBorrowIndexAsMember(
    kv,
    familyId,
    [...existing, ...accepted],
    members,
  );
}

/** The `403 NOT_FAMILY_MEMBER`: one builder, so the check after a write answers exactly like the one before it. */
function notFamilyMemberResponse(c: Context<{ Bindings: Env }>) {
  return jsonError(
    c,
    403,
    "NOT_FAMILY_MEMBER",
    "You are not a member of this family",
  );
}

/** After the index write, before any notification: a caller who has left by now gets the 403 at once and their
 *  records settled in the background; `null` = still a member. docs/architecture.md → 借閱請求的狀態與結算. */
async function refuseDepartedWriter(
  c: Context<{ Bindings: Env }>,
  familyId: string,
  userId: string,
): Promise<ReturnType<typeof notFamilyMemberResponse> | null> {
  if (!(await hasWriterLeft(c.env.KV, familyId, userId))) return null;
  runInBackground(c, settleDepartedWriter(c.env.KV, familyId, userId));
  return notFamilyMemberResponse(c);
}

borrowBatchRoutes.openapi(createBorrowBatchRoute, async (c) => {
  // Format already enforced by FamilyIdParam (400 INVALID_FAMILY_ID).
  const { id: familyId } = c.req.valid("param");

  const userId = getAuthenticatedUserId(c);
  if (!userId) {
    return jsonError(c, 401, "UNAUTHORIZED", "Authentication required");
  }

  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return jsonError(c, 400, "INVALID_JSON", "Request body must be valid JSON");
  }

  // Every format check runs before the charge, like the single-book route.
  const parsed = parseBorrowItems(body);
  if (!parsed.ok) return jsonError(c, 400, parsed.code, parsed.message);

  // Its own scope: a batch may write 21 keys, so it is counted apart from `borrow-create`.
  const rateLimitResponse = await enforcePerUserRateLimit(c, {
    userId,
    scope: "borrow-batch",
    max: 3,
    windowSec: 60,
  });
  if (rateLimitResponse) return rateLimitResponse;

  const raw = await getFamilyRecord(c.env.KV, familyId);
  if (!raw) {
    return jsonError(c, 404, "FAMILY_NOT_FOUND", "Family not found");
  }
  const { members } = normalizeFamilyRecord(raw);

  const activeIds = await readActiveParties(
    c.env.KV,
    familyId,
    userId,
    parsed.items,
    members,
  );
  if (!activeIds.has(userId)) {
    return notFamilyMemberResponse(c);
  }

  const caller = findMember(members, userId);
  if (!caller) {
    return jsonError(c, 500, "INTERNAL_ERROR", "Member lookup failed");
  }
  // The caller's own switch refuses the whole request; an owner's refuses only that owner's items.
  if (!isMemberLendingEnabled(caller)) {
    return jsonError(
      c,
      403,
      "LENDING_DISABLED",
      "Lending is disabled for one or both members",
    );
  }

  const { requests } = await readBorrowIndex(c.env.KV, familyId);
  const { accepted, rejected } = planBorrowBatch({
    items: parsed.items,
    familyId,
    callerId: userId,
    callerName: caller.displayName,
    activeOwnerIds: activeIds,
    members,
    requests,
    now: new Date().toISOString(),
    newId: () => crypto.randomUUID(),
  });

  if (accepted.length > 0) {
    const { dropped } = await writeAcceptedRequests(
      c.env.KV,
      familyId,
      requests,
      accepted,
      members,
    );

    // What left the index may hold finished loans the lasting list does not have yet.
    runInBackground(c, rememberLoans(c.env.KV, familyId, dropped));

    const departed = await refuseDepartedWriter(c, familyId, userId);
    if (departed) return departed;

    // After the write, outside the response: ONE notification per owner, however many books.
    for (const ownerId of new Set(accepted.map((r) => r.ownerId))) {
      runInBackground(c, notifyBorrowEvent(c.env, ownerId, "borrow-request"));
    }
  }

  return c.json({ data: { created: accepted, rejected } }, 200);
});
