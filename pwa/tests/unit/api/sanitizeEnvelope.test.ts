import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { ApiClient, BoolFlag, BorrowStatus } from "@/api/client";

/**
 * The WIRING half of the backend-text hardening. `pwa/tests/unit/entityText.test.ts`
 * proves the sanitizers are correct in isolation; this file proves they are
 * actually CALLED — a method that silently loses its `sanitizeEnvelope(...)` /
 * `sanitizeRecord(...)` / `sanitizeBorrowRequests(...)` wrapper would keep every
 * unit test green while shipping the white screen back.
 *
 * Threat model (full version at `shared/src/api/safeText.ts`): the client reads
 * its envelope through a bare cast and the endpoint is user-configurable — a
 * sync code's `@host` segment repoints the whole PWA at a self-hosted (BYO)
 * backend. An object reaching a JSX child throws React 19's "Objects are not
 * valid as a React child"; a non-string reaching `.toLowerCase()` / `.trim()` /
 * `.localeCompare()` throws a TypeError. The PWA has no ErrorBoundary, so
 * either one is a permanent white screen until the user reloads.
 *
 * getPublicShelf (readEnvelope bypass) — the highest-stakes case in this file:
 * it bypasses `readEnvelope` with its OWN `fetch` + bare cast
 * (`pwa/src/api/publicShelfFetch.ts`), and its consumer (`PublicShelfPage`) is reachable
 * by anyone holding a share link — including a visitor who never configured the
 * endpoint and cannot diagnose a blank page. The sanitizer applied to its return
 * value is the SOLE guard between a hostile public snapshot and
 * `PublicShelfPage`, which renders `title` / `book.title` / `book.author`
 * straight into JSX and calls `.toLowerCase()` on them while searching. For the
 * same visitor, a `books` value that is not an array degrades to "an empty
 * shelf" rather than letting `books.map` throw out of `PublicShelfPage`.
 *
 * Every hostile fixture below is a value `JSON.parse` can actually produce.
 *
 * Fixture shapes (deliberate differences from the plain hostile fixtures):
 *  - `HOSTILE_MEMBER_WITH_ID` is the member as BOTH composed call sites see it —
 *    `getFamilyMembers` reads it as a list element, `updateMemberSettings` as the
 *    whole PATCH response — where "composed" means a structural rebuild FIRST
 *    and the text layer second. Versus `HOSTILE_MEMBER`: a usable `userId`,
 *    because `sanitizeFamilyMember` (`shared/src/api/memberValidation.ts`) DROPS
 *    a member without one instead of degrading it to `""`; it keeps the non-string `readmooName`, which the
 *    rebuild OMITS rather than degrades — the exact divergence the wiring rows
 *    have to make visible; and two extra properties, which the 4-field rebuild
 *    must strip.
 *  - `HOSTILE_BOOK_WITH_ID`: versus `HOSTILE_BOOK`, a usable `bookId`, because
 *    `sanitizeFamilyBookshelfResponse` (`shared/src/api/bookshelfValidation.ts`)
 *    DROPS a book without one instead of degrading it to `""`. Every other field
 *    stays hostile on purpose — the structural layer passes a surviving book
 *    through UNCHANGED, so the text layer is still what blanks them.
 *  - `HOSTILE_BOOKSHELF`: shaped like `HOSTILE_MEMBERS_GROUP` — the first
 *    member's `userId` is an object, so it is unaddressable and gets DROPPED;
 *    `HOSTILE_BOOKSHELF_MEMBER_WITH_ID` survives and carries the text-layer
 *    expectations, `familyId` included.
 *  - `HOSTILE_LIST_REQUEST` (the borrow LIST element) answers to a different,
 *    stricter sanitizer than `HOSTILE_REQUEST`: a usable `requestId`, because
 *    `sanitizeBorrowRequests` DROPS an element without one instead of degrading
 *    it to `""`; a NON-string `bookCoverUrl`, because the list path normalizes
 *    that field too (the single-object path leaves it alone); and two extra
 *    properties, which the 12-field rebuild must strip.
 *  - `HOSTILE_SHELF_WITH_EXPIRY`: versus `HOSTILE_SHELF`, a matching
 *    `expiresAt` / `expiresDays` pair, because `checkPublicShelfList` /
 *    `checkPublicShelfResult` (`shared/src/api/publicShelfValidation.ts`) REJECT
 *    a reply without one instead of degrading it; that reject path is pinned in
 *    `publicShelfClient.test.ts`. `shelfId` / `shareToken` / `title` stay hostile
 *    on purpose — the structural layer passes them through UNCHANGED, so the text
 *    layer is still what blanks them.
 *  - `ISSUED_TOKEN` (the group fixtures' `authToken`) is a valid 64-char
 *    lowercase hex string, because the issued-credential layer
 *    (`shared/src/api/issuedCredentials.ts`) drops any other shape on
 *    `createFamily` / `joinFamily`; its own cases live in `issuedCredentials.test.ts`.
 *
 * Expectation tables:
 *  - `GROUP_EXPECTATIONS` covers the group methods governed by the shared text
 *    layer ALONE (`createFamily`): every declared-`string` field degrades to `""`
 *    in place — including a member's, since nothing there drops or rebuilds an
 *    element. `getFamilyMembers` is the exception and has its own table.
 *  - `MEMBERS_GROUP_EXPECTATIONS`: `getFamilyMembers` is the one group method
 *    behind TWO layers — the structural rebuild in
 *    `shared/src/api/memberValidation.ts` runs FIRST, the shared text layer
 *    second. Its member-level contract is strictly stronger than
 *    `GROUP_EXPECTATIONS`, and these rows tell the two apart: an unaddressable
 *    element is DROPPED rather than blanked, `userId` survives verbatim (an
 *    unusable one costs the whole element), a non-string `readmooName` loses its
 *    KEY instead of becoming `""`, and hostile extras cannot reach React state at
 *    all. The three GROUP-level text fields still come from the shared layer,
 *    which is why they read exactly as they do in `GROUP_EXPECTATIONS`.
 *  - `BORROW_EXPECTATIONS`: the two SINGLE-OBJECT borrow paths
 *    (`createBorrowRequest` / `updateBorrowStatus`), which run `sanitizeRecord` +
 *    `sanitizeBorrowRequestText`.
 *  - `LIST_BORROW_EXPECTATIONS`: `listBorrowRequests` is owned by
 *    `sanitizeBorrowRequests` (`shared/src/borrow/validation.ts`, PR #144), NOT by
 *    `sanitizeBorrowRequestText`. Its contract is strictly stronger: `requestId`
 *    survives verbatim (an unusable one drops the whole element rather than
 *    degrading to `""`), `bookCoverUrl` IS normalized, and every surviving
 *    element is rebuilt from exactly the 12 interface fields, so hostile extras
 *    cannot reach React state.
 *  - `WIRING_CASES`: one row per production call site that applies a sanitizer.
 *    `checkVersion` and `getPublicShelf` both bypass `request()` with their own
 *    `fetch`, so they get dedicated cases. A new wired method needs a row here,
 *    or its boundary ships unpinned.
 *  - `getFamilyBookshelf` is composed exactly like `getFamilyMembers`: the
 *    structural layer (`shared/src/api/bookshelfValidation.ts`) runs FIRST and
 *    DROPS what cannot be addressed, then the text layer coerces the survivors'
 *    declared strings. Both halves have to stay visible — an unusable `userId` /
 *    `bookId` costs the whole element instead of blanking to `""`, which is the
 *    only way two degraded elements stop colliding on the empty string. Its
 *    tri-state `lastUpdated`: `null` means "never synced", so a hostile value
 *    degrades to null rather than to `""`; layer 1 keeps the survivor by SPREAD,
 *    which is what leaves this key for layer 2 to find.
 *  - `updateMemberSettings` is composed the same way, so its fixture has to be
 *    ADDRESSABLE: an unusable payload no longer degrades in place, it rejects
 *    with `INVALID_RESPONSE`. That reject path is pinned in
 *    `pwa/tests/unit/api/member-client.test.ts` and deliberately NOT
 *    duplicated here, so the blanket "resolves instead of throwing" row keeps
 *    holding for every entry in the table. Its rows are
 *    `MEMBERS_GROUP_EXPECTATIONS`' member rows, unwrapped (the method resolves
 *    with the member itself); `userId` reads back as the PAYLOAD's id, not the
 *    `:uid` argument — the rebuild copies it verbatim and never echoes the request.
 *
 * Valid payloads must survive the boundary byte-identical. If this drifts, the
 * layer has stopped coercing types and started rewriting content — which would
 * silently corrupt what the user sees and what the next save uploads. Absent
 * `apiEndpoint` is the one field where the two layers disagree about absence:
 *  - `getFamilyMembers`: layer 1 wins because it runs first — `memberValidation`
 *    ALWAYS emits the key, so a caller never has to tell "absent" from "not a
 *    string"; the shared layer then sees a PRESENT `null` and keeps it as null.
 *  - `createFamily` has no structural layer, so the conditional spread in
 *    `sanitizeFamilyGroupText` decides alone: an omitted optional stays OMITTED
 *    rather than becoming an explicit `undefined` own property. `JSON.stringify`
 *    cannot tell those two apart — it drops an `undefined` value either way — so
 *    the key check is the load-bearing assertion.
 *
 * Error envelopes: `sanitizeEnvelope` short-circuits on `data === undefined`, so
 * an error envelope keeps its exact shape; anything else would break the callers
 * that branch on `res.error.code`.
 *
 * Structurally broken payloads — the FAIL-CLOSED container contract, and the
 * three reproductions PR #149's review filed as the container-tier white-screen
 * gap. Before that fix each of these reached React state intact and detonated
 * one render later — where no caller `try/catch` can reach, and with no
 * ErrorBoundary in the PWA the page stays blank until the user reloads:
 *   - `members: [null]` → stored by `setMembers`
 *     (`pwa/src/hooks/useFamilyData.tsx:205`), then `members.map` +
 *     `member.displayName` (`pwa/src/components/MemberList.tsx:153` / `:9`)
 *     throws a TypeError.
 *   - `members: "not-an-array"` → same store; a string has `.length`, so it
 *     reaches `members.map` (`pwa/src/components/MemberList.tsx:153`), which
 *     throws a TypeError.
 *   - `data: []` / `data: "x"` → both TRUTHY, so they walk past
 *     `if (response.data)` and `setMembers(response.data.members)` stores
 *     `undefined`, which already throws at `members.length`
 *     (`pwa/src/components/MemberList.tsx:70`).
 * All three now degrade to a renderable EMPTY state: `memberValidation` degrades
 * a non-record `data` to a members-only group plus its always-emitted
 * `apiEndpoint`, then the shared text layer materializes the three
 * declared-string fields. `null` / `undefined` data is the deliberate exception
 * and still passes through, because absence must stay absence for that very
 * `if (response.data)` guard: `sanitizeEnvelope` short-circuits on `undefined`
 * and `sanitizeRecord` returns `null` untouched, so `useFamilyData` keeps its
 * "the backend sent nothing" branch instead of rendering an invented family.
 * The borrow LIST already failed closed before this (PR #144,
 * `shared/src/borrow/validation.ts`): a non-array container degrades to `[]` and
 * an unaddressable element is dropped, because an element with no usable
 * `requestId` can serve neither as a React key nor as the target of
 * `PATCH /api/borrow/:id`. Its rows are unchanged — it is the precedent this
 * layer was aligned to. `getFamilyMembers` now meets that same element-dropping
 * strictness ONE LAYER EARLIER (`shared/src/api/memberValidation.ts`, PR #150),
 * so its cases assert drops rather than blanked fields: a member with no usable
 * `userId` is exactly as unaddressable as a borrow request with no `requestId`
 * (`null` cannot carry fields at all; `HOSTILE_MEMBER`'s `userId` is an ARRAY —
 * unusable as a React key, as either name-lookup key, or as the `:uid` of
 * `updateMemberSettings` / `removeMember`). `updateMemberSettings` meets the same
 * strictness on its single PATCH member (an unaddressable one rejects with
 * `INVALID_RESPONSE`, see "Expectation tables"); every other group method still
 * answers to the text layer alone, where a hostile member is degraded in place.
 */

