import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { visibleShelfBooks } from "moo-family-bookshelf-shared/publicShelf/shelfList";
import {
  ApiClient,
  ApiError,
  type PublicShelf,
  type PublicShelfData,
} from "@/api/client";

/**
 * ApiClient public-shelf envelope handling (PWA): bodyless responses,
 * `retryAfter` validation and hostile envelope text.
 *
 * Bodyless responses: `bodylessResponse` builds a response with NO body whose
 * `json()` rejects exactly like the real `fetch` does on an empty payload. That
 * SyntaxError is what used to be laundered into a NETWORK_ERROR envelope and
 * then swallowed, so a 204 read as a failure and a refused revocation read as a
 * success. The bodyless allowance is exactly 204, the one status this API
 * answers without a body. Every other empty response is read as the parse
 * failure it is, so a backend cannot have the dialog report a link as closed by
 * answering an empty body on a status the API never returns. 304 lands there
 * too — it is `!response.ok`, so its empty body was never eligible for the
 * success path either way.
 *
 * retryAfter validation at the envelope boundary: `retryAfter` crosses a trust
 * boundary — a self-hosted (BYO) backend can put anything in the envelope, and
 * the value is rendered straight into the back-off copy. Anything unusable must
 * be dropped so the UI falls back to its static wording instead of printing
 * 「NaN 秒」/「-1 秒」.
 *
 * throwOnError — hostile envelope text: `throwOnError` is the single chokepoint
 * every thrown `ApiError` passes through, and both of its text inputs arrive via
 * `readEnvelope`, which bare-casts `response.json()` (shared/src/api/readEnvelope.ts). The
 * endpoint is user-configurable (the PWA adopts a sync code's `@host` too), so
 * `code` and `message` are `unknown` at runtime while the types call them
 * `string`. That gap costs more than wording. `ApiError`'s constructor
 * interpolates both — `super(\`${code}: ${message}\`)` — so a value whose
 * ToPrimitive throws (`{ toString: null, valueOf: null }`, a shape `JSON.parse`
 * really can produce) used to raise a TypeError from INSIDE the constructor: no
 * `ApiError` was ever built, every caller's `instanceof ApiError` branch went
 * false, and the machine-readable `code` plus the 429 `retryAfter` the back-off
 * copy counts down from were lost with it. A TypeError is not an ApiError, so the
 * 429 branch that renders the localized back-off copy was skipped — and that
 * branch reads exactly `code` and `retryAfter`, which is why the review payload's
 * case pins them rather than the (degraded) wording. `code` is interpolated
 * first, so a hostile code kills construction just as thoroughly as a hostile
 * message; it must still land as a non-empty string (`err.code === ""` would
 * match no branch and read as "no code"). Mirrors
 * extension/tests/unit/client.test.ts — the two clients keep byte-identical
 * fallbacks, and nothing else stops them from drifting.
 *
 * getPublicShelf — hostile envelope text: the public snapshot read is the one
 * refusal path that does NOT go through `throwOnError`: it builds a plain
 * `Error` and hangs `status` on it, because PublicShelfPage switches on that
 * number — 404 →「此公開書櫃不存在或已過期」, 400 →「網址格式不正確」, anything
 * else → the generic load error with a retry button. If the envelope's text
 * makes `new Error(...)` throw, the assignment on the NEXT line never runs, so
 * `status` is absent and an expired link is reported as a transient failure the
 * user is invited to retry forever.
 *
 * Malformed shelf replies: what a reply can say about a shelf that is still open. `null` means 永久, so
 * an expiry that is missing or no number refuses the whole reply, and so does an unusable shelf in the
 * list: skipping it would hide a link that is still public. The picks and the mode are repaired, and a
 * repair never turns a shelf into one that shows every shared book. Rules: `docs/architecture.md` →
 * 伺服器回傳資料的檢查.
 */

// Mock fetch globally
const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);

