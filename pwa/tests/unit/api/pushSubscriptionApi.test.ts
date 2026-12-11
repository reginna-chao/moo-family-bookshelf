import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { ApiClient, ApiError } from "@/api/client";
import { makeVapidKey } from "../../helpers/fakePush";

/**
 * ApiClient.push (PWA, `pushSubscriptionApi`): the three borrow-notification
 * requests, driven through the real client against a stubbed `fetch` so the
 * wiring (`this.http`), the bearer token and the envelope handling are all real.
 *
 * getConfig: a server with no notifications set up answers 404
 * `PUSH_NOT_CONFIGURED`; a self-hosted Worker older than the feature answers 404
 * `NOT_FOUND`. Both mean "no switch" and resolve null. Any other error envelope
 * throws the `ApiError` `unwrap` builds (so the hook can show 無法讀取通知設定).
 * A reply whose `vapidPublicKey` is not a base64url string of at most 128
 * characters is not a key the browser can subscribe with: null, with ONE
 * `[pushSubscriptionApi]` warning.
 *
 * register / remove are bodyless successes (`unwrapVoid`): no `data` is fine,
 * an error envelope throws. A malformed userId rejects before any request.
 */

const mockFetch = vi.fn();

const ENDPOINT = "https://api.example.com";
const USER_ID = "a".repeat(64);
const KEY = makeVapidKey(7);
const WIRE = {
  endpoint: "https://fcm.googleapis.com/fcm/send/abc",
  keys: { p256dh: "p-key", auth: "a-key" },
};

function jsonResponse(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
  };
}

function errorResponse(status: number, code: string, retryAfter?: number) {
  return jsonResponse(
    { error: { code, message: "nope", ...(retryAfter ? { retryAfter } : {}) } },
    status,
  );
}

