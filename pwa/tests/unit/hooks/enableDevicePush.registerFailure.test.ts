import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { ApiClient, ApiError } from "@/api/client";
import { namespacedKey, USER_ID_KEY } from "@/hooks/authStorage";
import { enableDevicePush } from "@/hooks/enableDevicePush";
import { ENABLE_FAILED } from "@/utils/borrowNotificationMessages";
import { hasPushRegistrations } from "@/utils/pendingPushRegistration";
import { readPushMarker, writePushMarker } from "@/utils/pushMarker";
import {
  installFakePush,
  makeSubscription,
  makeVapidKey,
  type FakePush,
  type FakeSubscription,
} from "../../helpers/fakePush";

/**
 * enableDevicePush (PWA): a failed registration undoes only its own work.
 *
 * The marker is written before the PUT and names this server. When the PUT fails, the marker is
 * cleared and the new subscription unsubscribed ONLY while the session still matches
 * (`sessionMatches`) and the stored marker is still exactly the one this call wrote (server,
 * endpoint and time) — the clear runs before the unsubscribe. A newer marker written while the PUT
 * was pending (a newer enable in another tab with a new time or a new endpoint, or an enable for
 * another server) means the device's subscription is that enable's now, and Chrome's
 * `unsubscribe()` cancels the registration's CURRENT subscription, so nothing is touched. A session
 * change during the PUT touches nothing either. Whatever happens, the outcome is off with the
 * failure copy.
 *
 * When no marker could be written at all (storage refused it, or the subscription has no wire form)
 * the new subscription is still unsubscribed, but a marker stored before this call is left alone.
 *
 * Every held PUT is settled in `afterEach` at the latest, because a running registration is tracked
 * per account for the whole tab. What a resync or a disable does with a running enable is in
 * pushRegistrationOrder.test.ts.
 */

const USER = "a".repeat(64);
const OTHER_USER = "b".repeat(64);
const KEY = makeVapidKey(1);
const HOST_B = "https://api-b.example.com";
const FRESH = "https://push.example/fresh";
const MARKER_KEY = namespacedKey(USER, "pushEndpoint");

let fake: FakePush | null = null;
const getConfig = vi.fn();
const register = vi.fn();
const remove = vi.fn();
const apiClient = {
  push: { getConfig, register, remove },
  // No apiHost is stored, so the session is on the default server (`sessionMatches`).
  getEndpoint: () => new ApiClient().getEndpoint(),
} as unknown as ApiClient;
const SERVER = apiClient.getEndpoint();
const SERVER_B = new ApiClient(HOST_B).getEndpoint();
const FAILED = { status: "off", error: ENABLE_FAILED };
const settlers: (() => void)[] = [];

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem(USER_ID_KEY, USER);
  register.mockReset();
});

afterEach(async () => {
  for (const settle of settlers.splice(0)) settle();
  await vi.waitFor(() => expect(hasPushRegistrations(USER)).toBe(false));
  fake?.uninstall();
  fake = null;
  localStorage.clear();
  vi.restoreAllMocks();
});

/** No subscription on the device; `subscribe` delivers `fresh` (outside the fake's tracking). */
function freshOnSubscribe(): FakeSubscription {
  fake = installFakePush();
  const fresh = makeSubscription(FRESH, KEY);
  fake.pushManager.subscribe.mockResolvedValueOnce(fresh);
  return fresh;
}

/** Start an enable whose PUT is held; `fail` rejects it. */
async function registerPending() {
  let fail!: (e: Error) => void;
  register.mockReturnValueOnce(new Promise((_r, reject) => (fail = reject)));
  const failPut = () => fail(new ApiError("INTERNAL_ERROR", "boom"));
  settlers.push(failPut);
  const work = enableDevicePush(apiClient, USER, KEY);
  await vi.waitFor(() => expect(register).toHaveBeenCalledTimes(1));
  return { work, fail: failPut };
}