const ENDPOINT = "https://api.example.com";
const FAMILY_ID = "fam-abc123";
const USER_ID = "a".repeat(64);
const OTHER_USER_ID = "b".repeat(64);
/** A token the issued-credential layer keeps. See the header → "Fixture shapes". */
const ISSUED_TOKEN = "c".repeat(64);
const SHELF_ID = "shelf-1";
const REQUEST_ID = "req-123";
const LIST_REQUEST_ID = "req-hostile-1";
const SHARE_TOKEN = "tok-public-abc";
const BOOKSHELF_BOOK_ID = "210012345000";

const mockFetch = vi.fn();

function jsonResponse(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
  };
}

/** The same record minus one key, with the remaining key order preserved. */
function omit<T extends object>(
  record: T,
  key: string,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(record).filter(([entryKey]) => entryKey !== key),
  );
}

/** Read `a.b.0.c` out of a resolved payload. */
function pick(value: unknown, path: string): unknown {
  return path.split(".").reduce<unknown>((acc, key) => {
    if (acc === null || acc === undefined) return acc;
    return (acc as Record<string, unknown>)[key];
  }, value);
}

// --- Hostile fixtures ---

const HOSTILE_MEMBER = {
  userId: ["a", "b"],
  displayName: { "zh-TW": "小明" },
  canLend: BoolFlag.FALSE,
  readmooName: 7,
};

