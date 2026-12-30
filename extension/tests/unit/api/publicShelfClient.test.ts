import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { visibleShelfBooks } from "moo-family-bookshelf-shared/publicShelf/shelfList";
import { ApiClient } from "@/api/client";
import {
  ApiError,
  AUTH_REFRESH_RATE_LIMITED,
  type PublicShelf,
} from "@/api/types";

/**
 * ApiClient public-shelf envelope handling: bodyless responses, `retryAfter`
 * validation and synthesized-error provenance.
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
 * Provenance cannot cross the wire: `client.ts` marks the envelopes it builds
 * itself with a module-private Symbol, which `JSON.parse` can never produce — so
 * a self-hosted (BYO) or hostile backend that puts the client-only
 * AUTH_REFRESH_RATE_LIMITED code in a response body still yields
 * `synthesized: false`, and the dialog refuses to render its message verbatim
 * (see `tests/unit/dialog/publicShareMessages.test.ts`).
 *
 * Malformed shelf replies: what a reply can say about a shelf that is still open. `null` means 永久, so
 * an expiry that is missing or no number refuses the whole reply, and so does an unusable shelf in the
 * list: skipping it would hide a link that is still public. The picks and the mode are repaired, and a
 * repair never turns a shelf into one that shows every shared book. Rules: `docs/architecture.md` →
 * 伺服器回傳資料的檢查.
 */

// Pin DEFAULT_API_ENDPOINT (avoids import.meta.env dependence) while keeping
// every other real constant the client module imports.
vi.mock("@/constants", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/constants")>();
  return { ...actual, DEFAULT_API_ENDPOINT: "https://default.workers.dev" };
});

