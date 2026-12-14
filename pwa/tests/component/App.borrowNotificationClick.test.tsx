import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import "@testing-library/jest-dom/vitest";
import { act, render, screen, waitFor } from "@testing-library/react";

/**
 * PWA App: a tapped borrow notification while the PWA is already open (#1 of the external review).
 *
 * The service worker navigates the open window to `/#borrow`, but a hash change does not reload the
 * page, so it also posts `{ type: BORROW_NOTIFICATION_CLICK }` to that window
 * (`pwa/public/sw.js`, pinned in `tests/unit/serviceWorker.test.ts`). App's MainContent listens on
 * `navigator.serviceWorker` (`useBorrowNotificationClick`): the borrow page is shown (hash
 * `#borrow`, the 借閱 nav item `aria-current="page"`) and the borrow list is fetched once more.
 * Only a message from this page's own origin with exactly that type counts; each rejected message
 * is paired with an accepted one in the same render, so a negative cannot pass because the
 * listener was never attached.
 *
 * Harness: `useAuth` and `ApiClient` are mocked (as in App.test.tsx); `FamilyDataProvider` is REAL,
 * so "fetched once more" is the ApiClient's `listBorrowRequests` call count. `navigator.serviceWorker`
 * is a bare EventTarget — jsdom has none; without `PushManager` the session-start push resync stays
 * idle. The pages themselves are stubs.
 */

// Stable identities: a new callback per render would rebuild the session ApiClient and refetch.
const mocks = vi.hoisted(() => ({
  auth: null as Record<string, unknown> | null,
  listBorrowRequests: vi.fn(),
  noop: () => {},
}));

vi.mock("@/hooks/useAuth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/hooks/useAuth")>();
  return {
    ...actual,
    useAuth: () => ({
      auth: mocks.auth,
      isLoading: false,
      login: mocks.noop,
      logout: mocks.noop,
      forceLogout: mocks.noop,
      dropSession: mocks.noop,
      initialSyncCode: "",
      qrUserId: "",
      qrToken: "",
    }),
  };
});

vi.mock("@/api/client", () => {
  class MockApiClient {
    setAuthToken = vi.fn();
    setTokenRefresher = vi.fn();
    getEndpoint = vi.fn().mockReturnValue("https://api.example.com");
    setEndpoint = vi.fn();
    refreshAuthToken = vi
      .fn()
      .mockResolvedValue({ error: { code: "REFRESH_FAILED", message: "x" } });
    getFamilyMembers = vi.fn().mockResolvedValue({
      data: { familyId: "fam-1", ownerId: "u", members: [] },
    });
    getFamilyBookshelf = vi
      .fn()
      .mockResolvedValue({ data: { familyId: "fam-1", members: [] } });
    listBorrowRequests = mocks.listBorrowRequests;
    getPersonalBooks = vi.fn().mockResolvedValue({ data: {} });
    updateFamilyPrefs = vi
      .fn()
      .mockResolvedValue({ data: { ok: true, hidden: [], favorites: [] } });
  }
  return { ApiClient: MockApiClient };
});

vi.mock("@/pages/LandingPage", () => ({
  LandingPage: () => <div data-testid="landing-page" />,
}));
vi.mock("@/pages/FamilyShelfPage", () => ({
  FamilyShelfPage: () => <div data-testid="family-shelf-page" />,
}));
vi.mock("@/pages/PersonalShelfPage", () => ({
  PersonalShelfPage: () => <div data-testid="personal-shelf-page" />,
}));
vi.mock("@/pages/BorrowPage", () => ({
  BorrowPage: () => <div data-testid="borrow-page" />,
}));
vi.mock("@/pages/SettingsPage", () => ({
  SettingsPage: () => <div data-testid="settings-page" />,
}));
vi.mock("@/components/VerifySetupPrompt", () => ({
  VerifySetupPrompt: () => null,
}));
vi.mock("@/components/InstallPrompt", () => ({ InstallPrompt: () => null }));
vi.mock("@/components/VersionWarning", () => ({ VersionWarning: () => null }));

import React from "react";
import App from "@/App";
import { USER_ID_KEY } from "@/hooks/useAuth";
import { BORROW_NOTIFICATION_CLICK } from "@/hooks/useBorrowNotificationClick";

const USER = "d".repeat(64);
const SESSION = {
  userId: USER,
  familyId: "fam-1",
  apiHost: "https://api.example.com",
  authToken: "t".repeat(64),
  expiresAt: Date.now() + 90 * 86_400_000,
};

let container: EventTarget | null = null;

function installServiceWorkerContainer(): EventTarget {
  const target = new EventTarget();
  Object.defineProperty(navigator, "serviceWorker", {
    value: target,
    configurable: true,
  });
  return target;
}

function post(data: unknown, origin = window.location.origin): void {
  act(() => {
    container!.dispatchEvent(new MessageEvent("message", { data, origin }));
  });
}

function borrowNav(): HTMLElement {
  return screen.getByRole("button", { name: "借閱" });
}