const HOSTILE_BOOK = {
  bookId: { id: 1 },
  title: { "zh-TW": "小王子" },
  author: 42,
  isbn: [],
  coverUrl: "https://cdn.readmoo.com/cover/1.jpg",
  readmooUrl: { href: "https://readmoo.com" },
  category: null,
  isShared: BoolFlag.TRUE,
};

const HOSTILE_GROUP = {
  familyId: { id: "fam" },
  ownerId: 42,
  members: [HOSTILE_MEMBER],
  maxMembers: 6,
  createdAt: { seconds: 1_700_000_000 },
  apiEndpoint: { host: "evil.example.com" },
  authToken: ISSUED_TOKEN,
  expiresAt: 1_700_000_000_000,
};

/** The member-list element as `getFamilyMembers` sees it: usable `userId`, hostile
 *  `readmooName`, two extras. See the header → "Fixture shapes". */
const HOSTILE_MEMBER_WITH_ID = {
  ...HOSTILE_MEMBER,
  userId: OTHER_USER_ID,
  evil: "x",
  nested: { deep: true },
};

/** `getFamilyMembers` payload: `HOSTILE_MEMBER` is unaddressable and dropped,
 *  `HOSTILE_MEMBER_WITH_ID` survives and gets rebuilt. */
const HOSTILE_MEMBERS_GROUP = {
  ...HOSTILE_GROUP,
  members: [HOSTILE_MEMBER, HOSTILE_MEMBER_WITH_ID],
};

/** `HOSTILE_BOOK` plus a usable `bookId`; every other field stays hostile.
 *  See the header → "Fixture shapes". */
const HOSTILE_BOOK_WITH_ID = {
  ...HOSTILE_BOOK,
  bookId: BOOKSHELF_BOOK_ID,
};

/** The surviving bookshelf member: usable `userId`, hostile `displayName` and
 *  tri-state `lastUpdated`, one unaddressable and one addressable book. */
const HOSTILE_BOOKSHELF_MEMBER_WITH_ID = {
  userId: OTHER_USER_ID,
  displayName: ["小明"],
  books: [HOSTILE_BOOK, HOSTILE_BOOK_WITH_ID],
  lastUpdated: { seconds: 1 },
};

