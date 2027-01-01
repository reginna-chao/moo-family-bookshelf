/** Pure borrow-create rules shared by `POST /api/family/:id/borrow` and its `/batch` twin: one item's format
 *  checks, the lending flag, the per-item batch verdict. No KV, no Hono. See .claude/rules/backend.md → API Design. */
import { isAllowedCoverUrl } from "moo-family-bookshelf-shared/config/readmoo";
import {
  BoolFlag,
  BorrowStatus,
  BORROW_MAX_PENDING_PER_BORROWER,
  findMember,
  type BorrowRequest,
  type FamilyMember,
} from "../kv/schema";
import {
  isJsonObject,
  isValidUserId,
  BORROW_BOOK_ID_MAX_LENGTH,
  BORROW_BOOK_TITLE_MAX_LENGTH,
  BORROW_BOOK_AUTHOR_MAX_LENGTH,
  BORROW_COVER_URL_MAX_LENGTH,
} from "../utils/validation";

/** Check if a member has lending enabled (treat missing/undefined as TRUE for backward compat). */
export function isMemberLendingEnabled(member: FamilyMember): boolean {
  return member.canLend !== BoolFlag.FALSE;
}

/** Classify the optional `bookCoverUrl` like `sanitizeVerifySecret()`: absent / null / "" ⇒ "", other
 *  non-string ⇒ null (400 INVALID_FIELDS), else verbatim. See .claude/rules/backend.md → API Design. */
export function normalizeBookCoverUrl(value: unknown): string | null {
  if (value === undefined || value === null || value === "") return "";
  if (typeof value !== "string") return null;
  return value;
}

/** The validated body fields of one borrow request. */
export interface BorrowItem {
  bookId: string;
  bookTitle: string;
  bookAuthor: string;
  /** `""` when no cover was supplied, never undefined / null. */
  bookCoverUrl: string;
  ownerId: string;
}

export type BorrowItemParse =
  | { ok: true; item: BorrowItem }
  | {
      ok: false;
      code:
        | "MISSING_FIELDS"
        | "INVALID_FIELDS"
        | "INVALID_USER_ID"
        | "INVALID_COVER_URL";
      message: string;
    };

/**
 * Validate one borrow item from a parsed JSON body. Zero I/O, so the handlers
 * run it BEFORE the rate-limit charge. The order of the four checks, their
 * codes and their messages are API contract for the single-book route.
 */
export function parseBorrowItem(raw: unknown): BorrowItemParse {
  // A non-object reads as an object with no fields, i.e. MISSING_FIELDS.
  const body = isJsonObject(raw) ? raw : {};

  // `bookAuthor` must be present but may be "" (no author on Readmoo); a non-string falls to INVALID_FIELDS.
  // Rationale: .claude/rules/backend.md → API Design (`bookAuthor` bullet).
  if (
    !body.bookId ||
    !body.bookTitle ||
    body.bookAuthor === undefined ||
    body.bookAuthor === null ||
    !body.ownerId
  ) {
    return {
      ok: false,
      code: "MISSING_FIELDS",
      message: "bookId, bookTitle, bookAuthor, and ownerId are required",
    };
  }

  const { bookId, bookTitle, bookAuthor, ownerId } = body;
  // A supplied cover of the wrong type is a format error in the same guard slot, so INVALID_FIELDS keeps
  // precedence over INVALID_USER_ID / INVALID_COVER_URL. `null` here = "wrong type", not "no cover".
  const bookCoverUrl = normalizeBookCoverUrl(body.bookCoverUrl);

  // Type AND length in one guard slot: every record sits in ONE index value the whole family reads.
  // Rationale: .claude/rules/backend.md → KV Key Patterns (borrow index).
  if (
    typeof bookId !== "string" ||
    typeof bookTitle !== "string" ||
    typeof bookAuthor !== "string" ||
    typeof ownerId !== "string" ||
    bookCoverUrl === null ||
    bookId.length > BORROW_BOOK_ID_MAX_LENGTH ||
    bookTitle.length > BORROW_BOOK_TITLE_MAX_LENGTH ||
    bookAuthor.length > BORROW_BOOK_AUTHOR_MAX_LENGTH ||
    bookCoverUrl.length > BORROW_COVER_URL_MAX_LENGTH
  ) {
    return {
      ok: false,
      code: "INVALID_FIELDS",
      message: "All fields must be strings within length limits",
    };
  }

  if (!isValidUserId(ownerId)) {
    return {
      ok: false,
      code: "INVALID_USER_ID",
      message: "ownerId format is invalid",
    };
  }

  // Anti-tracking-beacon whitelist for every NON-EMPTY cover ("" = no renderable cover).
  // Rationale: .claude/rules/backend.md → API Design (`bookCoverUrl` bullet).
  if (bookCoverUrl !== "" && !isAllowedCoverUrl(bookCoverUrl)) {
    return {
      ok: false,
      code: "INVALID_COVER_URL",
      message: "bookCoverUrl must be an https URL on a Readmoo host",
    };
  }

  return {
    ok: true,
    item: { bookId, bookTitle, bookAuthor, bookCoverUrl, ownerId },
  };
}

