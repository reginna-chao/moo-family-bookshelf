import { describe, it, expect } from "vitest";
import {
  confirmedDraft,
  divergentFields,
  hasDivergentFields,
  reconcileTitle,
  unsavedFields,
} from "moo-family-bookshelf-shared/publicShelf/diff";
import {
  PendingEdits,
  isDefiniteRefusal,
  isEditLost,
  isShelfMissing,
  type EditResult,
} from "moo-family-bookshelf-shared/publicShelf/pendingEdits";
import { WriteTimeoutError } from "moo-family-bookshelf-shared/async/serialWriteQueue";
import { ApiError, type PublicShelf } from "@/api/types";

/**
 * The module lives in `shared/` so the Extension and the PWA cannot drift on
 * what "diverged" means. Its parameters are structural, but the fixtures below
 * stay full `PublicShelf` objects on purpose: that also pins the Extension's own
 * type as assignable to the shared snapshot shape.
 *
 * Why the server-adoption branch exists: the server strips characters `trim()`
 * does not, so without adopting its value the field would read as permanently
 * unsaved on a title the user can never retype.
 */

const SHELF: PublicShelf = {
  shelfId: "shelf-1",
  shareToken: "tok-abc",
  title: "小明 的公開書櫃",
  expiresDays: 30,
  createdAt: 1_700_000_000_000,
  expiresAt: null,
  selectionMode: "all-shared",
};

/** Shelf that never expires — the other side of the `expiresDays` null case. */
const PERMANENT_SHELF: PublicShelf = { ...SHELF, expiresDays: null };

describe("divergentFields", () => {
  it.each([
    {
      name: "nothing changed",
      shelf: SHELF,
      title: SHELF.title,
      expiresDays: 30,
      expected: {},
    },
    {
      name: "only surrounding whitespace differs (server stores it trimmed)",
      shelf: SHELF,
      title: `  ${SHELF.title}  `,
      expiresDays: 30,
      expected: {},
    },
    {
      name: "the title changed",
      shelf: SHELF,
      title: "新標題",
      expiresDays: 30,
      expected: { title: "新標題" },
    },
    {
      name: "the expiry changed to another window",
      shelf: SHELF,
      title: SHELF.title,
      expiresDays: 7,
      expected: { expiresDays: 7 },
    },
    {
      name: "the expiry changed to 永久",
      shelf: SHELF,
      title: SHELF.title,
      expiresDays: null,
      expected: { expiresDays: null },
    },
    {
      name: "a permanent shelf gained an expiry",
      shelf: PERMANENT_SHELF,
      title: PERMANENT_SHELF.title,
      expiresDays: 90,
      expected: { expiresDays: 90 },
    },
    {
      name: "both fields changed",
      shelf: SHELF,
      title: "新標題",
      expiresDays: 7,
      expected: { title: "新標題", expiresDays: 7 },
    },
  ])(
    "returns $expected when $name",
    ({ shelf, title, expiresDays, expected }) => {
      expect(divergentFields(shelf, title, expiresDays)).toEqual(expected);
    },
  );

  // The API recomputes `expiresAt` whenever `expiresDays` is present, so an
  // echoed-but-unchanged value silently extends the shelf's lifetime.
  it("omits the expiresDays key entirely when only the title diverged", () => {
    const body = divergentFields(SHELF, "新標題", SHELF.expiresDays);

    expect(Object.keys(body)).toEqual(["title"]);
    expect("expiresDays" in body).toBe(false);
  });

  it("omits the title key entirely when only the expiry diverged", () => {
    const body = divergentFields(SHELF, SHELF.title, 7);

    expect(Object.keys(body)).toEqual(["expiresDays"]);
    expect("title" in body).toBe(false);
  });

  // Comparison is trimmed, but the payload keeps what the user typed — the
  // server does the trimming, so the client must not silently rewrite input.
  it("sends the untrimmed title once it genuinely diverges", () => {
    expect(divergentFields(SHELF, "  新標題  ", 30)).toEqual({
      title: "  新標題  ",
    });
  });
});

describe("hasDivergentFields", () => {
  it.each([
    {
      name: "there is no shelf yet",
      shelf: null,
      title: "任何標題",
      expiresDays: 7,
      expected: false,
    },
    {
      name: "local values match the server",
      shelf: SHELF,
      title: SHELF.title,
      expiresDays: 30,
      expected: false,
    },
    {
      name: "only whitespace differs",
      shelf: SHELF,
      title: `${SHELF.title} `,
      expiresDays: 30,
      expected: false,
    },
    {
      name: "the title diverged",
      shelf: SHELF,
      title: "新標題",
      expiresDays: 30,
      expected: true,
    },
    {
      name: "the expiry diverged",
      shelf: SHELF,
      title: SHELF.title,
      expiresDays: null,
      expected: true,
    },
  ])("is $expected when $name", ({ shelf, title, expiresDays, expected }) => {
    expect(hasDivergentFields(shelf, title, expiresDays)).toBe(expected);
  });
});