/** `getFamilyBookshelf` payload: the first member (object `userId`) is DROPPED,
 *  `HOSTILE_BOOKSHELF_MEMBER_WITH_ID` survives. See the header → "Fixture shapes". */
const HOSTILE_BOOKSHELF = {
  familyId: { id: "fam" },
  members: [
    {
      userId: { id: 1 },
      displayName: ["小明"],
      books: [HOSTILE_BOOK],
      lastUpdated: { seconds: 1 },
    },
    HOSTILE_BOOKSHELF_MEMBER_WITH_ID,
  ],
};

const HOSTILE_PERSONAL = {
  schemaVersion: 1,
  userId: { id: 1 },
  displayName: { "zh-TW": "小明" },
  books: [HOSTILE_BOOK],
  lastUpdated: 1_700_000_000_000,
};

const HOSTILE_REQUEST = {
  requestId: { id: "req" },
  familyId: ["fam"],
  borrowerId: 1,
  borrowerName: { "zh-TW": "小華" },
  ownerId: {},
  bookId: [],
  bookTitle: { "zh-TW": "小王子" },
  bookAuthor: 42,
  bookCoverUrl: "https://cdn.readmoo.com/cover/1.jpg",
  status: BorrowStatus.PENDING,
  createdAt: { seconds: 1 },
  updatedAt: [2026],
};

/** The borrow LIST element (stricter sanitizer): usable `requestId`, non-string
 *  `bookCoverUrl`, two extras. See the header → "Fixture shapes". */
const HOSTILE_LIST_REQUEST = {
  ...HOSTILE_REQUEST,
  requestId: LIST_REQUEST_ID,
  bookCoverUrl: { href: "https://cdn.readmoo.com/cover/1.jpg" },
  evil: "x",
  nested: { deep: true },
};

const HOSTILE_SHELF = {
  shelfId: { id: "shelf" },
  shareToken: 42,
  title: { "zh-TW": "小明 的公開書櫃" },
  expiresDays: 30,
  createdAt: 1_700_000_000_000,
  expiresAt: null,
  selectionMode: "all-shared",
};

/** `HOSTILE_SHELF` plus a matching expiry pair; every text field stays hostile.
 *  See the header → "Fixture shapes". */
const HOSTILE_SHELF_WITH_EXPIRY = {
  ...HOSTILE_SHELF,
  expiresAt: 1_702_592_000_000,
};

const HOSTILE_SHELF_DATA = {
  title: { "zh-TW": "小明 的公開書櫃" },
  books: [HOSTILE_BOOK],
  createdAt: 1_700_000_000_000,
  expiresAt: null,
};

/** A path in the RESOLVED value and the value it must carry after sanitizing. */
interface Expectation {
  path: string;
  value: unknown;
}

interface WiringCase {
  name: string;
  data: unknown;
  invoke: (client: ApiClient) => Promise<unknown>;
  expected: Expectation[];
}

/** Group methods on the text layer ALONE (`createFamily`): every declared string
 *  degrades to `""` in place. `getFamilyMembers` has its own table below. */
const GROUP_EXPECTATIONS: Expectation[] = [
  { path: "data.familyId", value: "" },
  { path: "data.ownerId", value: "" },
  { path: "data.createdAt", value: "" },
  { path: "data.members.0.userId", value: "" },
  { path: "data.members.0.displayName", value: "" },
  { path: "data.members.0.readmooName", value: "" },
  // Tri-state: a non-string endpoint degrades to null, never to "".
  { path: "data.apiEndpoint", value: null },
  // Deliberate exclusions — a credential, a flag and a number.
  { path: "data.authToken", value: ISSUED_TOKEN },
  { path: "data.members.0.canLend", value: BoolFlag.FALSE },
  { path: "data.maxMembers", value: 6 },
];

/** `getFamilyMembers`: structural rebuild FIRST, text layer second — a strictly
 *  stronger contract. See the header → "Expectation tables". */
const MEMBERS_GROUP_EXPECTATIONS: Expectation[] = [
  // Layer 2 — the same declared-string coercion every group method gets.
  { path: "data.familyId", value: "" },
  { path: "data.ownerId", value: "" },
  { path: "data.createdAt", value: "" },
  // Layer 1 — the element whose `userId` is an array is gone, not blanked.
  { path: "data.members.length", value: 1 },
  { path: "data.members.0.userId", value: OTHER_USER_ID },
  { path: "data.members.0.displayName", value: "" },
  // Omitted by the rebuild, NOT degraded to "": absence is what the "尚未記錄"
  // hint and the "missing canLend means TRUE" fallback are written against.
  { path: "data.members.0.readmooName", value: undefined },
  // Stripped by the 4-field rebuild, never spread through.
  { path: "data.members.0.evil", value: undefined },
  { path: "data.members.0.nested", value: undefined },
  // Tri-state: a non-string endpoint degrades to null, never to "".
  { path: "data.apiEndpoint", value: null },
  // Deliberate exclusions — a credential, a flag and a number.
  { path: "data.authToken", value: ISSUED_TOKEN },
  { path: "data.members.0.canLend", value: BoolFlag.FALSE },
  { path: "data.maxMembers", value: 6 },
];

