// @vitest-environment node

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { describe, it, expect, vi } from "vitest";
import { BORROW_NOTIFICATION_CLICK } from "@/hooks/useBorrowNotificationClick";

/**
 * pwa/public/sw.js: the PWA service worker. It is plain JS served as is (not
 * bundled, not linted), so its source is executed here with `node:vm` against a
 * stubbed `self` / `caches` / `fetch`, and its listeners are driven directly.
 *
 * push: the server sends only `{ "type": "..." }`. Each known type gets its own
 * body and uses the type as `tag` (a newer notification of the same type
 * replaces the older one — the borrow page lists them all) with `renotify: true`
 * so the replacement still alerts. An unknown type, a payload without a string
 * type, unparseable data or no data at all gets the generic body under the
 * fixed tag "borrow" (`renotify` throws on an empty tag). The title is always
 * 墨家書櫃 and the click target `/#borrow`; nothing else (no book title, no
 * member name) is ever shown. `showNotification` runs inside `event.waitUntil`.
 *
 * notificationclick: closes the notification; a same-origin window is navigated
 * to `/#borrow`, then posted `{ type: BORROW_NOTIFICATION_CLICK }` (a hash
 * change does not reload the page, so the page fetches the borrow list itself —
 * `useBorrowNotificationClick`), then focused. A rejected navigate (an
 * uncontrolled window) still posts and focuses; a throwing postMessage still
 * focuses. With no such window, `/#borrow` is opened and nothing is posted.
 * The whole chain runs inside `event.waitUntil`. The type string in sw.js —
 * which cannot import app code — is compared with the app constant by source.
 *
 * The install / activate / fetch / message handlers that predate notifications
 * are checked too, so a change to the file cannot silently break them.
 */

const SOURCE = readFileSync(resolve(__dirname, "../../public/sw.js"), "utf-8");
const ORIGIN = "https://pwa.example";

type Listener = (event: unknown) => void;

interface WindowClient {
  url: string;
  navigate: ReturnType<typeof vi.fn>;
  postMessage: ReturnType<typeof vi.fn>;
  focus: ReturnType<typeof vi.fn>;
}

function loadWorker(windows: WindowClient[] = []) {
  const listeners = new Map<string, Listener>();
  const showNotification = vi.fn(() => Promise.resolve());
  const clients = {
    claim: vi.fn(() => Promise.resolve()),
    matchAll: vi.fn(() => Promise.resolve(windows)),
    openWindow: vi.fn(() => Promise.resolve(null)),
  };
  const cache = { add: vi.fn(() => Promise.resolve()) };
  const caches = {
    open: vi.fn(() => Promise.resolve(cache)),
    match: vi.fn(() => Promise.resolve("offline-page")),
  };
  const self = {
    addEventListener: (type: string, fn: Listener) => listeners.set(type, fn),
    registration: { showNotification },
    clients,
    location: { origin: ORIGIN },
    skipWaiting: vi.fn(),
  };
  const fetchStub = vi.fn();
  runInNewContext(SOURCE, { self, caches, fetch: fetchStub, URL });

  /** Dispatch `type` and await everything passed to `waitUntil` / `respondWith`. */
  async function dispatch(type: string, event: Record<string, unknown> = {}) {
    const waited: Promise<unknown>[] = [];
    const full = {
      waitUntil: vi.fn((p: Promise<unknown>) => waited.push(p)),
      respondWith: vi.fn((p: Promise<unknown>) => waited.push(p)),
      ...event,
    };
    const listener = listeners.get(type);
    if (!listener) throw new Error(`no ${type} listener`);
    listener(full);
    const results = await Promise.all(waited);
    return { event: full, results };
  }

  return {
    dispatch,
    showNotification,
    clients,
    caches,
    cache,
    self,
    fetchStub,
  };
}

function pushData(payload: unknown) {
  return { json: () => payload };
}

function windowClient(url: string, navigateFails = false): WindowClient {
  return {
    url,
    navigate: navigateFails
      ? vi.fn(() => Promise.reject(new TypeError("not controlled")))
      : vi.fn(() => Promise.resolve(null)),
    postMessage: vi.fn(),
    focus: vi.fn(() => Promise.resolve()),
  };
}

const GENERIC = "有新的借閱動態";

describe("sw.js push", () => {
  it.each([
    ["borrow-request", "有家人想借你的書，點開查看"],
    ["borrow-lent", "家人已把你申請的書借給你，可以到讀墨查看"],
    ["borrow-rejected", "你的借閱申請沒有通過"],
  ])("%s shows its own body under its own tag", async (type, body) => {
    const sw = loadWorker();

    const { event } = await sw.dispatch("push", { data: pushData({ type }) });

    expect(event.waitUntil).toHaveBeenCalledTimes(1);
    expect(sw.showNotification).toHaveBeenCalledWith("墨家書櫃", {
      body,
      icon: "/icon-192.png",
      badge: "/icon-192.png",
      tag: type,
      renotify: true,
      data: { url: "/#borrow" },
    });
  });

  it.each([
    ["an unknown type", pushData({ type: "borrow-returned" })],
    ["a non-string type", pushData({ type: 3 })],
    ["an inherited key as type", pushData({ type: "constructor" })],
    ["a null payload", pushData(null)],
    [
      "unparseable data",
      {
        json: () => {
          throw new SyntaxError("bad json");
        },
      },
    ],
    ["no data", undefined],
  ])("%s shows the generic body under the fixed tag", async (_l, data) => {
    const sw = loadWorker();

    const { event } = await sw.dispatch("push", { data });

    expect(event.waitUntil).toHaveBeenCalledTimes(1);
    expect(sw.showNotification).toHaveBeenCalledTimes(1);
    const [title, options] = sw.showNotification.mock.calls[0] as unknown as [
      string,
      Record<string, unknown>,
    ];
    expect(title).toBe("墨家書櫃");
    expect(options).toMatchObject({
      body: GENERIC,
      tag: "borrow",
      renotify: true,
      data: { url: "/#borrow" },
    });
  });
});

