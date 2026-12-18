import { describe, it, expect, vi } from "vitest";
import { bindHttpVerbs, type RequestFn } from "@/api/httpVerbs";

/**
 * bindHttpVerbs (PWA): the five verbs `ApiClient` sends every request through.
 * Each passes the path to the bound `request` untouched, with the method and a
 * JSON body (none when the body is absent), and returns its envelope as is. A
 * plain GET calls `request(path)` with that one argument; a GET's options (e.g.
 * `{ fresh: true }`) go third, after an absent init.
 */

function setup() {
  const envelope = { data: { ok: 1 } };
  const request = vi.fn(() => Promise.resolve(envelope));
  return {
    http: bindHttpVerbs(request as unknown as RequestFn),
    request,
    envelope,
  };
}

describe("bindHttpVerbs", () => {
  it("sends a GET with no init and returns the envelope unchanged", async () => {
    const { http, request, envelope } = setup();

    await expect(http.get("/api/x")).resolves.toBe(envelope);
    expect(request).toHaveBeenCalledWith("/api/x");
    expect(request.mock.calls[0]).toHaveLength(1);
  });

  it("passes a GET's options through, with no init", async () => {
    const { http, request, envelope } = setup();

    await expect(http.get("/api/x", { fresh: true })).resolves.toBe(envelope);
    expect(request.mock.calls[0]).toEqual([
      "/api/x",
      undefined,
      { fresh: true },
    ]);
  });

  it.each([
    ["post", "POST"],
    ["put", "PUT"],
    ["del", "DELETE"],
    ["patch", "PATCH"],
  ] as const)("%s sends %s with a JSON body", async (verb, method) => {
    const { http, request, envelope } = setup();

    await expect(http[verb]("/api/y", { a: 1, b: "二" })).resolves.toBe(
      envelope,
    );
    expect(request).toHaveBeenCalledWith("/api/y", {
      method,
      body: JSON.stringify({ a: 1, b: "二" }),
    });
  });

  it.each([
    ["post", undefined],
    ["put", null],
    ["del", undefined],
    ["patch", null],
  ] as const)("%s sends no body when given %s", async (verb, body) => {
    const { http, request } = setup();

    await http[verb]("/api/z", body);
    expect(request.mock.calls[0]).toEqual([
      "/api/z",
      { method: expect.any(String), body: undefined },
    ]);
  });

  it("still sends a falsy but present body", async () => {
    const { http, request } = setup();

    await http.post("/api/z", 0);
    expect(request).toHaveBeenCalledWith("/api/z", {
      method: "POST",
      body: "0",
    });
  });
});