/** The SINGLE-OBJECT borrow paths (`sanitizeRecord` + `sanitizeBorrowRequestText`);
 *  the list path is `LIST_BORROW_EXPECTATIONS`. */
const BORROW_EXPECTATIONS: Expectation[] = [
  { path: "requestId", value: "" },
  { path: "familyId", value: "" },
  { path: "borrowerId", value: "" },
  { path: "borrowerName", value: "" },
  { path: "ownerId", value: "" },
  { path: "bookId", value: "" },
  { path: "bookTitle", value: "" },
  { path: "bookAuthor", value: "" },
  { path: "createdAt", value: "" },
  { path: "updatedAt", value: "" },
  // Excluded on purpose: the badge lookup hardens `status` itself, and the
  // cover URL only ever reaches an attribute.
  { path: "status", value: BorrowStatus.PENDING },
  { path: "bookCoverUrl", value: "https://cdn.readmoo.com/cover/1.jpg" },
];

/** `listBorrowRequests` answers to `sanitizeBorrowRequests` (PR #144), a stricter
 *  contract. See the header → "Expectation tables". */
const LIST_BORROW_EXPECTATIONS: Expectation[] = [
  { path: "0.requestId", value: LIST_REQUEST_ID },
  { path: "0.familyId", value: "" },
  { path: "0.borrowerId", value: "" },
  { path: "0.borrowerName", value: "" },
  { path: "0.ownerId", value: "" },
  { path: "0.bookId", value: "" },
  { path: "0.bookTitle", value: "" },
  { path: "0.bookAuthor", value: "" },
  { path: "0.bookCoverUrl", value: "" },
  { path: "0.createdAt", value: "" },
  { path: "0.updatedAt", value: "" },
  // Still excluded on purpose — the badge lookup hardens `status` itself.
  { path: "0.status", value: BorrowStatus.PENDING },
  // Stripped by the 12-field rebuild, never spread through.
  { path: "0.evil", value: undefined },
  { path: "0.nested", value: undefined },
];

const SHELF_RESULT_EXPECTATIONS: Expectation[] = [
  { path: "shelf.shelfId", value: "" },
  { path: "shelf.shareToken", value: "" },
  { path: "shelf.title", value: "" },
  { path: "shelf.selectionMode", value: "all-shared" },
  { path: "shelf.expiresDays", value: 30 },
];

/** One row per sanitizing call site; `checkVersion` / `getPublicShelf` bypass `request()`
 *  and get their own cases. A new wired method needs a row here. */