describe("ApiClient.push", () => {
  let client: ApiClient;

  beforeEach(() => {
    vi.stubGlobal("fetch", mockFetch);
    mockFetch.mockReset();
    client = new ApiClient(ENDPOINT);
    client.setAuthToken("tok");
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe("getConfig", () => {
    it("GETs the user's push path with the token and returns the key", async () => {
      mockFetch.mockResolvedValueOnce(
        jsonResponse({ data: { vapidPublicKey: KEY } }),
      );

      await expect(client.push.getConfig(USER_ID)).resolves.toEqual({
        vapidPublicKey: KEY,
      });
      const [url, init] = mockFetch.mock.calls[0];
      expect(url).toBe(`${ENDPOINT}/api/user/${USER_ID}/push`);
      expect(init.method).toBeUndefined();
      expect(init.headers.Authorization).toBe("Bearer tok");
    });

    it.each(["PUSH_NOT_CONFIGURED", "NOT_FOUND"])(
      "resolves null on 404 %s without warning",
      async (code) => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        mockFetch.mockResolvedValueOnce(errorResponse(404, code));

        await expect(client.push.getConfig(USER_ID)).resolves.toBeNull();
        expect(warn).not.toHaveBeenCalled();
      },
    );

    it.each([
      ["403 FORBIDDEN", 403, "FORBIDDEN"],
      ["404 USER_NOT_FOUND", 404, "USER_NOT_FOUND"],
      ["500 INTERNAL_ERROR", 500, "INTERNAL_ERROR"],
    ])("throws an ApiError on %s", async (_label, status, code) => {
      mockFetch.mockResolvedValueOnce(errorResponse(status, code));

      const err = await client.push.getConfig(USER_ID).catch((e) => e);
      expect(err).toBeInstanceOf(ApiError);
      expect((err as ApiError).code).toBe(code);
    });

    it("throws a NETWORK_ERROR ApiError when fetch rejects", async () => {
      mockFetch.mockRejectedValueOnce(new Error("offline"));

      const err = await client.push.getConfig(USER_ID).catch((e) => e);
      expect(err).toBeInstanceOf(ApiError);
      expect((err as ApiError).code).toBe("NETWORK_ERROR");
    });

    it("throws EMPTY_RESPONSE when a success carries no data", async () => {
      mockFetch.mockResolvedValueOnce(jsonResponse({}));

      const err = await client.push.getConfig(USER_ID).catch((e) => e);
      expect((err as ApiError).code).toBe("EMPTY_RESPONSE");
    });

    it("accepts a base64url key of exactly 128 characters", async () => {
      const key = "A-_b".repeat(32);
      mockFetch.mockResolvedValueOnce(
        jsonResponse({ data: { vapidPublicKey: key } }),
      );

      await expect(client.push.getConfig(USER_ID)).resolves.toEqual({
        vapidPublicKey: key,
      });
    });

    it.each([
      ["a 129-character key", { vapidPublicKey: "A".repeat(129) }],
      ["a key with base64 padding", { vapidPublicKey: `${KEY}=` }],
      ["a key with '+' or '/'", { vapidPublicKey: "ab+c/d" }],
      ["an empty key", { vapidPublicKey: "" }],
      ["a numeric key", { vapidPublicKey: 42 }],
      ["no key field", { other: KEY }],
      ["a null payload", null],
      ["a string payload", KEY],
    ])("resolves null with one warning for %s", async (_label, data) => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      mockFetch.mockResolvedValueOnce(jsonResponse({ data }));

      await expect(client.push.getConfig(USER_ID)).resolves.toBeNull();
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0][0])).toContain("[pushSubscriptionApi]");
    });
  });

  describe("register", () => {
    it("PUTs the wire subscription and resolves on a bodyless success", async () => {
      mockFetch.mockResolvedValueOnce(jsonResponse({}, 200));

      await expect(
        client.push.register(USER_ID, WIRE),
      ).resolves.toBeUndefined();
      const [url, init] = mockFetch.mock.calls[0];
      expect(url).toBe(`${ENDPOINT}/api/user/${USER_ID}/push`);
      expect(init.method).toBe("PUT");
      expect(JSON.parse(init.body)).toEqual(WIRE);
      expect(init.headers.Authorization).toBe("Bearer tok");
    });

    it("throws the ApiError of a 429, keeping retryAfter", async () => {
      mockFetch.mockResolvedValueOnce(errorResponse(429, "RATE_LIMITED", 90));

      const err = await client.push.register(USER_ID, WIRE).catch((e) => e);
      expect(err).toBeInstanceOf(ApiError);
      expect((err as ApiError).code).toBe("RATE_LIMITED");
      expect((err as ApiError).retryAfter).toBe(90);
    });
  });

  describe("remove", () => {
    it("POSTs the endpoint in the body of /push/remove", async () => {
      mockFetch.mockResolvedValueOnce(jsonResponse({ data: { removed: 1 } }));

      await expect(
        client.push.remove(USER_ID, WIRE.endpoint),
      ).resolves.toBeUndefined();
      const [url, init] = mockFetch.mock.calls[0];
      expect(url).toBe(`${ENDPOINT}/api/user/${USER_ID}/push/remove`);
      expect(init.method).toBe("POST");
      expect(JSON.parse(init.body)).toEqual({ endpoint: WIRE.endpoint });
    });

    it("throws the ApiError of an error envelope", async () => {
      mockFetch.mockResolvedValueOnce(errorResponse(403, "FORBIDDEN"));

      const err = await client.push
        .remove(USER_ID, WIRE.endpoint)
        .catch((e) => e);
      expect(err).toBeInstanceOf(ApiError);
      expect((err as ApiError).code).toBe("FORBIDDEN");
    });
  });

  it.each([
    ["getConfig", (id: string) => client.push.getConfig(id)],
    ["register", (id: string) => client.push.register(id, WIRE)],
    ["remove", (id: string) => client.push.remove(id, WIRE.endpoint)],
  ])("%s rejects a malformed userId before any request", async (_n, call) => {
    await expect(call("../user")).rejects.toThrow();
    await expect(call("A".repeat(64))).rejects.toThrow();
    expect(mockFetch).not.toHaveBeenCalled();
  });
});
