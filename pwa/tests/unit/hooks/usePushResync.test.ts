import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { ApiClient } from "@/api/client";
import { namespacedKey, USER_ID_KEY } from "@/hooks/authStorage";
import { usePushResync } from "@/hooks/usePushResync";
import {
  clearPushMarker,
  readPushMarker,
  writePushMarker,
} from "@/utils/pushMarker";
import {
  installFakePush,
  makeSubscription,
  makeVapidKey,
  type FakePush,
  type FakeSubscription,
} from "../../helpers/fakePush";

/**
 * usePushResync (PWA): on every session start and every change of login, keeps this
 * device's borrow-notification subscription in step with the server. The rules, in order:
 *  1. no userId, no authToken, or push unsupported → nothing at all (without a
 *     token the PUT would 401 into a recovery join);
 *  2. permission not granted → drop the marker;
 *  3. no device subscription → drop the marker;
 *  4. a subscription without this user's marker → unsubscribe it, never register
 *     (only the switch's `enable` may opt a user in; it may be another account's);
 *  5. marked: read the server key — null → stop; a mark changed while the key is
 *     read (a disable cleared it, or an enable rewrote it: new endpoint, or the
 *     same endpoint at a new time) → nothing, neither register nor unsubscribe, the
 *     mark left as that step wrote it; another key → unsubscribe and drop the
 *     marker; else register again when the endpoint changed, the mark is 7+ days
 *     old or the mark's `tokenTag` is not the current login's (missing included),
 *     and refresh the mark — only while the stored mark is still exactly the
 *     one read before the PUT: a disable or an enable during the PUT keeps it.
 *     The PUT goes out only once this user's registrations still running in this
 *     tab have settled, since the server keeps the login of the last one. That
 *     wait, its 10 s limit, the checks after it and what the server ends up
 *     holding are in pushRegistrationOrder.test.ts; here, only that the A → B
 *     login change sends B's PUT after A's, and (everywhere else) that nothing
 *     running means no wait.
 * Why the login counts (#514): the server stops sending to a subscription once the
 * login that registered it is revoked, so a new login must register it again at once.
 * A tag is the first 16 characters of the auth token, so "tok" is its own tag. The
 * "registers again when" rows seed that tag, so only the endpoint or the age triggers them.
 * Results landing after unmount are ignored (`cancelled`). A register a case holds
 * (`holdRegister`) is settled in `afterEach` at the latest, or the next case's
 * resync would wait for it. Every marker here
 * names the client's server and the session is left alone; markers for another
 * server and session changes are in usePushResync.otherServer.test.ts.
 */

const USER = "a".repeat(64);
const KEY_A = makeVapidKey(1);
const KEY_B = makeVapidKey(2);
const DAY = 24 * 60 * 60 * 1000;
const ENDPOINT = "https://push.example/a";
/** The login every render uses by default; shorter than a tag, so its tag is itself. */
const TOKEN = "tok";
const MARKER_KEY = namespacedKey(USER, "pushEndpoint");

let fake: FakePush | null = null;
const settlers: (() => void)[] = [];
const getConfig = vi.fn();
const register = vi.fn();
const apiClient = {
  push: { getConfig, register, remove: vi.fn() },
  // No apiHost is stored, so the session is on the default server (`sessionMatches`).
  getEndpoint: () => new ApiClient().getEndpoint(),
} as unknown as ApiClient;
const SERVER = apiClient.getEndpoint();

beforeEach(() => {
  localStorage.clear();
  // The resync re-checks that the stored session is still USER's on this server.
  localStorage.setItem(USER_ID_KEY, USER);
  getConfig.mockReset().mockResolvedValue({ vapidPublicKey: KEY_A });
  register.mockReset().mockResolvedValue(undefined);
});

afterEach(async () => {
  for (const answer of settlers.splice(0)) answer();
  await settle();
  fake?.uninstall();
  fake = null;
  localStorage.clear();
  vi.restoreAllMocks();
});

function subscribed(key = KEY_A): FakeSubscription {
  const sub = makeSubscription(ENDPOINT, key);
  fake = installFakePush({ subscription: sub });
  return sub;
}

