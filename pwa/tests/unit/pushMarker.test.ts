import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  clearPushMarker,
  isStoredPushMarker,
  readPushMarker,
  writePushMarker,
  type PushMarker,
} from "@/utils/pushMarker";
import {
  clearSessionForInvite,
  clearStorage,
  forceClearStorage,
  namespacedKey,
  USER_ID_KEY,
} from "@/hooks/authStorage";

/**
 * pushMarker (PWA): the local mark that THIS user turned borrow notifications on
 * on THIS device for ONE API server, stored per user under
 * `moo:{userId}:pushEndpoint` as `{ endpoint, at, server }`. Anything unreadable
 * counts as no marker, so a corrupt value can never read as "on". A read names
 * the server it asks for: a marker written for another server, or an older
 * marker without a `server` field, reads as none (the same email on another
 * server has the same userId, so the key alone cannot tell them apart). An
 * optional `tokenTag` names the login it was registered with: written only when
 * given, and left out on read when missing or not a string, the marker staying
 * valid (the resync then registers once more).
 * `isStoredPushMarker` is true only while the stored marker is exactly the one
 * given (server, endpoint and time). `clearPushMarker` drops whatever is stored,
 * whichever server it names. A logout removes it with the user's other keys
 * (`removeUserKeys`).
 */