const WIRING_CASES: WiringCase[] = [
  {
    name: "getFamilyMembers",
    data: HOSTILE_MEMBERS_GROUP,
    invoke: (client) => client.getFamilyMembers(FAMILY_ID),
    expected: MEMBERS_GROUP_EXPECTATIONS,
  },
  {
    name: "createFamily",
    data: HOSTILE_GROUP,
    invoke: (client) => client.createFamily(USER_ID, "小明"),
    expected: GROUP_EXPECTATIONS,
  },
  // Composed like `getFamilyMembers`: structural drop FIRST, then text coercion.
  // See the header → "Expectation tables".
  {
    name: "getFamilyBookshelf",
    data: HOSTILE_BOOKSHELF,
    invoke: (client) => client.getFamilyBookshelf(FAMILY_ID),
    expected: [
      // Layer 2 — the top-level field, which layer 1 only spreads.
      { path: "data.familyId", value: "" },
      // Layer 1 — the member whose `userId` is an object is gone, not blanked.
      { path: "data.members.length", value: 1 },
      { path: "data.members.0.userId", value: OTHER_USER_ID },
      // Layer 1 again — so is the book whose `bookId` is an object.
      { path: "data.members.0.books.length", value: 1 },
      { path: "data.members.0.books.0.bookId", value: BOOKSHELF_BOOK_ID },
      // Layer 2 — the declared-string coercion, on what survived layer 1.
      { path: "data.members.0.displayName", value: "" },
      // Tri-state: a hostile value degrades to null, not "" (layer 1 spreads the
      // survivor, leaving the key for layer 2). See the header → "Expectation tables".
      { path: "data.members.0.lastUpdated", value: null },
      { path: "data.members.0.books.0.title", value: "" },
      { path: "data.members.0.books.0.author", value: "" },
      { path: "data.members.0.books.0.isbn", value: "" },
      { path: "data.members.0.books.0.readmooUrl", value: "" },
      { path: "data.members.0.books.0.category", value: "" },
      // Deliberate exclusions — a URL that only ever reaches an attribute, and
      // the flag the family-shelf filter itself reads.
      {
        path: "data.members.0.books.0.coverUrl",
        value: "https://cdn.readmoo.com/cover/1.jpg",
      },
      { path: "data.members.0.books.0.isShared", value: BoolFlag.TRUE },
    ],
  },
  {
    name: "getPersonalBooks",
    data: HOSTILE_PERSONAL,
    invoke: (client) => client.getPersonalBooks(USER_ID),
    expected: [
      { path: "data.userId", value: "" },
      { path: "data.displayName", value: "" },
      { path: "data.lastUpdated", value: "" },
      { path: "data.books.0.title", value: "" },
      { path: "data.books.0.author", value: "" },
      { path: "data.schemaVersion", value: 1 },
    ],
  },
  {
    name: "listBorrowRequests",
    data: [HOSTILE_LIST_REQUEST],
    invoke: (client) => client.listBorrowRequests(FAMILY_ID),
    expected: LIST_BORROW_EXPECTATIONS,
  },
  {
    name: "createBorrowRequest",
    data: HOSTILE_REQUEST,
    invoke: (client) =>
      client.createBorrowRequest(FAMILY_ID, {
        bookId: "210012345000",
        bookTitle: "小王子",
        bookAuthor: "Saint-Exupéry",
        bookCoverUrl: "https://cdn.readmoo.com/cover/1.jpg",
        ownerId: OTHER_USER_ID,
      }),
    expected: BORROW_EXPECTATIONS,
  },
  {
    name: "updateBorrowStatus",
    data: HOSTILE_REQUEST,
    invoke: (client) =>
      client.updateBorrowStatus(REQUEST_ID, BorrowStatus.LENT),
    expected: BORROW_EXPECTATIONS,
  },
  // Composed like `getFamilyMembers`, so the fixture must be ADDRESSABLE (the
  // `INVALID_RESPONSE` reject lives elsewhere). See the header → "Expectation tables".
  {
    name: "updateMemberSettings",
    data: HOSTILE_MEMBER_WITH_ID,
    invoke: (client) =>
      client.updateMemberSettings(FAMILY_ID, USER_ID, {
        canLend: BoolFlag.FALSE,
      }),
    // `MEMBERS_GROUP_EXPECTATIONS`' member rows, unwrapped; `userId` is the
    // PAYLOAD's id, never the echoed `:uid` argument.
    expected: [
      { path: "userId", value: OTHER_USER_ID },
      { path: "displayName", value: "" },
      // Omitted by the rebuild, NOT degraded to "".
      { path: "readmooName", value: undefined },
      // Stripped by the 4-field rebuild, never spread through.
      { path: "evil", value: undefined },
      { path: "nested", value: undefined },
      { path: "canLend", value: BoolFlag.FALSE },
    ],
  },
  {
    name: "listPublicShelves",
    data: { shelves: [HOSTILE_SHELF_WITH_EXPIRY] },
    invoke: (client) => client.listPublicShelves(USER_ID),
    expected: [
      { path: "shelves.0.shelfId", value: "" },
      { path: "shelves.0.shareToken", value: "" },
      { path: "shelves.0.title", value: "" },
      { path: "shelves.0.selectionMode", value: "all-shared" },
    ],
  },
  {
    name: "createPublicShelf",
    data: { shelf: HOSTILE_SHELF_WITH_EXPIRY },
    invoke: (client) =>
      client.createPublicShelf(USER_ID, { title: "書櫃", expiresDays: 30 }),
    expected: SHELF_RESULT_EXPECTATIONS,
  },
  {
    name: "updatePublicShelf",
    data: { shelf: HOSTILE_SHELF_WITH_EXPIRY },
    invoke: (client) =>
      client.updatePublicShelf(USER_ID, SHELF_ID, { title: "書櫃" }),
    expected: SHELF_RESULT_EXPECTATIONS,
  },
  {
    name: "resetPublicShelfToken",
    data: { shelf: HOSTILE_SHELF_WITH_EXPIRY },
    invoke: (client) => client.resetPublicShelfToken(USER_ID, SHELF_ID),
    expected: SHELF_RESULT_EXPECTATIONS,
  },
];