/** The expiry of an expired shelf is only a draft: it is sent by 重新開放, never by a save. */
describe("unsavedFields", () => {
  const NOW = 1000;
  const live = { title: "書櫃", expiresDays: 30, expiresAt: NOW + 1 };
  const expired = { ...live, expiresAt: NOW };
  const permanent = { ...live, expiresDays: null, expiresAt: null };

  it.each([
    {
      name: "a live shelf, nothing changed",
      shelf: live,
      draft: {},
      expected: null,
    },
    {
      name: "a live shelf, both changed",
      shelf: live,
      draft: { title: "新", expiresDays: 7 },
      expected: { title: "新", expiresDays: 7 },
    },
    {
      name: "a live shelf, only whitespace added",
      shelf: live,
      draft: { title: " 書櫃 " },
      expected: null,
    },
    {
      name: "a permanent shelf given an expiry",
      shelf: permanent,
      draft: { expiresDays: 7 },
      expected: { expiresDays: 7 },
    },
    {
      name: "an expired shelf, only the expiry changed",
      shelf: expired,
      draft: { expiresDays: 7 },
      expected: null,
    },
    {
      name: "an expired shelf, both changed",
      shelf: expired,
      draft: { title: "新", expiresDays: 7 },
      expected: { title: "新" },
    },
    {
      name: "a live shelf back on its stored expiry after an unconfirmed 永久",
      shelf: live,
      draft: { unconfirmed: { expiresDays: null } },
      expected: { expiresDays: 30 },
    },
    {
      name: "a live shelf back on its stored title after an unconfirmed one",
      shelf: live,
      draft: { unconfirmed: { title: "新" } },
      expected: { title: "書櫃" },
    },
    {
      name: "an expired shelf, both unconfirmed",
      shelf: expired,
      draft: { unconfirmed: { title: "新", expiresDays: 7 } },
      expected: { title: "書櫃" },
    },
    {
      name: "a shelf that is gone, both changed and one unconfirmed",
      shelf: live,
      draft: {
        title: "新",
        expiresDays: 7,
        unconfirmed: { title: "新" },
        gone: true,
      },
      expected: null,
    },
  ])("is $expected for $name", ({ shelf, draft, expected }) => {
    const { title, expiresDays } = shelf;

    expect(unsavedFields(shelf, { title, expiresDays, ...draft }, NOW)).toEqual(
      expected,
    );
  });
});

describe("PendingEdits.unsent", () => {
  const NOW = 1000;
  const stored = { title: "書櫃", expiresDays: 30, expiresAt: NOW + 1 };
  const lostBoth = { title: "新", expiresDays: null };

  it.each([
    {
      name: "both stored values, when the write on its way carries neither",
      onTheWay: {},
      expected: { title: "書櫃", expiresDays: 30 },
    },
    {
      name: "only the expiry, when that title is on its way",
      onTheWay: { title: "書櫃" },
      expected: { expiresDays: 30 },
    },
    {
      name: "only the title, when that expiry is on its way",
      onTheWay: { expiresDays: 30 },
      expected: { title: "書櫃" },
    },
    {
      name: "both, when other values are on their way",
      onTheWay: { title: "更新", expiresDays: 7 },
      expected: { title: "書櫃", expiresDays: 30 },
    },
  ])("is $name, after both were lost", ({ onTheWay, expected }) => {
    const pending = new PendingEdits();
    void pending.track(onTheWay, new Promise(() => undefined));
    const { title, expiresDays } = stored;

    expect(
      pending.unsent(
        stored,
        { title, expiresDays, unconfirmed: lostBoth },
        NOW,
      ),
    ).toEqual(expected);
  });
});

/** Only a certain refusal may be read as "nothing was stored"; every other failure stays in doubt. */
describe("isDefiniteRefusal", () => {
  it.each([
    "INVALID_USER_ID",
    "INVALID_SHELF_ID",
    "INVALID_JSON",
    "INVALID_PAYLOAD",
    "INVALID_TITLE",
    "INVALID_EXPIRES_DAYS",
    "INVALID_BOOK_SELECTION",
    "INVALID_ACCESS_CODE_ENABLED",
    "UNAUTHORIZED",
    "ACCOUNT_DELETED",
    "FORBIDDEN",
    "NOT_FOUND",
    "SHELF_NOT_FOUND",
    "PUBLIC_LINK_MISSING",
    "MAX_SHELVES_REACHED",
    "USER_NOT_FOUND",
    "PAYLOAD_TOO_LARGE",
    "RATE_LIMITED",
    "AUTH_REFRESH_RATE_LIMITED",
    "WRITE_SERVER_CHANGED",
  ])("is true for %s", (code) => {
    expect(isDefiniteRefusal(new ApiError(code, "refused"))).toBe(true);
  });

  it.each([
    { name: "a write timeout", error: new WriteTimeoutError() },
    { name: "a plain Error", error: new Error("RATE_LIMITED") },
    { name: "a code on something else", error: { code: "RATE_LIMITED" } },
    ...[
      "NETWORK_ERROR",
      "EMPTY_RESPONSE",
      "INVALID_RESPONSE",
      "INTERNAL_ERROR",
      "UNKNOWN_ERROR",
      "A_CODE_NOBODY_LISTED",
    ].map((code) => ({ name: code, error: new ApiError(code, "refused") })),
  ])("is false for $name", ({ error }) => {
    expect(isDefiniteRefusal(error)).toBe(false);
  });
});