describe("sw.js notificationclick", () => {
  it("navigates a same-origin window to the borrow page, then focuses it", async () => {
    const other = windowClient("https://elsewhere.example/");
    const own = windowClient(`${ORIGIN}/#family-shelf`);
    const sw = loadWorker([other, own]);
    const close = vi.fn();

    const { event } = await sw.dispatch("notificationclick", {
      notification: { close },
    });

    expect(close).toHaveBeenCalledTimes(1);
    expect(event.waitUntil).toHaveBeenCalledTimes(1);
    expect(sw.clients.matchAll).toHaveBeenCalledWith({
      type: "window",
      includeUncontrolled: true,
    });
    expect(own.navigate).toHaveBeenCalledWith("/#borrow");
    expect(own.focus).toHaveBeenCalledTimes(1);
    expect(own.postMessage).toHaveBeenCalledTimes(1);
    expect(own.postMessage).toHaveBeenCalledWith({
      type: BORROW_NOTIFICATION_CLICK,
    });
    expect(own.navigate.mock.invocationCallOrder[0]).toBeLessThan(
      own.postMessage.mock.invocationCallOrder[0],
    );
    expect(own.postMessage.mock.invocationCallOrder[0]).toBeLessThan(
      own.focus.mock.invocationCallOrder[0],
    );
    expect(other.navigate).not.toHaveBeenCalled();
    expect(other.postMessage).not.toHaveBeenCalled();
    expect(other.focus).not.toHaveBeenCalled();
    expect(sw.clients.openWindow).not.toHaveBeenCalled();
  });

  it("still posts and focuses the window when navigate rejects", async () => {
    const own = windowClient(`${ORIGIN}/`, true);
    const sw = loadWorker([own]);

    await sw.dispatch("notificationclick", {
      notification: { close: vi.fn() },
    });

    expect(own.navigate).toHaveBeenCalledWith("/#borrow");
    expect(own.postMessage).toHaveBeenCalledWith({
      type: BORROW_NOTIFICATION_CLICK,
    });
    expect(own.focus).toHaveBeenCalledTimes(1);
    expect(sw.clients.openWindow).not.toHaveBeenCalled();
  });

  it("still focuses the window when postMessage throws", async () => {
    const own = windowClient(`${ORIGIN}/`);
    own.postMessage.mockImplementation(() => {
      throw new DOMException("gone", "InvalidStateError");
    });
    const sw = loadWorker([own]);

    await sw.dispatch("notificationclick", {
      notification: { close: vi.fn() },
    });

    expect(own.postMessage).toHaveBeenCalledTimes(1);
    expect(own.focus).toHaveBeenCalledTimes(1);
    expect(sw.clients.openWindow).not.toHaveBeenCalled();
  });

  it("names the same message type as the app's listener", () => {
    const declared = SOURCE.match(
      /const BORROW_CLICK_MESSAGE = "([^"]*)";/,
    )?.[1];

    expect(declared).toBe(BORROW_NOTIFICATION_CLICK);
  });

  it("opens the borrow page when no window of this origin is open", async () => {
    const other = windowClient("https://elsewhere.example/");
    const sw = loadWorker([other]);

    await sw.dispatch("notificationclick", {
      notification: { close: vi.fn() },
    });

    expect(sw.clients.openWindow).toHaveBeenCalledWith("/#borrow");
    expect(other.focus).not.toHaveBeenCalled();
    expect(other.postMessage).not.toHaveBeenCalled();
  });
});

describe("sw.js existing handlers", () => {
  it("install caches the offline page", async () => {
    const sw = loadWorker();

    await sw.dispatch("install");

    expect(sw.caches.open).toHaveBeenCalledWith("moo-pwa-v1");
    expect(sw.cache.add).toHaveBeenCalledWith("/");
  });

  it("activate claims the clients", async () => {
    const sw = loadWorker();

    await sw.dispatch("activate");

    expect(sw.clients.claim).toHaveBeenCalledTimes(1);
  });

  it("fetch serves the offline page when a navigation fails", async () => {
    const sw = loadWorker();
    sw.fetchStub.mockRejectedValue(new TypeError("offline"));
    const request = { mode: "navigate" };

    const { results } = await sw.dispatch("fetch", { request });

    expect(sw.fetchStub).toHaveBeenCalledWith(request);
    expect(results).toEqual(["offline-page"]);
  });

  it("fetch leaves non-navigation requests alone", async () => {
    const sw = loadWorker();

    const { event } = await sw.dispatch("fetch", { request: { mode: "cors" } });

    expect(event.respondWith).not.toHaveBeenCalled();
  });

  it.each([
    [{ type: "SKIP_WAITING" }, 1],
    [{ type: "OTHER" }, 0],
    [undefined, 0],
  ])("message %j calls skipWaiting %i time(s)", async (data, times) => {
    const sw = loadWorker();

    await sw.dispatch("message", { data });

    expect(sw.self.skipWaiting).toHaveBeenCalledTimes(times);
  });
});
