import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { ApiClient } from "@/api/client";
import { namespacedKey, USER_ID_KEY } from "@/hooks/authStorage";
import { sessionMatches, storedPushSession } from "@/hooks/pushSession";

/**
 * sessionMatches (PWA): whether the stored session is still `userId`'s on the server `apiClient`
 * talks to — the check every step of the 借閱通知 enable / disable runs before touching the device
 * or sending a request.
 *
 * True only when the stored userId is `userId` AND the stored API host resolves, through
 * `new ApiClient`, to `apiClient.getEndpoint()`: no stored host means the default server, and a
 * host spelled differently but canonicalising the same (case, trailing slash, default port) is the
 * same server. The same email signed in on another server has the SAME userId, so a stale tab still
 * bound to the old server must read false. A stored host the client refuses, a storage read that
 * throws, or a client whose endpoint cannot be read is false, never a throw.
 *
 * storedPushSession: the stored session itself — the stored userId and the server its stored host
 * resolves to (no host ⇒ the default server) — which enable reads to tell whether the session now
 * stored has marked a subscription. Null with no userId, a host the client refuses, or a storage
 * read that throws. Its server is the one `sessionMatches` compares, so a client on that server
 * matches and a client on any other does not.
 */

const USER = "a".repeat(64);
const OTHER = "b".repeat(64);
const HOST_A = "https://api-a.example.com";
const HOST_B = "https://api-b.example.com";
const HOST_KEY = namespacedKey(USER, "apiHost");

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

/** Store a session for `userId`, on `apiHost` when given (else the default server). */
function storeSession(userId: string, apiHost?: string): void {
  localStorage.setItem(USER_ID_KEY, userId);
  if (apiHost !== undefined) {
    localStorage.setItem(namespacedKey(userId, "apiHost"), apiHost);
  }
}

describe("sessionMatches", () => {
  it.each<[string, string | undefined, () => ApiClient]>([
    ["no host stored, default client", undefined, () => new ApiClient()],
    ["an empty stored host, default client", "", () => new ApiClient()],
    ["the same host", HOST_A, () => new ApiClient(HOST_A)],
    [
      "a stored host spelled differently but the same server",
      "https://API-A.Example.com:443/",
      () => new ApiClient(HOST_A),
    ],
    [
      "a client spelled differently but the same server",
      HOST_A,
      () => new ApiClient("https://Api-A.example.COM/"),
    ],
    [
      "the default server stored explicitly",
      new ApiClient().getEndpoint(),
      () => new ApiClient(),
    ],
  ])("is true for %s", (_label, stored, client) => {
    storeSession(USER, stored);

    expect(sessionMatches(USER, client())).toBe(true);
  });

  it.each<[string, () => void, () => ApiClient]>([
    [
      "the session is on another host than a default client (stale tab)",
      () => storeSession(USER, HOST_B),
      () => new ApiClient(),
    ],
    [
      "a client on a host the session no longer uses",
      () => storeSession(USER, HOST_B),
      () => new ApiClient(HOST_A),
    ],
    [
      "a host client while the session moved to the default server",
      () => storeSession(USER),
      () => new ApiClient(HOST_A),
    ],
    [
      "another account is signed in on the same server",
      () => storeSession(OTHER),
      () => new ApiClient(),
    ],
    ["no account is signed in", () => {}, () => new ApiClient()],
    [
      "the stored host is one the client refuses (plain HTTP on a public host)",
      () => storeSession(USER, "http://api-a.example.com"),
      () => new ApiClient(),
    ],
    [
      "the stored host carries credentials",
      () => storeSession(USER, "https://api-a.example.com@evil.example"),
      () => new ApiClient("https://evil.example"),
    ],
  ])("is false when %s", (_label, arrange, client) => {
    arrange();

    expect(sessionMatches(USER, client())).toBe(false);
  });

  it("keeps the stored host it read untouched", () => {
    storeSession(USER, "https://API-A.Example.com/");

    sessionMatches(USER, new ApiClient(HOST_A));

    expect(localStorage.getItem(HOST_KEY)).toBe("https://API-A.Example.com/");
  });

  it("is false, without throwing, when reading storage throws", () => {
    storeSession(USER);
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("SecurityError");
    });

    expect(() => sessionMatches(USER, new ApiClient())).not.toThrow();
    expect(sessionMatches(USER, new ApiClient())).toBe(false);
  });

  it("is false, without throwing, when only the host read throws", () => {
    storeSession(USER, HOST_A);
    const realGetItem = Storage.prototype.getItem;
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (
      this: Storage,
      key: string,
    ) {
      if (key === HOST_KEY) throw new Error("SecurityError");
      return realGetItem.call(this, key);
    });

    expect(sessionMatches(USER, new ApiClient(HOST_A))).toBe(false);
  });

  it("is false, without throwing, for a client whose endpoint cannot be read", () => {
    storeSession(USER);
    const noEndpoint = { push: {} } as unknown as ApiClient;

    expect(sessionMatches(USER, noEndpoint)).toBe(false);
  });
});

describe("storedPushSession", () => {
  it.each<[string, string | undefined, string]>([
    [
      "no host stored: the default server",
      undefined,
      new ApiClient().getEndpoint(),
    ],
    [
      "an empty stored host: the default server",
      "",
      new ApiClient().getEndpoint(),
    ],
    ["a stored host", HOST_A, new ApiClient(HOST_A).getEndpoint()],
    [
      "a stored host spelled differently: its canonical endpoint",
      "https://API-A.Example.com:443/",
      new ApiClient(HOST_A).getEndpoint(),
    ],
  ])("names the stored userId and %s", (_label, stored, server) => {
    storeSession(USER, stored);

    expect(storedPushSession()).toEqual({ userId: USER, server });
  });

  it("reads the host stored under the signed-in account, not another's", () => {
    storeSession(OTHER);
    localStorage.setItem(HOST_KEY, HOST_B);

    expect(storedPushSession()).toEqual({
      userId: OTHER,
      server: new ApiClient().getEndpoint(),
    });
  });

  it.each<[string, () => void]>([
    ["no account is signed in", () => {}],
    ["an empty userId is stored", () => localStorage.setItem(USER_ID_KEY, "")],
    [
      "the stored host is one the client refuses",
      () => storeSession(USER, "http://api-a.example.com"),
    ],
    [
      "the stored host carries credentials",
      () => storeSession(USER, "https://api-a.example.com@evil.example"),
    ],
  ])("is null when %s", (_label, arrange) => {
    arrange();

    expect(storedPushSession()).toBeNull();
  });

  it("is null, without throwing, when reading storage throws", () => {
    storeSession(USER, HOST_A);
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("SecurityError");
    });

    expect(() => storedPushSession()).not.toThrow();
    expect(storedPushSession()).toBeNull();
  });

  it.each<[string, string | undefined]>([
    ["no host", undefined],
    ["host A", HOST_A],
    ["host B", HOST_B],
    ["a refused host", "http://api-a.example.com"],
  ])(
    "with %s stored, sessionMatches holds exactly for a client on its server",
    (_label, stored) => {
      storeSession(USER, stored);
      const session = storedPushSession();

      for (const client of [
        new ApiClient(),
        new ApiClient(HOST_A),
        new ApiClient(HOST_B),
      ]) {
        expect(sessionMatches(USER, client)).toBe(
          session?.server === client.getEndpoint(),
        );
      }
    },
  );
});
