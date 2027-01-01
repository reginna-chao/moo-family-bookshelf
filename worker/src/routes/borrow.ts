import { OpenAPIHono, createRoute } from "@hono/zod-openapi";
import type { Context } from "hono";
import type { Env } from "../utils/env";
import {
  BorrowStatus,
  BORROW_MAX_PENDING_PER_BORROWER,
  type BorrowRequest,
  normalizeFamilyRecord,
  findMember,
} from "../kv/schema";
import { getFamilyRecord } from "../kv/families";
import { isActiveMember } from "../services/membership";
import {
  borrowNotifyTypeForStatus,
  notifyBorrowEvent,
} from "../services/borrowNotify";
import { rememberLoans } from "../services/borrowedBooks";
import { runInBackground } from "../utils/background";
import {
  readBorrowIndex,
  readBorrowPointer,
  writeBorrowIndexAsMember,
  writeBorrowPointer,
} from "../services/borrowIndex";
import {
  isMemberLendingEnabled,
  parseBorrowItem,
} from "../services/borrowCreate";
import {
  hasWriterLeft,
  settleDepartedWriter,
} from "../services/borrowDeparture";
import { getAuthenticatedUserId } from "../middleware/auth";
import { enforcePerUserRateLimit } from "../middleware/rateLimit";
import { defaultHook, jsonRes } from "../utils/openapi";
import { jsonError, type ErrorBody } from "../utils/errors";
import { FamilyIdParam, RequestIdParam } from "../schemas/common";

export const borrowRoutes = new OpenAPIHono<{ Bindings: Env }>({ defaultHook });

// --- Route definitions ---

const createBorrowRoute = createRoute({
  method: "post",
  path: "/family/{id}/borrow",
  tags: ["Borrow"],
  summary: "Create a borrow request",
  request: {
    params: FamilyIdParam,
  },
  responses: {
    201: jsonRes("Borrow request created"),
    400: jsonRes("Invalid input"),
    401: jsonRes("Unauthorized"),
    403: jsonRes("Forbidden"),
    404: jsonRes("Family not found"),
    409: jsonRes("Too many pending borrow requests"),
    429: jsonRes("Rate limited"),
    500: jsonRes("Internal error"),
  },
});

const listBorrowRoute = createRoute({
  method: "get",
  path: "/family/{id}/borrow",
  tags: ["Borrow"],
  summary: "List family borrow requests",
  request: {
    params: FamilyIdParam,
  },
  responses: {
    200: jsonRes("List of borrow requests"),
    400: jsonRes("Invalid input"),
    401: jsonRes("Unauthorized"),
    403: jsonRes("Forbidden"),
    404: jsonRes("Family not found"),
    429: jsonRes("Rate limited"),
  },
});

const updateBorrowRoute = createRoute({
  method: "patch",
  path: "/borrow/{requestId}",
  tags: ["Borrow"],
  summary: "Update borrow request status",
  request: {
    params: RequestIdParam,
  },
  responses: {
    200: jsonRes("Updated borrow request"),
    400: jsonRes("Invalid input"),
    401: jsonRes("Unauthorized"),
    403: jsonRes("Forbidden"),
    404: jsonRes("Request not found"),
    422: jsonRes("Invalid status transition"),
    429: jsonRes("Rate limited"),
  },
});

// --- Handlers ---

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

