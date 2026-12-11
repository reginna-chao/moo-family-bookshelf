import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { namespacedKey, useAuth, USER_ID_KEY } from "@/hooks/useAuth";
import {
  installFakePush,
  makeSubscription,
  makeVapidKey,
  type FakePush,
  type FakeSubscription,
} from "../../helpers/fakePush";

/**
 * useAuth (PWA) × borrow notifications: every way the stored session is
 * cleared — a QR login link, a decodable invite link, `logout` and
 * `forceLogout` — also unsubscribes this device, so it stops receiving the old
 * account's borrow notifications. `dropSession` only forgets the session in
 * memory (another tab's login stays stored), so it must leave the subscription
 * alone. Observed through a fake Push stack (`tests/helpers/fakePush.ts`).
 */

vi.mock("moo-family-bookshelf-shared/crypto/syncCode", () => ({
  decodeSyncCode: vi.fn(() => ({ familyId: "fam-new" })),
  encodeSyncCode: vi.fn(() => "moo-fam-1"),
  SyncCodeError: class SyncCodeError extends Error {},
}));

const USER = "a".repeat(64);
let fake: FakePush;
let sub: FakeSubscription;

function stubUrl(hash: string): void {
  vi.stubGlobal("location", {
    search: "",
    hash,
    pathname: "/",
    href: `http://localhost/${hash}`,
  });
  vi.stubGlobal("history", { replaceState: vi.fn() });
}

function seedSession(): void {
  localStorage.setItem(USER_ID_KEY, USER);
  localStorage.setItem(namespacedKey(USER, "familyId"), "fam-1");
}

beforeEach(() => {
  localStorage.clear();
  sub = makeSubscription("https://push.example/a", makeVapidKey(1));
  fake = installFakePush({ subscription: sub });
  stubUrl("");
  seedSession();
});

afterEach(() => {
  fake.uninstall();
  localStorage.clear();
  vi.restoreAllMocks();
});

describe("useAuth releases this device's push subscription", () => {
  it("on a QR login link", async () => {
    stubUrl("#code=moo-fam-new-key&uid=user-qr");

    renderHook(() => useAuth());

    await waitFor(() => expect(sub.unsubscribe).toHaveBeenCalledTimes(1));
    expect(localStorage.getItem(USER_ID_KEY)).toBeNull();
  });

  it("on a decodable invite link", async () => {
    stubUrl("#invite=moo-fam-new-key");

    renderHook(() => useAuth());

    await waitFor(() => expect(sub.unsubscribe).toHaveBeenCalledTimes(1));
    expect(localStorage.getItem(USER_ID_KEY)).toBeNull();
  });

  it.each(["logout", "forceLogout"] as const)("on %s", async (method) => {
    const { result } = renderHook(() => useAuth());
    expect(result.current.auth).not.toBeNull();
    await act(async () => {
      for (let i = 0; i < 5; i++) await Promise.resolve();
    });
    expect(sub.unsubscribe).not.toHaveBeenCalled();

    act(() => result.current[method]());

    await waitFor(() => expect(sub.unsubscribe).toHaveBeenCalledTimes(1));
    expect(result.current.auth).toBeNull();
  });

  it("but not on dropSession", async () => {
    const { result } = renderHook(() => useAuth());

    act(() => result.current.dropSession());
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });

    expect(result.current.auth).toBeNull();
    expect(fake.pushManager.getSubscription).not.toHaveBeenCalled();
    expect(sub.unsubscribe).not.toHaveBeenCalled();
    expect(localStorage.getItem(USER_ID_KEY)).toBe(USER);
  });
});