const USER = "a".repeat(64);
const OTHER = "b".repeat(64);
const KEY = namespacedKey(USER, "pushEndpoint");
const SERVER = "https://api.example.com";
const OTHER_SERVER = "https://api-b.example.com";
const ENDPOINT = "https://push.example/a";

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("pushMarker", () => {
  it("round-trips a marker under the user's namespaced key, naming its server", () => {
    const written = writePushMarker(USER, SERVER, ENDPOINT, 1234);

    const expected = { endpoint: ENDPOINT, at: 1234, server: SERVER };
    expect(written).toEqual(expected);
    expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual(expected);
    expect(readPushMarker(USER, SERVER)).toEqual(expected);
    expect(readPushMarker(OTHER, SERVER)).toBeNull();
  });

  it("reads another server's marker as none, and leaves it stored", () => {
    writePushMarker(USER, OTHER_SERVER, ENDPOINT, 1);

    expect(readPushMarker(USER, SERVER)).toBeNull();
    expect(readPushMarker(USER, OTHER_SERVER)?.endpoint).toBe(ENDPOINT);
    expect(localStorage.getItem(KEY)).not.toBeNull();
  });

  it("stamps the current time by default", () => {
    vi.useFakeTimers({ now: 1_700_000_000_000 });

    const written = writePushMarker(USER, SERVER, ENDPOINT);

    expect(written.at).toBe(1_700_000_000_000);
    expect(readPushMarker(USER, SERVER)?.at).toBe(1_700_000_000_000);
  });

  it("returns null when nothing is stored", () => {
    expect(readPushMarker(USER, SERVER)).toBeNull();
  });

  it.each([
    ["not JSON", "{oops"],
    ["a JSON string", '"https://push.example/a"'],
    ["null", "null"],
    ["an empty endpoint", `{"endpoint":"","at":1,"server":"${SERVER}"}`],
    ["a numeric endpoint", `{"endpoint":5,"at":1,"server":"${SERVER}"}`],
    ["a missing at", `{"endpoint":"${ENDPOINT}","server":"${SERVER}"}`],
    ["a string at", `{"endpoint":"${ENDPOINT}","at":"1","server":"${SERVER}"}`],
    [
      "a null at (from NaN)",
      `{"endpoint":"${ENDPOINT}","at":null,"server":"${SERVER}"}`,
    ],
    ["a missing server (older format)", `{"endpoint":"${ENDPOINT}","at":1}`],
    ["a numeric server", `{"endpoint":"${ENDPOINT}","at":1,"server":5}`],
    ["a null server", `{"endpoint":"${ENDPOINT}","at":1,"server":null}`],
    ["an empty server", `{"endpoint":"${ENDPOINT}","at":1,"server":""}`],
    [
      "another server",
      `{"endpoint":"${ENDPOINT}","at":1,"server":"${OTHER_SERVER}"}`,
    ],
  ])("treats %s as no marker", (_label, raw) => {
    localStorage.setItem(KEY, raw);

    expect(readPushMarker(USER, SERVER)).toBeNull();
  });

  it("control: the same shape naming this server reads back", () => {
    localStorage.setItem(
      KEY,
      `{"endpoint":"${ENDPOINT}","at":1,"server":"${SERVER}"}`,
    );

    expect(readPushMarker(USER, SERVER)).toEqual({
      endpoint: ENDPOINT,
      at: 1,
      server: SERVER,
    });
  });

  it("round-trips a tokenTag when one is given", () => {
    const written = writePushMarker(USER, SERVER, ENDPOINT, 1234, "tag");

    const expected = {
      endpoint: ENDPOINT,
      at: 1234,
      server: SERVER,
      tokenTag: "tag",
    };
    expect(written).toEqual(expected);
    expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual(expected);
    expect(readPushMarker(USER, SERVER)).toEqual(expected);
  });

  it("writes and reads no tokenTag key when none is given", () => {
    const written = writePushMarker(USER, SERVER, ENDPOINT, 1234);

    expect(written).not.toHaveProperty("tokenTag");
    expect(localStorage.getItem(KEY)).not.toContain("tokenTag");
    expect(readPushMarker(USER, SERVER)).not.toHaveProperty("tokenTag");
  });

  it.each<[string, unknown]>([
    ["a number", 5],
    ["null", null],
    ["a boolean", true],
    ["an object", { tag: "tag" }],
    ["an array", ["tag"]],
  ])(
    "leaves out a tokenTag that is %s, the marker still valid",
    (_l, tokenTag) => {
      const marker = { endpoint: ENDPOINT, at: 1, server: SERVER };
      localStorage.setItem(KEY, JSON.stringify({ ...marker, tokenTag }));

      const read = readPushMarker(USER, SERVER);

      expect(read).toEqual(marker);
      expect(read).not.toHaveProperty("tokenTag");
    },
  );

  it("treats a throwing storage read as no marker", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });

    expect(readPushMarker(USER, SERVER)).toBeNull();
  });

  it("throws when storage refuses the write", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("quota");
    });

    expect(() => writePushMarker(USER, SERVER, ENDPOINT)).toThrow("quota");
  });

  it("clears only this user's marker", () => {
    writePushMarker(USER, SERVER, ENDPOINT, 1);
    writePushMarker(OTHER, SERVER, "https://push.example/b", 2);

    clearPushMarker(USER);

    expect(readPushMarker(USER, SERVER)).toBeNull();
    expect(readPushMarker(OTHER, SERVER)).toEqual({
      endpoint: "https://push.example/b",
      at: 2,
      server: SERVER,
    });
  });

  it("clears the user's marker whichever server it names", () => {
    writePushMarker(USER, OTHER_SERVER, ENDPOINT, 1);

    clearPushMarker(USER);

    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it.each([
    ["clearStorage", clearStorage],
    ["forceClearStorage", forceClearStorage],
    ["clearSessionForInvite", clearSessionForInvite],
  ])("%s removes the logged-in user's marker", (_label, clear) => {
    localStorage.setItem(USER_ID_KEY, USER);
    writePushMarker(USER, SERVER, ENDPOINT, 1);
    expect(localStorage.getItem(KEY)).not.toBeNull();

    clear();

    expect(localStorage.getItem(KEY)).toBeNull();
  });
});

describe("isStoredPushMarker", () => {
  const MINE: PushMarker = { endpoint: ENDPOINT, at: 5, server: SERVER };

  it("is true while the stored marker is exactly the one given", () => {
    const written = writePushMarker(USER, SERVER, ENDPOINT, 5);

    expect(isStoredPushMarker(USER, written)).toBe(true);
    expect(isStoredPushMarker(USER, { ...MINE })).toBe(true);
  });

  it.each<[string, () => void]>([
    ["nothing is stored", () => {}],
    [
      "the endpoint differs",
      () => writePushMarker(USER, SERVER, "https://push.example/new", 5),
    ],
    ["the time differs", () => writePushMarker(USER, SERVER, ENDPOINT, 6)],
    [
      "the server differs",
      () => writePushMarker(USER, OTHER_SERVER, ENDPOINT, 5),
    ],
    ["it is another user's", () => writePushMarker(OTHER, SERVER, ENDPOINT, 5)],
    [
      "the stored one is an older format",
      () => localStorage.setItem(KEY, `{"endpoint":"${ENDPOINT}","at":5}`),
    ],
  ])("is false when %s", (_label, store) => {
    store();

    expect(isStoredPushMarker(USER, MINE)).toBe(false);
  });
});