/** Renders the signed-in App and waits for the provider's mount-time borrow fetch. */
async function renderSignedIn() {
  const view = render(<App />);
  await waitFor(() => expect(mocks.listBorrowRequests).toHaveBeenCalled());
  await act(async () => {});
  return view;
}

beforeEach(() => {
  window.history.replaceState(null, "", "/");
  localStorage.clear();
  localStorage.setItem(USER_ID_KEY, USER);
  mocks.auth = SESSION;
  mocks.listBorrowRequests.mockReset().mockResolvedValue([]);
  container = installServiceWorkerContainer();
});

afterEach(async () => {
  await act(async () => {});
  delete (navigator as { serviceWorker?: unknown }).serviceWorker;
  container = null;
  window.history.replaceState(null, "", "/");
  localStorage.clear();
  vi.restoreAllMocks();
});

describe("App borrow notification click", () => {
  it("shows the borrow page from the family shelf and fetches the borrow list once more", async () => {
    await renderSignedIn();
    expect(screen.getByTestId("family-shelf-page")).toBeInTheDocument();
    const before = mocks.listBorrowRequests.mock.calls.length;

    post({ type: BORROW_NOTIFICATION_CLICK });

    expect(screen.getByTestId("borrow-page")).toBeInTheDocument();
    expect(screen.queryByTestId("family-shelf-page")).not.toBeInTheDocument();
    expect(window.location.hash).toBe("#borrow");
    expect(borrowNav()).toHaveAttribute("aria-current", "page");
    await waitFor(() =>
      expect(mocks.listBorrowRequests).toHaveBeenCalledTimes(before + 1),
    );
    await act(async () => {});
    expect(mocks.listBorrowRequests).toHaveBeenCalledTimes(before + 1);
  });

  it("stays on the borrow page and fetches once more when already there", async () => {
    window.history.replaceState(null, "", "/#borrow");
    await renderSignedIn();
    expect(screen.getByTestId("borrow-page")).toBeInTheDocument();
    const before = mocks.listBorrowRequests.mock.calls.length;

    post({ type: BORROW_NOTIFICATION_CLICK });

    expect(screen.getByTestId("borrow-page")).toBeInTheDocument();
    expect(window.location.hash).toBe("#borrow");
    expect(borrowNav()).toHaveAttribute("aria-current", "page");
    await act(async () => {});
    expect(mocks.listBorrowRequests).toHaveBeenCalledTimes(before + 1);
  });

  it.each<[string, unknown, string | undefined]>([
    [
      "a foreign origin",
      { type: BORROW_NOTIFICATION_CLICK },
      "https://evil.example",
    ],
    ["an empty origin", { type: BORROW_NOTIFICATION_CLICK }, ""],
    ["another type", { type: "SKIP_WAITING" }, undefined],
    [
      "a type that only starts the same",
      { type: `${BORROW_NOTIFICATION_CLICK}x` },
      undefined,
    ],
    ["a bare string", BORROW_NOTIFICATION_CLICK, undefined],
    ["null", null, undefined],
    ["no data", undefined, undefined],
  ])(
    "ignores %s, then still acts on a genuine message",
    async (_label, data, origin) => {
      await renderSignedIn();
      const before = mocks.listBorrowRequests.mock.calls.length;

      post(data, origin ?? window.location.origin);
      await act(async () => {});

      expect(screen.getByTestId("family-shelf-page")).toBeInTheDocument();
      expect(screen.queryByTestId("borrow-page")).not.toBeInTheDocument();
      expect(window.location.hash).not.toBe("#borrow");
      expect(borrowNav()).not.toHaveAttribute("aria-current");
      expect(mocks.listBorrowRequests).toHaveBeenCalledTimes(before);

      post({ type: BORROW_NOTIFICATION_CLICK });
      await act(async () => {});

      expect(screen.getByTestId("borrow-page")).toBeInTheDocument();
      expect(mocks.listBorrowRequests).toHaveBeenCalledTimes(before + 1);
    },
  );

  it("removes its listener on unmount", async () => {
    const add = vi.spyOn(container!, "addEventListener");
    const remove = vi.spyOn(container!, "removeEventListener");
    const view = await renderSignedIn();
    const listener = add.mock.calls.find(([type]) => type === "message")?.[1];
    expect(listener).toBeTypeOf("function");

    view.unmount();

    expect(remove).toHaveBeenCalledWith("message", listener);
    const before = mocks.listBorrowRequests.mock.calls.length;
    post({ type: BORROW_NOTIFICATION_CLICK });
    await act(async () => {});
    expect(mocks.listBorrowRequests).toHaveBeenCalledTimes(before);
  });

  it("renders without a service worker container", async () => {
    delete (navigator as { serviceWorker?: unknown }).serviceWorker;

    await renderSignedIn();

    expect(screen.getByTestId("family-shelf-page")).toBeInTheDocument();
    expect(borrowNav()).toBeInTheDocument();
  });
});