/** One item of a batch that was not accepted; `code` is the single-book route's code for the same reason. */
export interface BorrowBatchRejection {
  bookId: string;
  ownerId: string;
  code: string;
}

/** What {@link planBorrowBatch} decides from; everything is already read and validated. */
export interface BorrowBatchPlanInput {
  items: readonly BorrowItem[];
  familyId: string;
  /** The borrower: an active member with lending enabled (the handler checked both). */
  callerId: string;
  callerName: string;
  /** Every owner named by `items` that passed `isActiveMember`; the caller's own id in it changes nothing. */
  activeOwnerIds: ReadonlySet<string>;
  members: readonly FamilyMember[];
  /** The family's current borrow index. */
  requests: readonly BorrowRequest[];
  /** One timestamp for the whole batch. */
  now: string;
  /** Called once per accepted item. */
  newId: () => string;
}

/** Why the item's owner cannot lend it to the caller, or `null`. */
function ownerRejectionCode(
  ownerId: string,
  { callerId, activeOwnerIds, members }: BorrowBatchPlanInput,
): string | null {
  if (ownerId === callerId) return "INVALID_OWNER_SELF";
  const owner = activeOwnerIds.has(ownerId)
    ? findMember(members, ownerId)
    : undefined;
  if (!owner) return "INVALID_OWNER";
  return isMemberLendingEnabled(owner) ? null : "LENDING_DISABLED";
}

/**
 * Decide each item of a batch in array order; the first reason that applies is
 * its code. An accepted item counts for the ones after it: the same book again
 * is a duplicate, and it uses up one of the caller's
 * `BORROW_MAX_PENDING_PER_BORROWER` places.
 */
export function planBorrowBatch(input: BorrowBatchPlanInput): {
  accepted: BorrowRequest[];
  rejected: BorrowBatchRejection[];
} {
  const { items, familyId, callerId, callerName, requests, now, newId } = input;
  const ownPending = requests.filter(
    (r) => r.borrowerId === callerId && r.status === BorrowStatus.PENDING,
  );
  const pendingBookIds = new Set(ownPending.map((r) => r.bookId));

  const accepted: BorrowRequest[] = [];
  const rejected: BorrowBatchRejection[] = [];

  const rejectionCode = (item: BorrowItem): string | null => {
    const ownerCode = ownerRejectionCode(item.ownerId, input);
    if (ownerCode) return ownerCode;
    if (pendingBookIds.has(item.bookId)) return "DUPLICATE_REQUEST";
    const open = ownPending.length + accepted.length;
    return open >= BORROW_MAX_PENDING_PER_BORROWER
      ? "TOO_MANY_PENDING_REQUESTS"
      : null;
  };

  for (const item of items) {
    const code = rejectionCode(item);
    if (code) {
      rejected.push({ bookId: item.bookId, ownerId: item.ownerId, code });
      continue;
    }
    pendingBookIds.add(item.bookId);
    accepted.push({
      requestId: newId(),
      familyId,
      borrowerId: callerId,
      borrowerName: callerName,
      ownerId: item.ownerId,
      bookId: item.bookId,
      bookTitle: item.bookTitle,
      bookAuthor: item.bookAuthor,
      bookCoverUrl: item.bookCoverUrl,
      status: BorrowStatus.PENDING,
      createdAt: now,
      updatedAt: now,
    });
  }

  return { accepted, rejected };
}