/** Holds the next `push.register` until `answer`; `afterEach` answers it if the case did not. */
function holdRegister(): { answer: () => void } {
  let answer!: () => void;
  register.mockReturnValueOnce(new Promise<void>((r) => (answer = r)));
  settlers.push(answer);
  return { answer };
}

/** Let the effect's async chain run to its end. */
async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
}

function render(userId: string | null = USER, token: string | null = TOKEN) {
  return renderHook(({ u, t }) => usePushResync(apiClient, u, t), {
    initialProps: { u: userId, t: token },
  });
}

describe("usePushResync", () => {
  describe("rule 1: nothing without a session, a token or push support", () => {
    it.each([
      ["no userId", null, "tok"],
      ["no authToken", USER, null],
    ])("with %s, sends nothing and touches nothing", async (_l, u, t) => {
      const sub = subscribed();
      writePushMarker(USER, SERVER, "https://push.example/old", 0);

      render(u, t);
      await settle();

      expect(fake!.pushManager.getSubscription).not.toHaveBeenCalled();
      expect(getConfig).not.toHaveBeenCalled();
      expect(register).not.toHaveBeenCalled();
      expect(sub.unsubscribe).not.toHaveBeenCalled();
      expect(readPushMarker(USER, SERVER)).not.toBeNull();
    });

    it("does nothing when push is unsupported", async () => {
      writePushMarker(USER, SERVER, ENDPOINT, 0);

      render();
      await settle();

      expect(getConfig).not.toHaveBeenCalled();
      expect(readPushMarker(USER, SERVER)).not.toBeNull();
    });

    it("runs once the token arrives", async () => {
      subscribed();
      writePushMarker(USER, SERVER, ENDPOINT, Date.now() - 8 * DAY);
      const { rerender } = render(USER, null);
      await settle();
      expect(register).not.toHaveBeenCalled();

      rerender({ u: USER, t: "tok" });

      await waitFor(() => expect(register).toHaveBeenCalledTimes(1));
    });
  });

  it.each(["denied", "default"] as const)(
    "rule 2: permission %s drops the marker and sends nothing",
    async (permission) => {
      const sub = makeSubscription(ENDPOINT, KEY_A);
      fake = installFakePush({ permission, subscription: sub });
      writePushMarker(USER, SERVER, ENDPOINT, Date.now());

      render();

      await waitFor(() => expect(readPushMarker(USER, SERVER)).toBeNull());
      await settle();
      expect(getConfig).not.toHaveBeenCalled();
      expect(sub.unsubscribe).not.toHaveBeenCalled();
    },
  );

  it("rule 3: no device subscription drops the marker", async () => {
    fake = installFakePush();
    writePushMarker(USER, SERVER, ENDPOINT, Date.now());

    render();

    await waitFor(() => expect(readPushMarker(USER, SERVER)).toBeNull());
    expect(getConfig).not.toHaveBeenCalled();
    expect(register).not.toHaveBeenCalled();
  });

  it("rule 4: a subscription without this user's marker is unsubscribed, never registered", async () => {
    const sub = subscribed();
    writePushMarker("b".repeat(64), SERVER, ENDPOINT, Date.now());

    render();

    await waitFor(() => expect(sub.unsubscribe).toHaveBeenCalledTimes(1));
    await settle();
    expect(getConfig).not.toHaveBeenCalled();
    expect(register).not.toHaveBeenCalled();
    expect(readPushMarker(USER, SERVER)).toBeNull();
  });

  describe("rule 5: a marked subscription", () => {
    it("stops when the server has no notifications set up", async () => {
      const sub = subscribed();
      writePushMarker(USER, SERVER, "https://push.example/old", 0);
      getConfig.mockResolvedValue(null);

      render();
      await waitFor(() => expect(getConfig).toHaveBeenCalledWith(USER));
      await settle();

      expect(register).not.toHaveBeenCalled();
      expect(sub.unsubscribe).not.toHaveBeenCalled();
      expect(readPushMarker(USER, SERVER)?.endpoint).toBe(
        "https://push.example/old",
      );
    });

    it("made with another server key is unsubscribed and its marker dropped", async () => {
      const sub = subscribed(KEY_B);
      writePushMarker(USER, SERVER, ENDPOINT, Date.now());

      render();

      await waitFor(() => expect(readPushMarker(USER, SERVER)).toBeNull());
      expect(sub.unsubscribe).toHaveBeenCalledTimes(1);
      expect(register).not.toHaveBeenCalled();
    });

    it("with the same endpoint, a fresh mark and the same login sends nothing", async () => {
      subscribed();
      const at = Date.now() - 6 * DAY;
      writePushMarker(USER, SERVER, ENDPOINT, at, TOKEN);

      render();
      await waitFor(() => expect(getConfig).toHaveBeenCalled());
      await settle();

      expect(register).not.toHaveBeenCalled();
      expect(readPushMarker(USER, SERVER)).toEqual({
        endpoint: ENDPOINT,
        at,
        server: SERVER,
        tokenTag: TOKEN,
      });
    });

    it.each([
      ["the endpoint changed", "https://push.example/old", 0],
      ["the mark is over a week old", ENDPOINT, 7 * DAY + 1],
    ])(
      "registers again when %s and refreshes the mark",
      async (_l, endpoint, age) => {
        subscribed();
        writePushMarker(USER, SERVER, endpoint, Date.now() - age, TOKEN);
        const before = Date.now();

        render();

        await waitFor(() =>
          expect(readPushMarker(USER, SERVER)?.endpoint).toBe(ENDPOINT),
        );
        expect(register).toHaveBeenCalledWith(USER, {
          endpoint: ENDPOINT,
          keys: { p256dh: "p256dh-key", auth: "auth-key" },
        });
        expect(readPushMarker(USER, SERVER)!.at).toBeGreaterThanOrEqual(before);
      },
    );

    it("keeps the old mark when the register fails", async () => {
      subscribed();
      writePushMarker(USER, SERVER, ENDPOINT, 1);
      register.mockRejectedValue(new Error("429"));

      render();
      await waitFor(() => expect(register).toHaveBeenCalled());
      await settle();

      expect(readPushMarker(USER, SERVER)).toEqual({
        endpoint: ENDPOINT,
        at: 1,
        server: SERVER,
      });
    });

    it("keeps everything when reading the server key fails", async () => {
      const sub = subscribed();
      writePushMarker(USER, SERVER, ENDPOINT, 1);
      getConfig.mockRejectedValue(new Error("offline"));

      render();
      await waitFor(() => expect(getConfig).toHaveBeenCalled());
      await settle();

      expect(sub.unsubscribe).not.toHaveBeenCalled();
      expect(readPushMarker(USER, SERVER)).toEqual({
        endpoint: ENDPOINT,
        at: 1,
        server: SERVER,
      });
    });
  });

  describe("rule 5: the login that registered the mark", () => {
    const LOGIN_A = "a1".repeat(32);
    const LOGIN_B = "b2".repeat(32);
    const TAG_A = LOGIN_A.slice(0, 16);
    const TAG_B = LOGIN_B.slice(0, 16);
    const WIRE = {
      endpoint: ENDPOINT,
      keys: { p256dh: "p256dh-key", auth: "auth-key" },
    };

    /** A subscribed device whose mark is a minute old, so only the login can trigger a register. */
    function freshlyMarked(tokenTag?: string) {
      const sub = subscribed();
      const marker = writePushMarker(
        USER,
        SERVER,
        ENDPOINT,
        Date.now() - 60_000,
        tokenTag,
      );
      return { sub, marker };
    }

    async function settledAfterKeyRead(reads: number): Promise<void> {
      await waitFor(() => expect(getConfig).toHaveBeenCalledTimes(reads));
      await settle();
    }

    it.each([
      ["another login's tag", TAG_A],
      ["no tag (written by the switch, or before tags existed)", undefined],
    ])(
      "a fresh mark with %s is registered once and takes the current login's tag",
      async (_l, tokenTag) => {
        const { sub, marker } = freshlyMarked(tokenTag);

        const first = render(USER, LOGIN_B);
        await settledAfterKeyRead(1);

        expect(register).toHaveBeenCalledTimes(1);
        expect(register).toHaveBeenCalledWith(USER, WIRE);
        const stored = readPushMarker(USER, SERVER)!;
        expect(stored).toEqual({ ...marker, at: stored.at, tokenTag: TAG_B });
        expect(stored.at).toBeGreaterThan(marker.at);

        // The next session start with the same login finds its own tag.
        first.unmount();
        render(USER, LOGIN_B);
        await settledAfterKeyRead(2);

        expect(register).toHaveBeenCalledTimes(1);
        expect(readPushMarker(USER, SERVER)).toEqual(stored);
        expect(sub.unsubscribe).not.toHaveBeenCalled();
      },
    );

    it("a fresh mark with the current login's tag sends nothing", async () => {
      const { marker } = freshlyMarked(TAG_B);

      render(USER, LOGIN_B);
      await settledAfterKeyRead(1);

      expect(register).not.toHaveBeenCalled();
      expect(readPushMarker(USER, SERVER)).toEqual(marker);
    });

    it("registers once more when the login changes from A to B mid-session", async () => {
      freshlyMarked(TAG_A);
      const { rerender } = render(USER, LOGIN_A);
      await settledAfterKeyRead(1);
      expect(register).not.toHaveBeenCalled();

      rerender({ u: USER, t: LOGIN_B });
      await settledAfterKeyRead(2);

      expect(register).toHaveBeenCalledTimes(1);
      expect(readPushMarker(USER, SERVER)?.tokenTag).toBe(TAG_B);
    });

    it("login B registers only once login A's register has answered, and the mark ends on B", async () => {
      freshlyMarked();
      const stored = localStorage.getItem(MARKER_KEY);
      const loginA = holdRegister();
      const { rerender } = render(USER, LOGIN_A);
      await waitFor(() => expect(register).toHaveBeenCalledTimes(1));

      rerender({ u: USER, t: LOGIN_B });
      await settledAfterKeyRead(2);
      expect(register).toHaveBeenCalledTimes(1);
      expect(localStorage.getItem(MARKER_KEY)).toBe(stored);

      loginA.answer();
      await settle();

      expect(register).toHaveBeenCalledTimes(2);
      expect(readPushMarker(USER, SERVER)?.tokenTag).toBe(TAG_B);
    });

    it.each([
      ["another login's tag", TAG_A],
      ["no tag", undefined],
    ])(
      "a failed register leaves a mark with %s as it was, and the next start tries again",
      async (_l, tokenTag) => {
        freshlyMarked(tokenTag);
        const stored = localStorage.getItem(MARKER_KEY);
        register.mockRejectedValueOnce(new Error("429"));

        const first = render(USER, LOGIN_B);
        await settledAfterKeyRead(1);
        expect(register).toHaveBeenCalledTimes(1);
        expect(localStorage.getItem(MARKER_KEY)).toBe(stored);

        first.unmount();
        render(USER, LOGIN_B);
        await settledAfterKeyRead(2);

        expect(register).toHaveBeenCalledTimes(2);
        expect(readPushMarker(USER, SERVER)?.tokenTag).toBe(TAG_B);
      },
    );

    it("keeps only the first 16 characters of the auth token in storage", async () => {
      freshlyMarked();

      render(USER, LOGIN_B);
      await waitFor(() =>
        expect(readPushMarker(USER, SERVER)?.tokenTag).toHaveLength(16),
      );

      expect(localStorage.getItem(MARKER_KEY)).toContain(TAG_B);
      expect(localStorage.getItem(MARKER_KEY)).not.toContain(
        LOGIN_B.slice(0, 17),
      );
    });
  });

  describe("acts only on the subscription it judged", () => {
    it("rule 4: an enable that replaced the subscription meanwhile keeps its new one", async () => {
      const judged = subscribed();
      // The read returns `judged`, but the device's subscription is already a new one.
      fake!.pushManager.getSubscription.mockImplementationOnce(() => {
        void fake!.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: Buffer.from(KEY_A, "base64url"),
        });
        return Promise.resolve(judged);
      });

      render();

      await waitFor(() => expect(judged.unsubscribe).toHaveBeenCalledTimes(1));
      await settle();
      const replacement = fake!.created[0];
      expect(replacement.unsubscribe).not.toHaveBeenCalled();
      expect(fake!.current()).toBe(replacement);
    });

    it.each([
      [
        "an enable rewrites the marker meanwhile, so both subscriptions stay",
        true,
      ],
      ["control: nothing else runs, so the judged one is dropped", false],
    ])("rule 5, another key: %s", async (_l, concurrentEnable) => {
      const judged = subscribed(KEY_B);
      writePushMarker(USER, SERVER, ENDPOINT, 1);
      let answer!: (v: unknown) => void;
      getConfig.mockReturnValue(new Promise((r) => (answer = r)));

      render();
      await waitFor(() => expect(getConfig).toHaveBeenCalled());
      let replacement: FakeSubscription | null = null;
      if (concurrentEnable) {
        await fake!.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: Buffer.from(KEY_A, "base64url"),
        });
        replacement = fake!.created[0];
        writePushMarker(USER, SERVER, replacement.endpoint);
      }
      answer({ vapidPublicKey: KEY_A });

      await settle();
      expect(judged.unsubscribe).toHaveBeenCalledTimes(
        concurrentEnable ? 0 : 1,
      );
      expect(register).not.toHaveBeenCalled();
      if (replacement) {
        expect(replacement.unsubscribe).not.toHaveBeenCalled();
        expect(fake!.current()).toBe(replacement);
        expect(readPushMarker(USER, SERVER)?.endpoint).toBe(
          replacement.endpoint,
        );
      } else {
        expect(readPushMarker(USER, SERVER)).toBeNull();
      }
    });
  });

  describe("rule 5: the mark is refreshed only if nothing changed it during the register", () => {
    /** A stale mark (at 1) on `markedEndpoint`, with the register pending. */
    async function registerPending(markedEndpoint = ENDPOINT) {
      subscribed();
      writePushMarker(USER, SERVER, markedEndpoint, 1);
      const { answer } = holdRegister();
      render();
      await waitFor(() => expect(register).toHaveBeenCalledTimes(1));
      return { done: answer };
    }

    it.each<[string, () => void]>([
      ["a disable clears it", () => clearPushMarker(USER)],
      [
        "an enable rewrites it for a new endpoint",
        () => writePushMarker(USER, SERVER, "https://push.example/new", 5),
      ],
      [
        "an enable rewrites it for the same endpoint at a new time",
        () => writePushMarker(USER, SERVER, ENDPOINT, 5),
      ],
    ])("when %s, it stays exactly as that left it", async (_l, change) => {
      const { done } = await registerPending();

      change();
      const stored = localStorage.getItem(MARKER_KEY);
      done();
      await settle();

      expect(localStorage.getItem(MARKER_KEY)).toBe(stored);
    });

    it.each([
      ["the same endpoint", ENDPOINT],
      ["an older endpoint", "https://push.example/old"],
    ])(
      "control: an untouched stale mark on %s becomes the registered endpoint, this server, this login and now",
      async (_l, markedEndpoint) => {
        const { done } = await registerPending(markedEndpoint);

        const before = Date.now();
        done();
        await settle();

        const stored = JSON.parse(localStorage.getItem(MARKER_KEY)!);
        expect(stored).toEqual({
          endpoint: ENDPOINT,
          server: SERVER,
          at: expect.any(Number),
          tokenTag: TOKEN,
        });
        expect(stored.at).toBeGreaterThanOrEqual(before);
        expect(stored.at).toBeLessThanOrEqual(Date.now());
      },
    );
  });

  describe("rule 5: a mark changed while the server key is read wins", () => {
    /** A stale mark (at 1) on the device subscription's endpoint, with the key read pending. */
    async function configPending() {
      const sub = subscribed();
      writePushMarker(USER, SERVER, ENDPOINT, 1);
      let answer!: (v: unknown) => void;
      getConfig.mockReturnValue(new Promise((r) => (answer = r)));
      render();
      await waitFor(() => expect(getConfig).toHaveBeenCalledTimes(1));
      return { sub, answer };
    }

    const changes: [string, () => void][] = [
      ["a disable clears it", () => clearPushMarker(USER)],
      [
        "an enable rewrites it for a new endpoint",
        () => writePushMarker(USER, SERVER, "https://push.example/new", 5),
      ],
      [
        "an enable rewrites it for the same endpoint at a new time",
        () => writePushMarker(USER, SERVER, ENDPOINT, 5),
      ],
    ];
    const rows = (
      [
        ["this key", KEY_A],
        ["another key", KEY_B],
      ] as const
    ).flatMap(([keyLabel, key]) =>
      changes.map(([label, change]): [string, string, string, () => void] => [
        keyLabel,
        label,
        key,
        change,
      ]),
    );

    it.each(rows)(
      "server answers %s after %s: nothing registered or unsubscribed, the mark stays as that left it",
      async (_k, _l, key, change) => {
        const { sub, answer } = await configPending();

        change();
        const stored = localStorage.getItem(MARKER_KEY);
        answer({ vapidPublicKey: key });
        await settle();

        expect(register).not.toHaveBeenCalled();
        expect(sub.unsubscribe).not.toHaveBeenCalled();
        expect(fake!.current()).toBe(sub);
        expect(localStorage.getItem(MARKER_KEY)).toBe(stored);
      },
    );

    it("control, this key: an untouched stale mark is registered once and refreshed", async () => {
      const { sub, answer } = await configPending();

      const before = Date.now();
      answer({ vapidPublicKey: KEY_A });
      await settle();

      expect(register).toHaveBeenCalledTimes(1);
      expect(sub.unsubscribe).not.toHaveBeenCalled();
      expect(readPushMarker(USER, SERVER)?.endpoint).toBe(ENDPOINT);
      expect(readPushMarker(USER, SERVER)!.at).toBeGreaterThanOrEqual(before);
    });

    it("control, another key: an untouched mark loses its subscription and its marker", async () => {
      const { sub, answer } = await configPending();

      answer({ vapidPublicKey: KEY_B });
      await settle();

      expect(sub.unsubscribe).toHaveBeenCalledTimes(1);
      expect(register).not.toHaveBeenCalled();
      expect(localStorage.getItem(MARKER_KEY)).toBeNull();
    });
  });

  describe("never throws when the browser refuses to unsubscribe", () => {
    function refusingSubscription(key: string): FakeSubscription {
      const sub = makeSubscription(ENDPOINT, key);
      sub.unsubscribe.mockImplementation(() =>
        Promise.reject(new Error("refused")),
      );
      fake = installFakePush({ subscription: sub });
      return sub;
    }

    it("rule 4: an unmarked subscription", async () => {
      const sub = refusingSubscription(KEY_A);

      render();

      await waitFor(() => expect(sub.unsubscribe).toHaveBeenCalledTimes(1));
      await settle();
      expect(getConfig).not.toHaveBeenCalled();
      expect(register).not.toHaveBeenCalled();
    });

    it("rule 5: a marked one made with another key still loses its marker", async () => {
      const sub = refusingSubscription(KEY_B);
      writePushMarker(USER, SERVER, ENDPOINT, 1);

      render();

      await waitFor(() => expect(sub.unsubscribe).toHaveBeenCalledTimes(1));
      await settle();
      expect(readPushMarker(USER, SERVER)).toBeNull();
      expect(register).not.toHaveBeenCalled();
    });
  });

  it("ignores a server key that lands after unmount", async () => {
    const sub = subscribed(KEY_B);
    writePushMarker(USER, SERVER, ENDPOINT, 1);
    let answer!: (v: unknown) => void;
    getConfig.mockReturnValue(new Promise((r) => (answer = r)));

    const { unmount } = render();
    await waitFor(() => expect(getConfig).toHaveBeenCalled());
    unmount();
    answer({ vapidPublicKey: KEY_A });
    await settle();

    expect(sub.unsubscribe).not.toHaveBeenCalled();
    expect(register).not.toHaveBeenCalled();
    expect(readPushMarker(USER, SERVER)).toEqual({
      endpoint: ENDPOINT,
      at: 1,
      server: SERVER,
    });
  });

  it("does not refresh the mark when the register lands after unmount", async () => {
    subscribed();
    writePushMarker(USER, SERVER, ENDPOINT, 1);
    const { answer } = holdRegister();

    const { unmount } = render();
    await waitFor(() => expect(register).toHaveBeenCalled());
    unmount();
    answer();
    await settle();

    expect(readPushMarker(USER, SERVER)).toEqual({
      endpoint: ENDPOINT,
      at: 1,
      server: SERVER,
    });
  });
});