describe("enableDevicePush when the registration fails", () => {
  it("with its own marker still stored, clears it first and then unsubscribes", async () => {
    const fresh = freshOnSubscribe();
    let markerAtUnsubscribe: string | null = "unread";
    fresh.unsubscribe.mockImplementation(async () => {
      markerAtUnsubscribe = localStorage.getItem(MARKER_KEY);
      return true;
    });
    const { work, fail } = await registerPending();
    expect(readPushMarker(USER, SERVER)?.endpoint).toBe(FRESH);

    fail();

    await expect(work).resolves.toEqual(FAILED);
    expect(fresh.unsubscribe).toHaveBeenCalledTimes(1);
    expect(markerAtUnsubscribe).toBeNull();
    expect(localStorage.getItem(MARKER_KEY)).toBeNull();
  });

  it.each<[string, (at: number) => void]>([
    [
      "the same endpoint with a newer time",
      (at) => writePushMarker(USER, SERVER, FRESH, at + 1),
    ],
    [
      "a new endpoint",
      (at) => writePushMarker(USER, SERVER, "https://push.example/newer", at),
    ],
    [
      "another server's marker",
      (at) => writePushMarker(USER, SERVER_B, FRESH, at),
    ],
  ])(
    "leaves a newer marker (%s) and the device's subscription alone",
    async (_l, writeNewer) => {
      const fresh = freshOnSubscribe();
      const { work, fail } = await registerPending();
      writeNewer(readPushMarker(USER, SERVER)!.at);
      const newer = localStorage.getItem(MARKER_KEY);

      fail();

      await expect(work).resolves.toEqual(FAILED);
      expect(fresh.unsubscribe).not.toHaveBeenCalled();
      expect(localStorage.getItem(MARKER_KEY)).toBe(newer);
    },
  );

  it.each<[string, () => void]>([
    [
      "the same account signs in on server B",
      () => localStorage.setItem(namespacedKey(USER, "apiHost"), HOST_B),
    ],
    [
      "another account signs in",
      () => localStorage.setItem(USER_ID_KEY, OTHER_USER),
    ],
    ["the user logs out", () => localStorage.removeItem(USER_ID_KEY)],
  ])("touches nothing when %s during the PUT", async (_l, change) => {
    const fresh = freshOnSubscribe();
    const { work, fail } = await registerPending();
    const written = localStorage.getItem(MARKER_KEY);

    change();
    fail();

    await expect(work).resolves.toEqual(FAILED);
    expect(fresh.unsubscribe).not.toHaveBeenCalled();
    expect(localStorage.getItem(MARKER_KEY)).toBe(written);
  });

  describe("when no marker could be written", () => {
    it.each<[string, (fresh: FakeSubscription) => void]>([
      [
        "storage refuses the write",
        () => {
          const setItem = Storage.prototype.setItem;
          vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
            this: Storage,
            key: string,
            value: string,
          ) {
            if (key === MARKER_KEY) throw new Error("QuotaExceededError");
            setItem.call(this, key, value);
          });
        },
      ],
      [
        "the subscription has no keys",
        (fresh) => {
          fresh.toJSON = () => ({ endpoint: FRESH });
        },
      ],
    ])(
      "(%s) unsubscribes but keeps a marker stored earlier",
      async (_l, breakIt) => {
        writePushMarker(USER, SERVER_B, "https://push.example/b", 7);
        const earlier = localStorage.getItem(MARKER_KEY);
        const fresh = freshOnSubscribe();
        breakIt(fresh);

        await expect(enableDevicePush(apiClient, USER, KEY)).resolves.toEqual(
          FAILED,
        );

        expect(register).not.toHaveBeenCalled();
        expect(fresh.unsubscribe).toHaveBeenCalledTimes(1);
        expect(localStorage.getItem(MARKER_KEY)).toBe(earlier);
      },
    );
  });
});