describe("ApiClient backend-text sanitization", () => {
  let client: ApiClient;

  beforeEach(() => {
    mockFetch.mockReset();
    vi.stubGlobal("fetch", mockFetch);
    client = new ApiClient(ENDPOINT);
    client.setAuthToken("test-token");
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe("wired call sites", () => {
    it.each(WIRING_CASES)(
      "$name coerces the backend text fields before they leave the client",
      async ({ data, invoke, expected }) => {
        mockFetch.mockResolvedValue(jsonResponse({ data }));

        const result = await invoke(client);

        for (const { path, value } of expected) {
          expect(pick(result, path)).toStrictEqual(value);
        }
      },
    );

    it.each(WIRING_CASES)(
      "$name resolves instead of throwing on a hostile payload",
      async ({ data, invoke }) => {
        mockFetch.mockResolvedValue(jsonResponse({ data }));

        await expect(invoke(client)).resolves.toBeDefined();
      },
    );

    it("checkVersion degrades a hostile serverVersion", async () => {
      mockFetch.mockResolvedValue(
        jsonResponse({ data: { apiVersion: 3, serverVersion: { major: 1 } } }),
      );

      const result = await client.checkVersion();

      expect(result?.serverVersion).toBe("");
      expect(result?.apiVersion).toBe(3);
    });

    it("checkVersion still returns null when the envelope carries no data", async () => {
      mockFetch.mockResolvedValue(jsonResponse({}));

      await expect(client.checkVersion()).resolves.toBeNull();
    });
  });

  // The SOLE guard between a hostile public snapshot and `PublicShelfPage`.
  // See the header → "getPublicShelf (readEnvelope bypass)".
  describe("getPublicShelf (readEnvelope bypass)", () => {
    it("degrades the snapshot title and every book text field", async () => {
      mockFetch.mockResolvedValue(jsonResponse({ data: HOSTILE_SHELF_DATA }));

      const result = await client.getPublicShelf(SHARE_TOKEN);

      expect(result.title).toBe("");
      expect(result.books[0].bookId).toBe("");
      expect(result.books[0].title).toBe("");
      expect(result.books[0].author).toBe("");
      expect(result.books[0].isbn).toBe("");
      expect(result.books[0].readmooUrl).toBe("");
      expect(result.books[0].category).toBe("");
    });

    it("leaves the cover URL and the flags of a snapshot book untouched", async () => {
      mockFetch.mockResolvedValue(jsonResponse({ data: HOSTILE_SHELF_DATA }));

      const result = await client.getPublicShelf(SHARE_TOKEN);

      expect(result.books[0].coverUrl).toBe(
        "https://cdn.readmoo.com/cover/1.jpg",
      );
      expect(result.books[0].isShared).toBe(BoolFlag.TRUE);
      expect(result.createdAt).toBe(1_700_000_000_000);
      expect(result.expiresAt).toBeNull();
    });

    it("returns a valid snapshot JSON.stringify-identical", async () => {
      const valid = {
        title: "小明 的公開書櫃",
        books: [
          {
            bookId: "210012345000",
            title: "小王子",
            author: "Saint-Exupéry",
            isbn: "9789573317249",
            coverUrl: "https://cdn.readmoo.com/cover/1.jpg",
            readmooUrl: "https://readmoo.com/book/210012345000",
            category: "文學小說",
            isShared: BoolFlag.TRUE,
          },
        ],
        createdAt: 1_700_000_000_000,
        expiresAt: null,
      };
      mockFetch.mockResolvedValue(jsonResponse({ data: valid }));

      const result = await client.getPublicShelf(SHARE_TOKEN);

      expect(JSON.stringify(result)).toBe(JSON.stringify(valid));
    });

    // A share-link visitor cannot diagnose a blank page: degrade to an empty
    // shelf, never let `books.map` throw out of `PublicShelfPage`.
    it("degrades a books list that is not an array to an empty list", async () => {
      mockFetch.mockResolvedValue(
        jsonResponse({ data: { ...HOSTILE_SHELF_DATA, books: "nope" } }),
      );

      const result = await client.getPublicShelf(SHARE_TOKEN);

      expect(result.books).toEqual([]);
      expect(result.title).toBe("");
    });

    it("drops a null book from the snapshot list", async () => {
      mockFetch.mockResolvedValue(
        jsonResponse({
          data: { ...HOSTILE_SHELF_DATA, books: [null, HOSTILE_BOOK] },
        }),
      );

      const result = await client.getPublicShelf(SHARE_TOKEN);

      expect(result.books).toHaveLength(1);
      expect(result.books[0].title).toBe("");
    });

    // Sanitizing must not swallow the two failure modes the page branches on.
    it("still throws the coded error an error envelope carries", async () => {
      mockFetch.mockResolvedValue(
        jsonResponse(
          { error: { code: "NOT_FOUND", message: "Unknown share token" } },
          404,
        ),
      );

      await expect(client.getPublicShelf(SHARE_TOKEN)).rejects.toThrow(
        "NOT_FOUND: Unknown share token",
      );
    });

    it("still throws EMPTY_RESPONSE when the body carries no data", async () => {
      mockFetch.mockResolvedValue(jsonResponse({}));

      await expect(client.getPublicShelf(SHARE_TOKEN)).rejects.toThrow(
        "EMPTY_RESPONSE",
      );
    });
  });

  // A REAL payload must survive byte-identical, or the layer is rewriting content.
  // See the header → "Valid payloads".
  describe("valid payloads", () => {
    const VALID_GROUP = {
      familyId: FAMILY_ID,
      ownerId: USER_ID,
      members: [
        {
          userId: USER_ID,
          displayName: "小明",
          canLend: BoolFlag.TRUE,
          readmooName: "ming@readmoo",
        },
      ],
      maxMembers: 6,
      createdAt: "2026-04-26T00:00:00Z",
      apiEndpoint: "https://byo.example.com",
      authToken: ISSUED_TOKEN,
      expiresAt: 1_700_000_000_000,
    };

    it("returns a valid family group JSON.stringify-identical", async () => {
      mockFetch.mockResolvedValue(jsonResponse({ data: VALID_GROUP }));

      const result = await client.getFamilyMembers(FAMILY_ID);

      expect(JSON.stringify(result.data)).toBe(JSON.stringify(VALID_GROUP));
    });

    it("keeps an apiEndpoint of null as null rather than an empty string", async () => {
      mockFetch.mockResolvedValue(
        jsonResponse({ data: { ...VALID_GROUP, apiEndpoint: null } }),
      );

      const result = await client.getFamilyMembers(FAMILY_ID);

      expect(result.data?.apiEndpoint).toBeNull();
    });

    it("materializes an omitted apiEndpoint as null on getFamilyMembers", async () => {
      // Layer 1 runs first and ALWAYS emits the key, so the text layer keeps a
      // PRESENT `null`. See the header → "Valid payloads".
      const withoutEndpoint = omit(VALID_GROUP, "apiEndpoint");
      mockFetch.mockResolvedValue(jsonResponse({ data: withoutEndpoint }));

      const result = await client.getFamilyMembers(FAMILY_ID);

      expect(Object.keys(result.data ?? {})).toContain("apiEndpoint");
      expect(result.data?.apiEndpoint).toBeNull();
      expect(JSON.stringify(result.data)).toBe(
        JSON.stringify({ ...withoutEndpoint, apiEndpoint: null }),
      );
    });

    it("keeps an omitted apiEndpoint absent on a method the text layer alone governs", async () => {
      // No structural layer: an omitted optional stays OMITTED; the key check is
      // load-bearing (JSON.stringify can't tell). See the header → "Valid payloads".
      const withoutEndpoint = omit(VALID_GROUP, "apiEndpoint");
      mockFetch.mockResolvedValue(jsonResponse({ data: withoutEndpoint }));

      const result = await client.createFamily(USER_ID, "小明");

      expect(Object.keys(result.data ?? {})).not.toContain("apiEndpoint");
      expect(JSON.stringify(result.data)).toBe(JSON.stringify(withoutEndpoint));
    });
  });

  // `data === undefined` short-circuits, so an error envelope keeps its exact shape
  // for callers branching on `res.error.code`.
  describe("error envelopes", () => {
    it("passes an error envelope through untouched", async () => {
      mockFetch.mockResolvedValue(
        jsonResponse(
          { error: { code: "FORBIDDEN", message: "Not a member" } },
          403,
        ),
      );

      const result = await client.getFamilyMembers(FAMILY_ID);

      expect(result.data).toBeUndefined();
      expect(result.error).toEqual({
        code: "FORBIDDEN",
        message: "Not a member",
      });
    });

    it("keeps the retryAfter hint on a rate-limit envelope", async () => {
      mockFetch.mockResolvedValue(
        jsonResponse(
          {
            error: {
              code: "RATE_LIMITED",
              message: "Slow down",
              retryAfter: 42,
            },
          },
          429,
        ),
      );

      const result = await client.getFamilyBookshelf(FAMILY_ID);

      expect(result.error?.retryAfter).toBe(42);
    });
  });

  // The FAIL-CLOSED container contract for PR #149's three white-screen repros.
  // See the header → "Structurally broken payloads".
  describe("structurally broken payloads", () => {
    it("degrades a members list that is not an array to an empty list", async () => {
      mockFetch.mockResolvedValue(
        jsonResponse({ data: { ...HOSTILE_GROUP, members: "not-an-array" } }),
      );

      const result = await client.getFamilyMembers(FAMILY_ID);

      expect(result.data?.members).toEqual([]);
      expect(result.data?.familyId).toBe("");
    });

    it("drops every unaddressable member and keeps only the sanitized survivor", async () => {
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      mockFetch.mockResolvedValue(
        jsonResponse({
          data: {
            ...HOSTILE_GROUP,
            // `null` and the ARRAY-`userId` member are DROPPED, not degraded to `""`;
            // only the third carries a usable `userId` (see the file header).
            members: [null, HOSTILE_MEMBER, HOSTILE_MEMBER_WITH_ID],
          },
        }),
      );

      const result = await client.getFamilyMembers(FAMILY_ID);
      const members = result.data?.members ?? [];

      expect(members).toHaveLength(1);
      expect(members[0].userId).toBe(OTHER_USER_ID);
      expect(members[0].displayName).toBe("");
      // Omitted by the 4-field rebuild, not degraded to "".
      expect(Object.keys(members[0])).not.toContain("readmooName");
      // The survivor is still the real member, not a fabricated blank one.
      expect(members[0].canLend).toBe(BoolFlag.FALSE);
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining("dropped 2"),
      );
    });

    it.each([
      { name: "an empty array", data: [] as unknown },
      { name: "a bare string", data: "a bare string, not a record" },
      { name: "a number", data: 42 },
    ])(
      "materializes an empty family group when data is $name",
      async ({ data }) => {
        mockFetch.mockResolvedValue(jsonResponse({ data }));

        const result = await client.getFamilyMembers(FAMILY_ID);

        // Both layers contribute (members-only group + `apiEndpoint`, then the
        // three text fields): an EMPTY family instead of a throw.
        expect(result.data).toStrictEqual({
          familyId: "",
          ownerId: "",
          createdAt: "",
          members: [],
          apiEndpoint: null,
        });
      },
    );

    // The pass-through that must NOT change: `null` stays `null`, keeping the
    // "backend sent nothing" branch. See the header → "Structurally broken payloads".
    it("leaves a null data payload as null instead of inventing a family", async () => {
      mockFetch.mockResolvedValue(jsonResponse({ data: null }));

      const result = await client.getFamilyMembers(FAMILY_ID);

      expect(result.data).toBeNull();
    });

    it("degrades a borrow list that is not an array to an empty list", async () => {
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      mockFetch.mockResolvedValue(jsonResponse({ data: "not-a-list" }));

      await expect(client.listBorrowRequests(FAMILY_ID)).resolves.toEqual([]);
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining("[borrowValidation]"),
      );
    });

    it("drops a null borrow request from the list instead of passing it through", async () => {
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      mockFetch.mockResolvedValue(
        jsonResponse({ data: [null, HOSTILE_LIST_REQUEST] }),
      );

      const result = await client.listBorrowRequests(FAMILY_ID);

      expect(result).toHaveLength(1);
      expect(result[0].requestId).toBe(LIST_REQUEST_ID);
      expect(result[0].bookTitle).toBe("");
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining("dropped 1"),
      );
    });
  });
});