const MOCK_ENDPOINT = "https://test.workers.dev";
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
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.clearAllMocks();
    client = new ApiClient(MOCK_ENDPOINT);
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  describe("deletePublicShelf", () => {
    it("resolves on a bodyless 204 without attempting to parse a body", async () => {
      const fetchMock = vi.fn().mockResolvedValue(bodylessResponse(204));
      globalThis.fetch = fetchMock;

      await expect(
        client.deletePublicShelf(USER_ID, SHELF_ID),
      ).resolves.toBeUndefined();

      expect(fetchMock).toHaveBeenCalledWith(
        `${MOCK_ENDPOINT}/api/user/${USER_ID}/public-shelf/${SHELF_ID}`,
        expect.objectContaining({ method: "DELETE" }),
      );
    });

    it.each([{ status: 204, label: "No Content" }])(
      "treats a bodyless $status $label as a confirmed revocation",
      async ({ status }) => {
        globalThis.fetch = vi.fn().mockResolvedValue(bodylessResponse(status));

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
        globalThis.fetch = vi.fn().mockResolvedValue(bodylessResponse(status));

        const err = await captureRejection(
          client.deletePublicShelf(USER_ID, SHELF_ID),
        );

        expect(err).toBeInstanceOf(ApiError);
        expect(err).toMatchObject({ code: "NETWORK_ERROR" });
      },
    );

    it("throws an ApiError carrying code and retryAfter when the server refuses (429)", async () => {
      globalThis.fetch = vi.fn().mockResolvedValue(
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
        globalThis.fetch = vi
          .fn()
          .mockResolvedValue(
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
      globalThis.fetch = vi.fn().mockResolvedValue(bodylessResponse(500));

      const err = await captureRejection(
        client.deletePublicShelf(USER_ID, SHELF_ID),
      );

      expect(err).toBeInstanceOf(ApiError);
      expect(err).toMatchObject({ code: "NETWORK_ERROR" });
    });

    it("throws an ApiError when fetch itself rejects", async () => {
      globalThis.fetch = vi
        .fn()
        .mockRejectedValue(new Error("Failed to fetch"));

      const err = await captureRejection(
        client.deletePublicShelf(USER_ID, SHELF_ID),
      );

      expect(err).toBeInstanceOf(ApiError);
      expect(err).toMatchObject({ code: "NETWORK_ERROR" });
    });
  });

  describe("JSON-bearing public-shelf endpoints", () => {
    it("returns the payload of a successful list response", async () => {
      globalThis.fetch = vi
        .fn()
        .mockResolvedValue(jsonResponse({ data: { shelves: [SHELF] } }));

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
      globalThis.fetch = vi
        .fn()
        .mockResolvedValue(jsonResponse({ data: list }));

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
        const fetchMock = vi
          .fn()
          .mockResolvedValue(jsonResponse({ data: { shelf: SHELF } }));
        globalThis.fetch = fetchMock;
        const body: PickedBody = {
          title: "書櫃",
          expiresDays: null,
          selectionMode: "explicit",
          bookIds: ["b1", "b2"],
        };

        await send(client, body);

        const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
        expect(url).toBe(`${MOCK_ENDPOINT}/api/user/${USER_ID}/${path}`);
        expect(init.method).toBe(method);
        expect(JSON.parse(String(init.body))).toEqual(body);
      },
    );

    it("throws EMPTY_RESPONSE when a 200 envelope carries neither data nor error", async () => {
      globalThis.fetch = vi.fn().mockResolvedValue(jsonResponse({}));

      const err = await captureRejection(client.listPublicShelves(USER_ID));

      expect(err).toBeInstanceOf(ApiError);
      expect(err).toMatchObject({ code: "EMPTY_RESPONSE" });
    });

    it("returns the updated shelf on a successful update", async () => {
      const updated = { ...SHELF, title: "新標題" };
      globalThis.fetch = vi
        .fn()
        .mockResolvedValue(jsonResponse({ data: { shelf: updated } }));

      await expect(
        client.updatePublicShelf(USER_ID, SHELF_ID, { title: "新標題" }),
      ).resolves.toEqual({ shelf: updated });
    });

    it("throws an ApiError with retryAfter when an update is rate-limited", async () => {
      globalThis.fetch = vi.fn().mockResolvedValue(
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
      globalThis.fetch = vi.fn().mockResolvedValue(
        jsonResponse(
          {
            error: { code: "MAX_SHELVES_REACHED", message: "limit reached" },
          },
          409,
        ),
      );

      const err = await captureRejection(
        client.createPublicShelf(USER_ID, { title: "書櫃", expiresDays: 30 }),
      );

      expect(err).toMatchObject({ code: "MAX_SHELVES_REACHED" });
    });

    // An unusable `retryAfter` is dropped, never rendered as「NaN 秒」/「-1 秒」.
    // See the file header.
    describe("retryAfter validation at the envelope boundary", () => {
      async function rejectWithRetryAfter(retryAfter: unknown) {
        globalThis.fetch = vi.fn().mockResolvedValue(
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

    // Provenance cannot cross the wire: a server-sent code stays
    // `synthesized: false`. See the file header.
    it("never marks a server-sent AUTH_REFRESH_RATE_LIMITED envelope as client-synthesized", async () => {
      globalThis.fetch = vi.fn().mockResolvedValue(
        jsonResponse(
          {
            error: {
              code: AUTH_REFRESH_RATE_LIMITED,
              message: "任意惡意文案",
            },
          },
          429,
        ),
      );

      const err = await captureRejection(
        client.updatePublicShelf(USER_ID, SHELF_ID, { title: "新標題" }),
      );

      expect(err).toBeInstanceOf(ApiError);
      expect(err).toMatchObject({
        code: AUTH_REFRESH_RATE_LIMITED,
        synthesized: false,
      });
    });

    it("throws an ApiError preserving the code when a token reset is refused", async () => {
      globalThis.fetch = vi
        .fn()
        .mockResolvedValue(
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
      globalThis.fetch = vi.fn().mockResolvedValue(jsonResponse(wire));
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
});
