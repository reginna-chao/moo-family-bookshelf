const CACHE_NAME = "moo-pwa-v1";
const OFFLINE_URL = "/";

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.add(OFFLINE_URL)),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("fetch", (event) => {
  if (event.request.mode === "navigate") {
    event.respondWith(
      fetch(event.request).catch(() => caches.match(OFFLINE_URL)),
    );
  }
});

self.addEventListener("message", (event) => {
  if (event.data?.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
});

// Borrow notifications. The server sends only `{ "type": "..." }`; the wording lives here, and
// a notification never carries a book title or a family member's name.
const NOTIFICATION_TITLE = "墨家書櫃";
const NOTIFICATION_ICON = "/icon-192.png";
const BORROW_PAGE_URL = "/#borrow";
// Tells an open window to show the borrow page and fetch it again; must match
// `BORROW_NOTIFICATION_CLICK` in `pwa/src/hooks/useBorrowNotificationClick.ts`.
const BORROW_CLICK_MESSAGE = "moo:borrow-notification-click";
const NOTIFICATION_BODIES = new Map([
  ["borrow-request", "有家人想借你的書，點開查看"],
  ["borrow-lent", "家人已把你申請的書借給你，可以到讀墨查看"],
  ["borrow-rejected", "你的借閱申請沒有通過"],
]);
const GENERIC_BODY = "有新的借閱動態";
// `renotify` needs a non-empty tag, so an unknown type shares this one.
const GENERIC_TAG = "borrow";

function readPushType(event) {
  try {
    const payload = event.data ? event.data.json() : null;
    return typeof payload?.type === "string" ? payload.type : "";
  } catch {
    return "";
  }
}

// One notification per type: a newer one replaces the older (the borrow page lists them all),
// and `renotify` still alerts for it.
self.addEventListener("push", (event) => {
  const type = readPushType(event);
  const known = NOTIFICATION_BODIES.has(type);
  event.waitUntil(
    self.registration.showNotification(NOTIFICATION_TITLE, {
      body: known ? NOTIFICATION_BODIES.get(type) : GENERIC_BODY,
      icon: NOTIFICATION_ICON,
      badge: NOTIFICATION_ICON,
      tag: known ? type : GENERIC_TAG,
      renotify: true,
      data: { url: BORROW_PAGE_URL },
    }),
  );
});

async function openBorrowPage() {
  const windows = await self.clients.matchAll({
    type: "window",
    includeUncontrolled: true,
  });
  const client = windows.find(
    (c) => new URL(c.url).origin === self.location.origin,
  );
  if (!client) {
    await self.clients.openWindow(BORROW_PAGE_URL);
    return;
  }
  try {
    await client.navigate(BORROW_PAGE_URL);
  } catch {
    // An uncontrolled window cannot be navigated from here; bringing it forward still helps.
  }
  // A hash change does not reload the page, so the page is asked to fetch the borrow list again.
  try {
    client.postMessage({ type: BORROW_CLICK_MESSAGE });
  } catch {
    // A window gone meanwhile has nothing to refresh.
  }
  await client.focus();
}

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(openBorrowPage());
});
