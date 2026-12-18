import { describe, it, expect, afterEach, vi } from "vitest";
import { sendWebPush } from "../../src/services/webPush/send";
import { fcmEndpoint, pushEntry } from "../helpers/push";

/**
 * One Web Push delivery (`services/webPush/send.ts`, RFC 8030 §5).
 *
 * The outcome drives the borrow-notify write-back: `gone` (404 / 410) prunes the
 * subscription, everything else that is not 2xx is `failed` and prunes nothing.
 * 401 / 403 sit on the `failed` side on purpose — they most likely mean this
 * server's own VAPID keys are wrong, and treating them as `gone` would delete
 * every subscription at once. A thrown fetch (network error, the 5-second
 * timeout's abort) is `failed` too and never rejects.
 *
 * The fetch is injected (`fetchFn`), so no global is stubbed here.
 */

const ENTRY = pushEntry(fcmEndpoint(1));
const BODY = new Uint8Array([1, 2, 3]);
const AUTHORIZATION = "vapid t=a.b.c, k=key";

function fetchAnswering(response: Response | Error) {
  return vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => {
    if (response instanceof Error) throw response;
    return response;
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("sendWebPush", () => {
  it("POSTs the body to the endpoint with the Web Push headers", async () => {
    const fetchFn = fetchAnswering(new Response(null, { status: 201 }));

    await sendWebPush(ENTRY, BODY, AUTHORIZATION, fetchFn as typeof fetch);

    expect(fetchFn).toHaveBeenCalledTimes(1);
    const [url, init] = fetchFn.mock.calls[0];
    expect(url).toBe(ENTRY.endpoint);
    expect(init?.method).toBe("POST");
    expect(init?.headers).toEqual({
      TTL: "86400",
      Urgency: "normal",
      "Content-Encoding": "aes128gcm",
      "Content-Type": "application/octet-stream",
      Authorization: AUTHORIZATION,
    });
    expect(init?.body).toBe(BODY);
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it("bounds the request with a 5-second timeout signal", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const fetchFn = fetchAnswering(new Response(null, { status: 201 }));

    await sendWebPush(ENTRY, BODY, AUTHORIZATION, fetchFn as typeof fetch);

    expect(timeout).toHaveBeenCalledWith(5000);
    expect(fetchFn.mock.calls[0][1]?.signal).toBe(
      timeout.mock.results[0].value,
    );
  });

  it("never follows a redirect, so the push-host allowlist cannot be bypassed", async () => {
    const fetchFn = fetchAnswering(new Response(null, { status: 201 }));

    await sendWebPush(ENTRY, BODY, AUTHORIZATION, fetchFn as typeof fetch);

    expect(fetchFn.mock.calls[0][1]).toMatchObject({
      method: "POST",
      redirect: "manual",
    });
  });

  it.each([301, 302, 307, 308])(
    "answers failed for a %i redirect without a second request",
    async (status) => {
      const fetchFn = fetchAnswering(
        new Response(null, {
          status,
          headers: { Location: "https://evil.example/" },
        }),
      );

      await expect(
        sendWebPush(ENTRY, BODY, AUTHORIZATION, fetchFn as typeof fetch),
      ).resolves.toBe("failed");
      expect(fetchFn).toHaveBeenCalledTimes(1);
    },
  );

  it("answers failed for an opaque redirect (status 0)", async () => {
    // A Response cannot be constructed with status 0; this stands in for a manual-mode opaqueredirect.
    const opaque = {
      type: "opaqueredirect",
      status: 0,
      body: null,
    } as unknown as Response;
    const fetchFn = fetchAnswering(opaque);

    await expect(
      sendWebPush(ENTRY, BODY, AUTHORIZATION, fetchFn as typeof fetch),
    ).resolves.toBe("failed");
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it.each([200, 201, 202, 204])("answers ok for %i", async (status) => {
    const fetchFn = fetchAnswering(new Response(null, { status }));

    await expect(
      sendWebPush(ENTRY, BODY, AUTHORIZATION, fetchFn as typeof fetch),
    ).resolves.toBe("ok");
  });

  it.each([404, 410])("answers gone for %i", async (status) => {
    const fetchFn = fetchAnswering(new Response(null, { status }));

    await expect(
      sendWebPush(ENTRY, BODY, AUTHORIZATION, fetchFn as typeof fetch),
    ).resolves.toBe("gone");
  });

  it.each([301, 400, 401, 403, 413, 429, 500, 503])(
    "answers failed (never gone) for %i",
    async (status) => {
      const fetchFn = fetchAnswering(new Response("busy", { status }));

      await expect(
        sendWebPush(ENTRY, BODY, AUTHORIZATION, fetchFn as typeof fetch),
      ).resolves.toBe("failed");
    },
  );

  it.each<{ label: string; error: Error }>([
    { label: "a network error", error: new TypeError("fetch failed") },
    {
      label: "the timeout abort",
      error: new DOMException("The operation timed out.", "TimeoutError"),
    },
  ])(
    "answers failed, without rejecting, when fetch throws $label",
    async ({ error }) => {
      const fetchFn = fetchAnswering(error);

      await expect(
        sendWebPush(ENTRY, BODY, AUTHORIZATION, fetchFn as typeof fetch),
      ).resolves.toBe("failed");
    },
  );

  it("still classifies the status when releasing the response body throws", async () => {
    const response = new Response("x", { status: 410 });
    vi.spyOn(response.body as ReadableStream, "cancel").mockRejectedValue(
      new Error("already released"),
    );
    const fetchFn = fetchAnswering(response);

    await expect(
      sendWebPush(ENTRY, BODY, AUTHORIZATION, fetchFn as typeof fetch),
    ).resolves.toBe("gone");
  });
});