// POST /api/family/:id/borrow — create borrow request
borrowRoutes.openapi(createBorrowRoute, async (c) => {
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

  // Every format check (cover whitelist included) runs before the charge.
  const parsed = parseBorrowItem(body);
  if (!parsed.ok) return jsonError(c, 400, parsed.code, parsed.message);
  const { bookId, bookTitle, bookAuthor, bookCoverUrl, ownerId } = parsed.item;

  // Per-user rate limit
  const rateLimitResponse = await enforcePerUserRateLimit(c, {
    userId,
    scope: "borrow-create",
    max: 10,
    windowSec: 60,
  });
  if (rateLimitResponse) return rateLimitResponse;

  // Load family record
  const raw = await getFamilyRecord(c.env.KV, familyId);
  if (!raw) {
    return jsonError(c, 404, "FAMILY_NOT_FOUND", "Family not found");
  }

  const family = normalizeFamilyRecord(raw);

  // Both parties must be ACTIVE (#222); parallel pointer reads, verdicts checked in the original order.
  // No owner read when the caller names themselves (refused either way).
  const [callerActive, ownerActive] = await Promise.all([
    isActiveMember(c.env.KV, familyId, userId, family.members),
    ownerId === userId
      ? false
      : isActiveMember(c.env.KV, familyId, ownerId, family.members),
  ]);

  // Verify caller is a family member
  if (!callerActive) {
    return notFamilyMemberResponse(c);
  }

  // DISTINCT codes for the two owner rejections — never re-merge them.
  // Rationale: .claude/rules/backend.md → API Design (`INVALID_OWNER_SELF` bullet).
  if (ownerId === userId) {
    return jsonError(
      c,
      403,
      "INVALID_OWNER_SELF",
      "Cannot borrow your own book",
    );
  }

  if (!ownerActive) {
    return jsonError(
      c,
      403,
      "INVALID_OWNER",
      "Owner is not a member of this family",
    );
  }

  // Check canLend for both parties
  const borrowerMember = findMember(family.members, userId);
  const ownerMember = findMember(family.members, ownerId);
  if (!borrowerMember || !ownerMember) {
    return jsonError(c, 500, "INTERNAL_ERROR", "Member lookup failed");
  }

  if (
    !isMemberLendingEnabled(borrowerMember) ||
    !isMemberLendingEnabled(ownerMember)
  ) {
    return jsonError(
      c,
      403,
      "LENDING_DISABLED",
      "Lending is disabled for one or both members",
    );
  }

  // The index carries full records, so the duplicate check reads ONE key (a legacy string[] index fans
  // out one last time; the write below rewrites it).
  const { requests } = await readBorrowIndex(c.env.KV, familyId);

  // Check for duplicate PENDING request (same borrowerId + bookId)
  const hasDuplicate = requests.some(
    (req) =>
      req.borrowerId === userId &&
      req.bookId === bookId &&
      req.status === BorrowStatus.PENDING,
  );

  if (hasDuplicate) {
    return jsonError(
      c,
      400,
      "DUPLICATE_REQUEST",
      "A pending borrow request already exists for this book",
    );
  }

  // Per-borrower cap on PENDING (exempt from the trim), from the caller's own records (Inv-6), after the
  // more specific checks. Rationale: .claude/rules/backend.md → KV Key Patterns (borrow index).
  const openByCaller = requests.filter(
    (req) => req.status === BorrowStatus.PENDING && req.borrowerId === userId,
  ).length;

  if (openByCaller >= BORROW_MAX_PENDING_PER_BORROWER) {
    return jsonError(
      c,
      409,
      "TOO_MANY_PENDING_REQUESTS",
      "Too many pending borrow requests; resolve or cancel some first",
    );
  }

  // Create the borrow request
  const requestId = crypto.randomUUID();
  const now = new Date().toISOString();

  const borrowRequest: BorrowRequest = {
    requestId,
    familyId,
    borrowerId: userId,
    borrowerName: borrowerMember.displayName,
    ownerId,
    bookId,
    bookTitle,
    bookAuthor,
    bookCoverUrl,
    status: BorrowStatus.PENDING,
    createdAt: now,
    updatedAt: now,
  };

  // No CAS: concurrent index writers lose updates (accepted). POINTER FIRST, so a failure can leave an
  // orphan pointer, never a PENDING ghost. Rationale: .claude/rules/backend.md → KV Key Patterns.
  await writeBorrowPointer(c.env.KV, requestId, familyId);

  const { dropped } = await writeBorrowIndexAsMember(
    c.env.KV,
    familyId,
    [...requests, borrowRequest],
    family.members,
  );

  // What left the index may hold finished loans the lasting list does not have yet.
  runInBackground(c, rememberLoans(c.env.KV, familyId, dropped));

  const departed = await refuseDepartedWriter(c, familyId, userId);
  if (departed) return departed;

  // After the write, outside the response: a push failure never changes it.
  runInBackground(c, notifyBorrowEvent(c.env, ownerId, "borrow-request"));

  return c.json({ data: borrowRequest }, 201);
});

