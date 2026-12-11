import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  clearPushMarker,
  readPushMarker,
  writePushMarker,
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
 * on THIS device, stored per user under `moo:{userId}:pushEndpoint`. Anything
 * unreadable counts as no marker, so a corrupt value can never read as "on". A
 * logout removes it with the user's other keys (`removeUserKeys`).
 */

const USER = "a".repeat(64);
const OTHER = "b".repeat(64);
const KEY = namespacedKey(USER, "pushEndpoint");

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("pushMarker", () => {
  it("round-trips a marker under the user's namespaced key", () => {
    writePushMarker(USER, "https://push.example/a", 1234);

    expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual({
      endpoint: "https://push.example/a",
      at: 1234,
    });
    expect(readPushMarker(USER)).toEqual({
      endpoint: "https://push.example/a",
      at: 1234,
    });
    expect(readPushMarker(OTHER)).toBeNull();
  });

  it("stamps the current time by default", () => {
    vi.useFakeTimers({ now: 1_700_000_000_000 });

    writePushMarker(USER, "https://push.example/a");

    expect(readPushMarker(USER)?.at).toBe(1_700_000_000_000);
  });

  it("returns null when nothing is stored", () => {
    expect(readPushMarker(USER)).toBeNull();
  });

  it.each([
    ["not JSON", "{oops"],
    ["a JSON string", '"https://push.example/a"'],
    ["null", "null"],
    ["an empty endpoint", '{"endpoint":"","at":1}'],
    ["a numeric endpoint", '{"endpoint":5,"at":1}'],
    ["a missing at", '{"endpoint":"https://push.example/a"}'],
    ["a string at", '{"endpoint":"https://push.example/a","at":"1"}'],
    ["a null at (from NaN)", '{"endpoint":"https://push.example/a","at":null}'],
  ])("treats %s as no marker", (_label, raw) => {
    localStorage.setItem(KEY, raw);

    expect(readPushMarker(USER)).toBeNull();
  });

  it("treats a throwing storage read as no marker", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });

    expect(readPushMarker(USER)).toBeNull();
  });

  it("throws when storage refuses the write", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("quota");
    });

    expect(() => writePushMarker(USER, "https://push.example/a")).toThrow(
      "quota",
    );
  });

  it("clears only this user's marker", () => {
    writePushMarker(USER, "https://push.example/a", 1);
    writePushMarker(OTHER, "https://push.example/b", 2);

    clearPushMarker(USER);

    expect(readPushMarker(USER)).toBeNull();
    expect(readPushMarker(OTHER)).toEqual({
      endpoint: "https://push.example/b",
      at: 2,
    });
  });

  it.each([
    ["clearStorage", clearStorage],
    ["forceClearStorage", forceClearStorage],
    ["clearSessionForInvite", clearSessionForInvite],
  ])("%s removes the logged-in user's marker", (_label, clear) => {
    localStorage.setItem(USER_ID_KEY, USER);
    writePushMarker(USER, "https://push.example/a", 1);
    expect(localStorage.getItem(KEY)).not.toBeNull();

    clear();

    expect(localStorage.getItem(KEY)).toBeNull();
  });
});