describe("isShelfMissing", () => {
  it.each([
    { error: new ApiError("SHELF_NOT_FOUND", "gone"), expected: true },
    // The account or the route, not this shelf.
    { error: new ApiError("NOT_FOUND", "no such route"), expected: false },
    { error: { code: "SHELF_NOT_FOUND" }, expected: false },
    { error: new WriteTimeoutError(), expected: false },
  ])("is $expected for $error", ({ error, expected }) => {
    expect(isShelfMissing(error)).toBe(expected);
  });
});

/** Whether 返回 must say that something was not saved. */
describe("isEditLost", () => {
  const NOW = 1000;
  const stored = { title: "書櫃", expiresDays: 30, expiresAt: NOW + 1 };
  const same = { title: "書櫃", expiresDays: 30 };
  const answered = (
    outcome: EditResult["outcome"],
    isAction: boolean,
  ): EditResult[] => [{ outcome, isAction, message: "" }];

  it.each([
    {
      name: "a changed title",
      results: [],
      draft: { ...same, title: "新", gone: true },
      expected: true,
    },
    {
      name: "a changed expiry",
      results: [],
      draft: { ...same, expiresDays: 7, gone: true },
      expected: true,
    },
    {
      name: "a refused button press, nothing else changed",
      results: answered("gone", true),
      draft: { ...same, gone: true },
      expected: true,
    },
    {
      name: "a refused save whose field is back to the stored value",
      results: answered("gone", false),
      draft: { ...same, unconfirmed: { title: "新" }, gone: true },
      expected: false,
    },
    {
      name: "a button press that was saved before the shelf went missing",
      results: answered("saved", true),
      draft: { ...same, gone: true },
      expected: false,
    },
    {
      name: "a changed title on a shelf that is still there",
      results: [],
      draft: { ...same, title: "新" },
      expected: false,
    },
  ])("is $expected for $name", ({ results, draft, expected }) => {
    expect(isEditLost(results, stored, draft, NOW)).toBe(expected);
  });

  it("does not count the drafted expiry of an expired shelf", () => {
    const draft = { ...same, expiresDays: 7, gone: true };

    expect(isEditLost([], { ...stored, expiresAt: NOW }, draft, NOW)).toBe(
      false,
    );
  });
});

describe("confirmedDraft", () => {
  it("takes the stored title for the one sent, and settles every doubt about the shelf", () => {
    const draft = {
      title: "書櫃\u200b",
      expiresDays: 7,
      unconfirmed: { expiresDays: 7 },
      gone: true,
    };

    expect(confirmedDraft(draft, { title: "書櫃\u200b" }, SHELF)).toEqual({
      title: SHELF.title,
      expiresDays: 7,
      unconfirmed: undefined,
      gone: undefined,
    });
  });
});

describe("reconcileTitle", () => {
  /** Zero-width space: survives `trim()`, but the server strips it. */
  const ZWSP = "\u200b";

  it.each([
    {
      name: "the write carried no title at all (expiry-only write)",
      current: "使用者正在編輯",
      sent: undefined,
      stored: "伺服器的標題",
      expected: "使用者正在編輯",
    },
    {
      name: "the user typed again while the write was in flight",
      current: "新標題 v2",
      sent: "新標題",
      stored: "新標題",
      expected: "新標題 v2",
    },
    {
      name: "the server sanitized the title it stored",
      current: `書櫃${ZWSP}`,
      sent: `書櫃${ZWSP}`,
      stored: "書櫃",
      expected: "書櫃",
    },
    {
      name: "the server trimmed the surrounding whitespace",
      current: "  書櫃  ",
      sent: "  書櫃  ",
      stored: "書櫃",
      expected: "書櫃",
    },
    {
      name: "the server echoed the sent title back unchanged",
      current: "書櫃",
      sent: "書櫃",
      stored: "書櫃",
      expected: "書櫃",
    },
  ])("returns $expected when $name", ({ current, sent, stored, expected }) => {
    expect(reconcileTitle(current, sent, stored)).toBe(expected);
  });

  // The server strips more than `trim()`; without adopting its value the field
  // stays "unsaved" forever. See the file header.
  it("clears the divergence that a server-side sanitization would otherwise strand", () => {
    const stored = { title: "書櫃", expiresDays: 30 };

    expect(hasDivergentFields(stored, `書櫃${ZWSP}`, 30)).toBe(true);
    expect(
      hasDivergentFields(
        stored,
        reconcileTitle(`書櫃${ZWSP}`, `書櫃${ZWSP}`, stored.title),
        30,
      ),
    ).toBe(false);
  });
});