// GET /api/family/:id/borrow — list family borrow requests
borrowRoutes.openapi(listBorrowRoute, async (c) => {
  // Format already enforced by FamilyIdParam (400 INVALID_FAMILY_ID).
  const { id: familyId } = c.req.valid("param");

  const userId = getAuthenticatedUserId(c);
  if (!userId) {
    return jsonError(c, 401, "UNAUTHORIZED", "Authentication required");
  }

  const rateLimitResponse = await enforcePerUserRateLimit(c, {
    userId,
    scope: "borrow-list",
    max: 60,
    windowSec: 60,
  });
  if (rateLimitResponse) return rateLimitResponse;

  // Verify caller is a family member
  const raw = await getFamilyRecord(c.env.KV, familyId);
  if (!raw) {
    return jsonError(c, 404, "FAMILY_NOT_FOUND", "Family not found");
  }

  const family = normalizeFamilyRecord(raw);
  // ACTIVE membership, not the list alone (#222): a kicked member re-listed by
  // a stale full-record write keeps no pointer and must not read the index.
  if (!(await isActiveMember(c.env.KV, familyId, userId, family.members))) {
    return notFamilyMemberResponse(c);
  }

  // READ-ONLY, legacy string[] index included: migration is write-path only (services/borrowIndex.ts).
  const { requests } = await readBorrowIndex(c.env.KV, familyId);

  // Least privilege: only records the caller is a party to (keeps former members' data from others).
  // See docs/architecture.md → 借閱請求的狀態與結算.
  const visibleRequests = requests.filter(
    (r) => r.borrowerId === userId || r.ownerId === userId,
  );

  return c.json({ data: visibleRequests });
});

// PATCH /api/borrow/:requestId — update borrow status. Caller must be an ACTIVE member of the record's
// family (while it exists) AND a party to the record (borrower or owner).
borrowRoutes.openapi(updateBorrowRoute, async (c) => {
  // Format already enforced by RequestIdParam (400 INVALID_REQUEST_ID).
  const { requestId } = c.req.valid("param");

  const userId = getAuthenticatedUserId(c);
  if (!userId) {
    return jsonError(c, 401, "UNAUTHORIZED", "Authentication required");
  }

  let body: { status?: number } | null;
  try {
    body = await c.req.json();
  } catch {
    return jsonError(c, 400, "INVALID_JSON", "Request body must be valid JSON");
  }

  if (body?.status === undefined || body.status === null) {
    return jsonError(c, 400, "MISSING_FIELDS", "status is required");
  }

  if (typeof body.status !== "number" || !Number.isInteger(body.status)) {
    return jsonError(c, 400, "INVALID_FIELDS", "status must be an integer");
  }

  const targetStatus = body.status;

  // Per-user rate limit
  const rateLimitResponse = await enforcePerUserRateLimit(c, {
    userId,
    scope: "borrow-update",
    max: 30,
    windowSec: 60,
  });
  if (rateLimitResponse) return rateLimitResponse;

  // A bare requestId cannot name its family: resolve the pointer first (a legacy full record is read
  // for its `familyId` only, never rewritten).
  const familyId = await readBorrowPointer(c.env.KV, requestId);
  if (!familyId) {
    return jsonError(c, 404, "REQUEST_NOT_FOUND", "Borrow request not found");
  }

  // Family record + index in PARALLEL (the re-check costs a read, not a round trip). `borrowRequest` is a
  // reference into `requests`, so mutating it below updates what gets written back.
  const [rawFamily, { requests }] = await Promise.all([
    getFamilyRecord(c.env.KV, familyId),
    readBorrowIndex(c.env.KV, familyId),
  ]);
  const borrowRequest = requests.find((r) => r.requestId === requestId);
  if (!borrowRequest) {
    // Trimmed, or an orphan pointer: same 404 as an unknown requestId.
    // See docs/architecture.md → 借閱請求的狀態與結算.
    return jsonError(c, 404, "REQUEST_NOT_FOUND", "Borrow request not found");
  }

  // Defence in depth: pointer and record must name the SAME family (else one is corrupt); same 404 as an
  // unknown requestId, nothing written.
  if (borrowRequest.familyId !== familyId) {
    return jsonError(c, 404, "REQUEST_NOT_FOUND", "Borrow request not found");
  }

  // Party identity must not outlive membership (#159): ACTIVE members only while the family exists; a
  // missing family is the orphan path. See docs/architecture.md → 借閱請求的狀態與結算.
  const members =
    rawFamily === null ? null : normalizeFamilyRecord(rawFamily).members;
  if (
    members !== null &&
    !(await isActiveMember(c.env.KV, familyId, userId, members))
  ) {
    return notFamilyMemberResponse(c);
  }

  // Validate caller is either borrower or owner
  const isBorrower = userId === borrowRequest.borrowerId;
  const isOwner = userId === borrowRequest.ownerId;

  if (!isBorrower && !isOwner) {
    return jsonError(
      c,
      403,
      "FORBIDDEN",
      "You are not authorized to update this request",
    );
  }

  // Validate status transition (FSM)
  const transitionError = validateStatusTransition(
    borrowRequest.status,
    targetStatus,
    isBorrower,
    isOwner,
  );
  if (transitionError) {
    return c.json(
      { error: transitionError.error },
      transitionError.status as 403 | 422,
    );
  }

  // Update status and timestamp
  borrowRequest.status = targetStatus as BorrowStatus;
  borrowRequest.updatedAt = new Date().toISOString();

  // ONE index write. The trim keeps this record: only requests this write cancels can be newer, and a
  // borrower's pending cap is under the 50 kept. Finished with an unlisted borrower ⇒ it leaves the index.
  const { dropped } = await writeBorrowIndexAsMember(
    c.env.KV,
    familyId,
    requests,
    members,
  );

  // LENT hands over ALL of this borrower's records, which also backfills loans older than the list or missed earlier.
  const lentRecords =
    borrowRequest.status === BorrowStatus.LENT
      ? requests.filter((r) => r.borrowerId === borrowRequest.borrowerId)
      : [];
  runInBackground(
    c,
    rememberLoans(c.env.KV, familyId, [...lentRecords, ...dropped]),
  );

  // Only while the family exists: the orphan path has no membership to lose.
  if (members !== null) {
    const departed = await refuseDepartedWriter(c, familyId, userId);
    if (departed) return departed;
  }

  // LENT / REJECTED tell the borrower; CANCELLED / RETURNED send nothing.
  const notifyType = borrowNotifyTypeForStatus(borrowRequest.status);
  if (notifyType) {
    runInBackground(
      c,
      notifyBorrowEvent(c.env, borrowRequest.borrowerId, notifyType),
    );
  }

  return c.json({ data: borrowRequest });
});