const ENDPOINT = "https://api.example.com";
const USER_ID = "a".repeat(64);
const SHELF_ID = "shelf-1";

const SHELF: PublicShelf = {
  shelfId: SHELF_ID,
  shareToken: "tok-abc",
  title: "小明 的公開書櫃",
  expiresDays: 30,
  createdAt: 1_700_000_000_000,
  expiresAt: 1_700_000_000_000 + 30 * 86_400_000,
  selectionMode: "all-shared",
};

/** A full body with hand-picked books, valid for creation and for an update. */
interface PickedBody {
  title: string;
  expiresDays: number | null;
  selectionMode: "explicit";
  bookIds: string[];
}

/** A response whose body parses as JSON (the ordinary case). */
function jsonResponse(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
  };
}

/** A response with NO body; `json()` rejects like the real `fetch`. See the header
 *  → "Bodyless responses". */
function bodylessResponse(status: number) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.reject(new SyntaxError("Unexpected end of JSON input")),
  };
}

/** The rejection reason, typed — `rejects.toThrow` cannot inspect fields. */
async function captureRejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (e) {
    return e;
  }
  throw new Error("expected the promise to reject, but it resolved");
}

describe("ApiClient public-shelf envelope handling", () => {
  let client: ApiClient;

  beforeEach(() => {
    client = new ApiClient(ENDPOINT);
    mockFetch.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("deletePublicShelf", () => {
    it("resolves on a bodyless 204 without attempting to parse a body", async () => {
      mockFetch.mockResolvedValue(bodylessResponse(204));

      await expect(
        client.deletePublicShelf(USER_ID, SHELF_ID),
      ).resolves.toBeUndefined();

      expect(mockFetch).toHaveBeenCalledWith(
        `${ENDPOINT}/api/user/${USER_ID}/public-shelf/${SHELF_ID}`,
        expect.objectContaining({ method: "DELETE" }),
      );
    });

    it.each([{ status: 204, label: "No Content" }])(
      "treats a bodyless $status $label as a confirmed revocation",
      async ({ status }) => {
        mockFetch.mockResolvedValue(bodylessResponse(status));

        await expect(
          client.deletePublicShelf(USER_ID, SHELF_ID),
        ).resolves.toBeUndefined();
      },
    );

    // Counter-case: the bodyless allowance is exactly 204; any other empty body
    // is a parse failure. See the header → "Bodyless responses".
    it.each([
      { status: 205, label: "Reset Content" },
      { status: 304, label: "Not Modified" },
    ])(
      "fails closed on a bodyless $status $label instead of confirming the revocation",
      async ({ status }) => {
        mockFetch.mockResolvedValue(bodylessResponse(status));

        const err = await captureRejection(
          client.deletePublicShelf(USER_ID, SHELF_ID),
        );

        expect(err).toBeInstanceOf(ApiError);
        expect(err).toMatchObject({ code: "NETWORK_ERROR" });
      },
    );

    it("throws an ApiError carrying code and retryAfter when the server refuses (429)", async () => {
      mockFetch.mockResolvedValue(
        jsonResponse(
          {
            error: {
              code: "RATE_LIMITED",
              message: "too many requests",
              retryAfter: 45,
            },
          },
          429,
        ),
      );

      const err = await captureRejection(
        client.deletePublicShelf(USER_ID, SHELF_ID),
      );

      expect(err).toBeInstanceOf(ApiError);
      expect(err).toMatchObject({ code: "RATE_LIMITED", retryAfter: 45 });
      // The legacy "CODE: text" shape stays intact for existing callers.
      expect((err as ApiError).message).toBe("RATE_LIMITED: too many requests");
    });

    it.each([
      { status: 403, code: "FORBIDDEN", message: "not your shelf" },
      { status: 404, code: "SHELF_NOT_FOUND", message: "shelf not found" },
      { status: 500, code: "INTERNAL_ERROR", message: "kv write failed" },
    ])(
      "throws an ApiError preserving $code from a $status envelope",
      async ({ status, code, message }) => {
        mockFetch.mockResolvedValue(
          jsonResponse({ error: { code, message } }, status),
        );

        const err = await captureRejection(
          client.deletePublicShelf(USER_ID, SHELF_ID),
        );

        expect(err).toBeInstanceOf(ApiError);
        expect(err).toMatchObject({ code, retryAfter: undefined });
      },
    );

    it("still throws when a failing response carries no parseable body", async () => {
      // 500 is not bodyless by definition, so the parse failure stands — the
      // revocation must fail closed rather than resolve.
      mockFetch.mockResolvedValue(bodylessResponse(500));

      const err = await captureRejection(
        client.deletePublicShelf(USER_ID, SHELF_ID),
      );

      expect(err).toBeInstanceOf(ApiError);
      expect(err).toMatchObject({ code: "NETWORK_ERROR" });
    });

    it("throws an ApiError when fetch itself rejects", async () => {
      mockFetch.mockRejectedValue(new Error("Failed to fetch"));

      const err = await captureRejection(
        client.deletePublicShelf(USER_ID, SHELF_ID),
      );

      expect(err).toBeInstanceOf(ApiError);
      expect(err).toMatchObject({ code: "NETWORK_ERROR" });
    });
  });

  describe("JSON-bearing public-shelf endpoints", () => {
    it("returns the payload of a successful list response", async () => {
      mockFetch.mockResolvedValue(jsonResponse({ data: { shelves: [SHELF] } }));

      await expect(client.listPublicShelves(USER_ID)).resolves.toEqual({
        shelves: [SHELF],
      });
    });

    // The dialog offers book selection only when `maxShelves` arrives, and reads the picks from the list.
    it("hands through maxShelves and the picks of a hand-picked shelf", async () => {
      const list = {
        shelves: [{ ...SHELF, selectionMode: "explicit", bookIds: ["b1"] }],
        maxShelves: 5,
      };
      mockFetch.mockResolvedValue(jsonResponse({ data: list }));

      await expect(client.listPublicShelves(USER_ID)).resolves.toEqual(list);
    });

    it.each([
      {
        name: "creation",
        path: "public-shelf",
        method: "POST",
        send: (c: ApiClient, body: PickedBody) =>
          c.createPublicShelf(USER_ID, body),
      },
      {
        name: "update",
        path: `public-shelf/${SHELF_ID}`,
        method: "PUT",
        send: (c: ApiClient, body: PickedBody) =>
          c.updatePublicShelf(USER_ID, SHELF_ID, body),
      },
    ])(
      "sends the book selection of a $name unchanged",
      async ({ path, method, send }) => {
        mockFetch.mockResolvedValue(jsonResponse({ data: { shelf: SHELF } }));
        const body: PickedBody = {
          title: "書櫃",
          expiresDays: null,
          selectionMode: "explicit",
          bookIds: ["b1", "b2"],
        };

        await send(client, body);

        const [url, init] = mockFetch.mock.calls[0] as [string, RequestInit];
        expect(url).toBe(`${ENDPOINT}/api/user/${USER_ID}/${path}`);
        expect(init.method).toBe(method);
        expect(JSON.parse(String(init.body))).toEqual(body);
      },
    );

    it("throws EMPTY_RESPONSE when a 200 envelope carries neither data nor error", async () => {
      mockFetch.mockResolvedValue(jsonResponse({}));

      const err = await captureRejection(client.listPublicShelves(USER_ID));

      expect(err).toBeInstanceOf(ApiError);
      expect(err).toMatchObject({ code: "EMPTY_RESPONSE" });
    });

    it("returns the updated shelf on a successful update", async () => {
      const updated = { ...SHELF, title: "新標題" };
      mockFetch.mockResolvedValue(jsonResponse({ data: { shelf: updated } }));

      await expect(
        client.updatePublicShelf(USER_ID, SHELF_ID, { title: "新標題" }),
      ).resolves.toEqual({ shelf: updated });
    });

    it("throws an ApiError with retryAfter when an update is rate-limited", async () => {
      mockFetch.mockResolvedValue(
        jsonResponse(
          {
            error: {
              code: "RATE_LIMITED",
              message: "too many requests",
              retryAfter: 90,
            },
          },
          429,
        ),
      );

      const err = await captureRejection(
        client.updatePublicShelf(USER_ID, SHELF_ID, { title: "新標題" }),
      );

      expect(err).toMatchObject({ code: "RATE_LIMITED", retryAfter: 90 });
    });

    it("throws an ApiError preserving the code when creation is refused", async () => {
      mockFetch.mockResolvedValue(
        jsonResponse(
          { error: { code: "MAX_SHELVES_REACHED", message: "limit reached" } },
          409,
        ),
      );

      const err = await captureRejection(
        client.createPublicShelf(USER_ID, { title: "書櫃", expiresDays: 30 }),
      );

      expect(err).toMatchObject({ code: "MAX_SHELVES_REACHED" });
    });

    // A BYO backend's value is rendered into the back-off copy, so anything unusable
    // is dropped. See the header → "retryAfter validation at the envelope boundary".
    describe("retryAfter validation at the envelope boundary", () => {
      async function rejectWithRetryAfter(retryAfter: unknown) {
        mockFetch.mockResolvedValue(
          jsonResponse(
            {
              error: {
                code: "RATE_LIMITED",
                message: "too many requests",
                retryAfter,
              },
            },
            429,
          ),
        );

        return captureRejection(
          client.updatePublicShelf(USER_ID, SHELF_ID, { title: "新標題" }),
        );
      }

      it.each([
        { name: "NaN", raw: NaN },
        { name: "a negative wait", raw: -1 },
        { name: "a numeric string", raw: "60" },
        { name: "Infinity", raw: Infinity },
        { name: "null", raw: null },
        { name: "an absent field", raw: undefined },
      ])("drops $name so the UI keeps its static wording", async ({ raw }) => {
        const err = await rejectWithRetryAfter(raw);

        expect(err).toBeInstanceOf(ApiError);
        expect((err as ApiError).retryAfter).toBeUndefined();
      });

      it.each([
        { name: "floors a fractional wait", raw: 45.9, expected: 45 },
        { name: "keeps a whole-second wait", raw: 45, expected: 45 },
        { name: "keeps a zero wait", raw: 0, expected: 0 },
      ])("$name ($raw → $expected)", async ({ raw, expected }) => {
        const err = await rejectWithRetryAfter(raw);

        expect((err as ApiError).retryAfter).toBe(expected);
      });
    });

    it("throws an ApiError preserving the code when a token reset is refused", async () => {
      mockFetch.mockResolvedValue(
        jsonResponse(
          { error: { code: "SHELF_NOT_FOUND", message: "shelf not found" } },
          404,
        ),
      );

      const err = await captureRejection(
        client.resetPublicShelfToken(USER_ID, SHELF_ID),
      );

      expect(err).toMatchObject({ code: "SHELF_NOT_FOUND" });
    });
  });

  // See the header → "Malformed shelf replies".
  describe("malformed shelf replies", () => {
    /** Answer the next request with `data` as it looks off the wire: an `undefined` field is missing. */
    function reply(data: unknown) {
      const wire: unknown = JSON.parse(JSON.stringify({ data }));
      mockFetch.mockResolvedValue(jsonResponse(wire));
    }

    async function listed(shelf: object) {
      reply({ shelves: [shelf], maxShelves: 5 });
      return (await client.listPublicShelves(USER_ID)).shelves[0];
    }

    async function expectRefused(promise: Promise<unknown>) {
      const err = await captureRejection(promise);
      expect(err).toBeInstanceOf(ApiError);
      expect(err).toMatchObject({ code: "INVALID_RESPONSE" });
    }

    const WRITES = [
      {
        name: "creation",
        send: (c: ApiClient) =>
          c.createPublicShelf(USER_ID, { title: "書櫃", expiresDays: 30 }),
      },
      {
        name: "update",
        send: (c: ApiClient) =>
          c.updatePublicShelf(USER_ID, SHELF_ID, { title: "書櫃" }),
      },
      {
        name: "token reset",
        send: (c: ApiClient) => c.resetPublicShelfToken(USER_ID, SHELF_ID),
      },
    ];

    it.each([
      { name: "a number", bookIds: 5, picks: undefined },
      { name: "a string", bookIds: "b1", picks: undefined },
      { name: "null", bookIds: null, picks: undefined },
      { name: "nothing", bookIds: undefined, picks: undefined },
      {
        name: "a list with other things in it",
        bookIds: ["b1", 7, null, { id: "b2" }, ["b3"], "b4"],
        picks: ["b1", "b4"],
      },
    ])("reads bookIds that are $name as a usable list or none", async (row) => {
      const { bookIds, picks } = row;

      await expect(
        listed({ ...SHELF, selectionMode: "explicit", bookIds }),
      ).resolves.toStrictEqual({
        ...SHELF,
        selectionMode: "explicit",
        bookIds: picks ?? [],
      });
      await expect(listed({ ...SHELF, bookIds })).resolves.toStrictEqual({
        ...SHELF,
        ...(picks && { bookIds: picks }),
      });
    });

    it.each([
      { name: "an unknown word", selectionMode: "by-category" },
      { name: "a number", selectionMode: 7 },
      { name: "null", selectionMode: null },
      { name: "an object", selectionMode: { toString: "all-shared" } },
    ])(
      "never reads a selectionMode that is $name as every shared book",
      async ({ selectionMode }) => {
        const shelf = await listed({ ...SHELF, selectionMode });

        expect(typeof shelf.selectionMode).toBe("string");
        expect(shelf.selectionMode).not.toBe("all-shared");
        expect(
          visibleShelfBooks(shelf, [{ bookId: "b1", isShared: 1 }]),
        ).toEqual([]);
      },
    );

    it("keeps a stored access code and the server's word that it checks codes", async () => {
      const list = {
        shelves: [{ ...SHELF, accessCode: "K7MP3XQT" }, SHELF],
        maxShelves: 5,
        accessCodeSupported: 1,
      };
      reply(list);

      await expect(client.listPublicShelves(USER_ID)).resolves.toStrictEqual(
        list,
      );
    });

    // The Worker opens such a shelf for nobody, so it must not look like one that needs no code.
    it.each([
      { name: "null", accessCode: null },
      { name: "a number", accessCode: 23456789 },
      { name: "an object", accessCode: { toString: "K7MP3XQT" } },
      { name: "empty", accessCode: "" },
      { name: "in lower case", accessCode: "k7mp3xqt" },
      { name: "hyphenated", accessCode: "K7MP-3XQT" },
      { name: "too short", accessCode: "K7MP3XQ" },
      { name: "outside the alphabet", accessCode: "K7MP3XQ0" },
    ])(
      "reads an access code that is $name as unreadable, and leaves the other shelf alone",
      async ({ accessCode }) => {
        const other = { ...SHELF, shelfId: "s2", accessCode: "2345ABCD" };
        reply({ shelves: [{ ...SHELF, accessCode }, other], maxShelves: 5 });
        const { shelves } = await client.listPublicShelves(USER_ID);
        expect(shelves).toStrictEqual([{ ...SHELF, accessCode: "" }, other]);

        for (const { send } of WRITES) {
          reply({ shelf: { ...SHELF, accessCode } });
          await expect(send(client)).resolves.toMatchObject({
            shelf: { accessCode: "" },
          });
        }
      },
    );

    it("reads an unusable createdAt as 0", async () => {
      await expect(
        listed({ ...SHELF, createdAt: "yesterday" }),
      ).resolves.toStrictEqual({ ...SHELF, createdAt: 0 });
    });

    // A server that predates multiple shelves sends no mode, no picks and no maxShelves.
    it("passes an older server's reply through unchanged, adding no mode", async () => {
      const { shelfId, shareToken, title, createdAt } = SHELF;
      const old = {
        shelves: [
          {
            shelfId,
            shareToken,
            title,
            expiresDays: 30,
            createdAt,
            expiresAt: createdAt + 1,
          },
        ],
      };
      reply(old);

      await expect(client.listPublicShelves(USER_ID)).resolves.toStrictEqual(
        old,
      );
    });

    it.each(
      ["expiresAt", "expiresDays"].flatMap((field) =>
        [
          { name: "missing", value: undefined },
          { name: "an object", value: {} },
          { name: "a string", value: "30" },
          { name: "null while the other one is a number", value: null },
        ].map((bad) => ({ field, ...bad })),
      ),
    )(
      "refuses every reply whose shelf has a $field that is $name",
      async ({ field, value }) => {
        const bad = { ...SHELF, [field]: value };

        reply({ shelves: [SHELF, bad], maxShelves: 5 });
        await expectRefused(client.listPublicShelves(USER_ID));
        for (const { send } of WRITES) {
          reply({ shelf: bad });
          await expectRefused(send(client));
        }
      },
    );

    // Both numbers are SHELF itself, listed throughout this file.
    it("reads an expiry that is null in both fields as a shelf that never expires", async () => {
      const permanent = { ...SHELF, expiresAt: null, expiresDays: null };

      await expect(listed(permanent)).resolves.toStrictEqual(permanent);
    });

    it.each([
      { name: "no payload", list: null },
      { name: "a bare array", list: [SHELF] },
      { name: "no shelves", list: { maxShelves: 5 } },
      { name: "shelves that are null", list: { shelves: null } },
      { name: "shelves that are an object", list: { shelves: { 0: SHELF } } },
      { name: "shelves that are a string", list: { shelves: "shelf" } },
      { name: "a null among the shelves", list: { shelves: [SHELF, null] } },
      { name: "an array among the shelves", list: { shelves: [SHELF, []] } },
    ])("refuses a list reply with $name", async ({ list }) => {
      reply(list);

      await expectRefused(client.listPublicShelves(USER_ID));
    });

    it.each(WRITES)(
      "refuses a $name reply that carries no shelf",
      async ({ send }) => {
        for (const data of [null, {}, { shelf: null }, { shelf: [SHELF] }]) {
          reply(data);
          await expectRefused(send(client));
        }
      },
    );
  });

  // Hostile `code`/`message` must not kill `ApiError` construction; mirrors the
  // Extension's client test. See the header → "throwOnError — hostile envelope text".
  describe("throwOnError — hostile envelope text", () => {
    /** Fallbacks as written at the production call site in src/api/client.ts. */
    const CODE_FALLBACK = "UNKNOWN_ERROR";
    const MESSAGE_FALLBACK = "請稍後再試";

    /** Refuse the next request with `error` verbatim; return what the method threw
     *  (`captureRejection`'s trailing throw stops a resolved call passing vacuously). */
    async function captureThrown(
      error: Record<string, unknown>,
      status: number,
    ): Promise<unknown> {
      mockFetch.mockResolvedValue(jsonResponse({ error }, status));
      return captureRejection(client.listPublicShelves(USER_ID));
    }

    it.each([
      { name: "an object message", message: { zh: "壞掉了" } },
      { name: "an array message", message: ["壞掉了"] },
      // Degrades too: a blank or absent error is not a report — the page would
      // render "SHELF_NOT_FOUND: " and tell the user nothing.
      { name: "an empty-string message", message: "" },
      { name: "a null message", message: null },
    ])(
      "throws an ApiError with the local fallback copy and the code preserved for $name",
      async ({ message }) => {
        const err = await captureThrown(
          { code: "SHELF_NOT_FOUND", message },
          404,
        );

        expect(err).toBeInstanceOf(ApiError);
        expect((err as ApiError).rawMessage).toBe(MESSAGE_FALLBACK);
        // The code is what callers branch on — degrading the message must
        // never cost it.
        expect((err as ApiError).code).toBe("SHELF_NOT_FOUND");
        expect((err as ApiError).message).toBe(
          `SHELF_NOT_FOUND: ${MESSAGE_FALLBACK}`,
        );
      },
    );

    it("still throws an ApiError (not a TypeError) for a message that cannot be stringified", async () => {
      // The review payload: null `toString`/`valueOf` made ToPrimitive throw inside
      // the constructor. Pins the two fields the 429 branch reads (see header).
      const err = await captureThrown(
        {
          code: "RATE_LIMITED",
          message: { toString: null, valueOf: null },
          retryAfter: 90,
        },
        429,
      );

      expect(err).toBeInstanceOf(ApiError);
      expect(err).not.toBeInstanceOf(TypeError);
      expect((err as ApiError).code).toBe("RATE_LIMITED");
      expect((err as ApiError).retryAfter).toBe(90);
      expect((err as ApiError).rawMessage).toBe(MESSAGE_FALLBACK);
    });

    it("falls back to UNKNOWN_ERROR when the code itself is not a string", async () => {
      // A hostile `code` kills construction too; it must still land as a non-empty
      // string (`""` would match no branch and read as "no code").
      const err = await captureThrown(
        {
          code: { toString: null, valueOf: null },
          message: "伺服器拒絕了這個請求",
        },
        500,
      );

      expect(err).toBeInstanceOf(ApiError);
      expect((err as ApiError).code).toBe(CODE_FALLBACK);
      // A legitimate message survives junk code — proof the envelope's own error
      // was used, not the client's `HTTP 500` stand-in.
      expect((err as ApiError).rawMessage).toBe("伺服器拒絕了這個請求");
      // Sanitizing must not launder provenance: this payload came off the wire,
      // so the UI may not render its text verbatim.
      expect((err as ApiError).synthesized).toBe(false);
    });

    it("passes a legitimate string code and message through unchanged", async () => {
      // Positive control, no over-degrading: real server text, the legacy
      // "CODE: message" shape (for callers reading `message`) and `retryAfter` survive.
      const err = await captureThrown(
        {
          code: "MAX_SHELVES_REACHED",
          message: "已達公開書櫃數量上限",
          retryAfter: 45,
        },
        409,
      );

      expect(err).toBeInstanceOf(ApiError);
      expect((err as ApiError).code).toBe("MAX_SHELVES_REACHED");
      expect((err as ApiError).rawMessage).toBe("已達公開書櫃數量上限");
      expect((err as ApiError).message).toBe(
        "MAX_SHELVES_REACHED: 已達公開書櫃數量上限",
      );
      expect((err as ApiError).retryAfter).toBe(45);
    });
  });

  describe("getPublicShelf — access code", () => {
    const SNAPSHOT: PublicShelfData = {
      title: SHELF.title,
      books: [],
      createdAt: SHELF.createdAt,
      expiresAt: null,
    };

    /** The one request sent: its URL and its access-code header. */
    async function sentWith(accessCode?: string) {
      mockFetch.mockResolvedValue(jsonResponse({ data: SNAPSHOT }));
      await client.getPublicShelf("tok-abc", accessCode);
      expect(mockFetch).toHaveBeenCalledTimes(1);
      const [url, init] = mockFetch.mock.calls[0] as [string, RequestInit];
      return { url, code: new Headers(init.headers).get("X-Shelf-Code") };
    }

    it("sends the code in its header and never in the URL", async () => {
      await expect(sentWith("K7MP3XQT")).resolves.toEqual({
        url: `${ENDPOINT}/api/public/tok-abc`,
        code: "K7MP3XQT",
      });
    });

    it.each([
      { name: "no code", accessCode: undefined },
      { name: "an empty one", accessCode: "" },
    ])("sends no such header with $name", async ({ accessCode }) => {
      await expect(sentWith(accessCode)).resolves.toEqual({
        url: `${ENDPOINT}/api/public/tok-abc`,
        code: null,
      });
    });

    it.each([
      { code: "ACCESS_CODE_REQUIRED", status: 403 },
      { code: "ACCESS_CODE_INVALID", status: 403 },
      { code: "RATE_LIMITED", status: 429 },
    ])("rejects with the code $code and its status", async (refusal) => {
      const { code, status } = refusal;
      mockFetch.mockResolvedValue(
        jsonResponse({ error: { code, message: "refused" } }, status),
      );

      const err = await captureRejection(client.getPublicShelf("tok-abc"));

      expect(err).toBeInstanceOf(Error);
      expect(err).toMatchObject({ code, status });
    });
  });

  // A plain `Error` with `status` (no `throwOnError`); hostile text must not stop that
  // assignment. See the header → "getPublicShelf — hostile envelope text".
  describe("getPublicShelf — hostile envelope text", () => {
    const SHARE_TOKEN = "tok-abc";

    it("keeps the 404 status attached when the envelope message cannot be stringified", async () => {
      mockFetch.mockResolvedValue(
        jsonResponse(
          {
            error: {
              code: "SHELF_NOT_FOUND",
              message: { toString: null, valueOf: null },
            },
          },
          404,
        ),
      );

      const err = await captureRejection(client.getPublicShelf(SHARE_TOKEN));

      expect(err).toBeInstanceOf(Error);
      expect(err).not.toBeInstanceOf(TypeError);
      // The property PublicShelfPage reads; without it the 404 screen is lost.
      expect((err as Error & { status?: number }).status).toBe(404);
      // The code half survives sanitizing, so the failure stays diagnosable.
      expect((err as Error).message).toContain("SHELF_NOT_FOUND");
    });

    it("still attaches the status when the envelope code cannot be stringified", async () => {
      mockFetch.mockResolvedValue(
        jsonResponse(
          {
            error: {
              code: { toString: null, valueOf: null },
              message: "網址格式不正確",
            },
          },
          400,
        ),
      );

      const err = await captureRejection(client.getPublicShelf(SHARE_TOKEN));

      expect(err).toBeInstanceOf(Error);
      expect((err as Error & { status?: number }).status).toBe(400);
    });

    it("passes a legitimate refusal through with both halves and the status", async () => {
      // Positive control: a well-formed envelope is untouched.
      mockFetch.mockResolvedValue(
        jsonResponse(
          { error: { code: "SHELF_NOT_FOUND", message: "shelf not found" } },
          404,
        ),
      );

      const err = await captureRejection(client.getPublicShelf(SHARE_TOKEN));

      expect((err as Error).message).toBe("SHELF_NOT_FOUND: shelf not found");
      expect((err as Error & { status?: number }).status).toBe(404);
    });

    it("returns the snapshot untouched on a successful read", async () => {
      // Guards the other direction: the sanitize sits on the error branch only.
      const snapshot: PublicShelfData = {
        title: SHELF.title,
        books: [],
        createdAt: SHELF.createdAt,
        expiresAt: null,
      };
      mockFetch.mockResolvedValue(jsonResponse({ data: snapshot }));

      await expect(client.getPublicShelf(SHARE_TOKEN)).resolves.toEqual(
        snapshot,
      );
    });
  });
});