interface TransitionError {
  error: ErrorBody["error"];
  status: number;
}

/** Validate a borrow status transition. Returns null if valid, error otherwise. */
function validateStatusTransition(
  currentStatus: BorrowStatus,
  targetStatus: number,
  isBorrower: boolean,
  isOwner: boolean,
): TransitionError | null {
  switch (targetStatus) {
    case BorrowStatus.LENT:
      if (currentStatus !== BorrowStatus.PENDING) {
        return {
          error: {
            code: "INVALID_STATUS_TRANSITION",
            message: "Can only lend from PENDING status",
          },
          status: 422,
        };
      }
      if (!isOwner) {
        return {
          error: {
            code: "FORBIDDEN",
            message: "Only the book owner can approve lending",
          },
          status: 403,
        };
      }
      return null;

    case BorrowStatus.REJECTED:
      if (currentStatus !== BorrowStatus.PENDING) {
        return {
          error: {
            code: "INVALID_STATUS_TRANSITION",
            message: "Can only reject from PENDING status",
          },
          status: 422,
        };
      }
      if (!isOwner) {
        return {
          error: {
            code: "FORBIDDEN",
            message: "Only the book owner can reject a request",
          },
          status: 403,
        };
      }
      return null;

    case BorrowStatus.CANCELLED:
      if (currentStatus !== BorrowStatus.PENDING) {
        return {
          error: {
            code: "INVALID_STATUS_TRANSITION",
            message: "Can only cancel from PENDING status",
          },
          status: 422,
        };
      }
      if (!isBorrower) {
        return {
          error: {
            code: "FORBIDDEN",
            message: "Only the borrower can cancel a request",
          },
          status: 403,
        };
      }
      return null;

    case BorrowStatus.RETURNED:
      if (currentStatus !== BorrowStatus.LENT) {
        return {
          error: {
            code: "INVALID_STATUS_TRANSITION",
            message: "Can only return from LENT status",
          },
          status: 422,
        };
      }
      // Either party can mark as returned
      return null;

    default:
      return {
        error: {
          code: "INVALID_STATUS_TRANSITION",
          message: "Invalid target status",
        },
        status: 422,
      };
  }
}
