import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import "@testing-library/jest-dom/vitest";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { ApiClient, ApiError } from "@/api/client";
import { SettingsNotificationSection } from "@/components/SettingsNotificationSection";
import { USER_ID_KEY } from "@/hooks/authStorage";
import {
  DENIED,
  DISABLE_FAILED,
  ENABLE_FAILED,
  HINT,
  LOAD_FAILED,
  LOADING,
  NEEDS_INSTALL,
  SECTION_TITLE,
  SWITCH_LABEL,
  UNSUPPORTED,
} from "@/utils/borrowNotificationMessages";
import { writePushMarker } from "@/utils/pushMarker";
import {
  installFakePush,
  makeSubscription,
  makeVapidKey,
  type FakePush,
} from "../helpers/fakePush";

/**
 * SettingsNotificationSection (PWA): the settings-page 「通知」 section with this
 * device's 借閱通知 switch. Per status: loading / needs-install / unsupported /
 * denied / load-failed replace the hint with their own line and disable the
 * switch; busy disables it with `aria-busy`; off / on enable it; not-configured
 * renders nothing at all. A failed switch shows its one-line error under the
 * hint; a failed disable (server and browser both refused) keeps the switch on
 * with its error, and a click retries; a disable whose server call has not
 * answered still turns the switch off and leaves it clickable once the device
 * has unsubscribed, and turning it on again stays busy until that call answers
 * (the 10 s bound is covered in useBorrowNotifications.test.ts). A disable that
 * neither the server nor the browser answers within 10 s leaves the switch on,
 * enabled, with the disable error, and a click retries (fake timers from the
 * click on; disableDevicePush.timeout.test.ts has the rules) — likewise when the
 * subscription lookup itself never answers (disableDevicePush.lookupDeadline.test.ts).
 * A server call
 * a case leaves unanswered is answered in `afterEach`, or the next case's
 * enable would wait for it. Copy is asserted against
 * `borrowNotificationMessages.ts` (production); its literals are pinned in the
 * first case.
 */

const USER = "a".repeat(64);
const KEY = makeVapidKey(1);
const ENDPOINT = "https://push.example/a";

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
const settlers: (() => void)[] = [];

beforeEach(() => {
  localStorage.clear();
  // enable re-checks that the stored session is still USER's.
  localStorage.setItem(USER_ID_KEY, USER);
  getConfig.mockReset().mockResolvedValue({ vapidPublicKey: KEY });
  register.mockReset().mockResolvedValue(undefined);
  remove.mockReset().mockResolvedValue(undefined);
});

afterEach(async () => {
  vi.useRealTimers();
  for (const settle of settlers.splice(0)) settle();
  await act(() => new Promise((r) => setTimeout(r, 0)));
  fake?.uninstall();
  fake = null;
  delete (navigator as unknown as Record<string, unknown>).userAgent;
  localStorage.clear();
  vi.restoreAllMocks();
});

function renderSection() {
  return render(
    <SettingsNotificationSection userId={USER} apiClient={apiClient} />,
  );
}

function theSwitch() {
  return screen.getByRole("switch", { name: SWITCH_LABEL });
}

describe("SettingsNotificationSection", () => {
  it("pins the production copy", () => {
    expect({
      SECTION_TITLE,
      SWITCH_LABEL,
      HINT,
      LOADING,
      NEEDS_INSTALL,
      UNSUPPORTED,
      DENIED,
      LOAD_FAILED,
      ENABLE_FAILED,
      DISABLE_FAILED,
    }).toEqual({
      SECTION_TITLE: "通知",
      SWITCH_LABEL: "借閱通知",
      HINT: "家人想借你的書，或你的借閱申請有結果時，會通知你",
      LOADING: "讀取中…",
      NEEDS_INSTALL:
        "iPhone、iPad 要先把墨家書櫃加入主畫面，再從主畫面開啟，才能收到通知",
      UNSUPPORTED: "這個瀏覽器不支援通知",
      DENIED: "通知權限已關閉，請到瀏覽器或系統設定重新開啟",
      LOAD_FAILED: "無法讀取通知設定，請稍後再試",
      ENABLE_FAILED: "無法開啟通知，請稍後再試",
      DISABLE_FAILED: "無法關閉通知，請稍後再試",
    });
  });

  it("shows the loading line with the switch disabled until the server answers", async () => {
    fake = installFakePush();
    let answer!: (v: unknown) => void;
    getConfig.mockReturnValue(new Promise((r) => (answer = r)));
    renderSection();

    expect(screen.getByText(SECTION_TITLE)).toBeInTheDocument();
    expect(screen.getByText(LOADING)).toBeInTheDocument();
    expect(theSwitch()).toBeDisabled();

    await act(async () => answer({ vapidPublicKey: KEY }));
    expect(screen.getByText(HINT)).toBeInTheDocument();
    expect(screen.queryByText(LOADING)).not.toBeInTheDocument();
  });

  it.each([
    ["unsupported", UNSUPPORTED, () => {}],
    [
      "needs-install",
      NEEDS_INSTALL,
      () =>
        Object.defineProperty(navigator, "userAgent", {
          value: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)",
          configurable: true,
        }),
    ],
    [
      "denied",
      DENIED,
      () => {
        fake = installFakePush({ permission: "denied" });
      },
    ],
    [
      "load-failed",
      LOAD_FAILED,
      () => {
        fake = installFakePush();
        getConfig.mockRejectedValue(new ApiError("NETWORK_ERROR", "x"));
      },
    ],
  ])(
    "%s: shows its line instead of the hint, switch disabled",
    async (_s, line, arrange) => {
      arrange();
      renderSection();

      expect(await screen.findByText(line)).toBeInTheDocument();
      expect(screen.queryByText(HINT)).not.toBeInTheDocument();
      expect(theSwitch()).toBeDisabled();
      expect(theSwitch()).toHaveAttribute("aria-checked", "false");
    },
  );

  it("not-configured: renders nothing", async () => {
    fake = installFakePush();
    getConfig.mockResolvedValue(null);
    const { container } = renderSection();

    await waitFor(() => expect(container).toBeEmptyDOMElement());
    expect(screen.queryByText(SECTION_TITLE)).not.toBeInTheDocument();
  });

  it("off: an enabled, unchecked switch with the hint; clicking turns it on", async () => {
    fake = installFakePush();
    renderSection();
    await screen.findByText(HINT);
    await waitFor(() => expect(theSwitch()).toBeEnabled());
    expect(theSwitch()).toHaveAttribute("aria-checked", "false");
    expect(theSwitch()).toHaveAttribute("aria-busy", "false");

    fireEvent.click(theSwitch());

    await waitFor(() =>
      expect(theSwitch()).toHaveAttribute("aria-checked", "true"),
    );
    expect(theSwitch()).toBeEnabled();
    expect(register).toHaveBeenCalledTimes(1);
  });

  it("busy: disables the switch with aria-busy while a click is in flight", async () => {
    fake = installFakePush();
    let grant!: (v: NotificationPermission) => void;
    fake.notification.requestPermission.mockReturnValue(
      new Promise((r) => (grant = r)),
    );
    renderSection();
    await waitFor(() => expect(theSwitch()).toBeEnabled());

    fireEvent.click(theSwitch());

    expect(theSwitch()).toBeDisabled();
    expect(theSwitch()).toHaveAttribute("aria-busy", "true");
    expect(screen.getByText(HINT)).toBeInTheDocument();
    await act(async () => grant("default"));
    await waitFor(() => expect(theSwitch()).toBeEnabled());
  });

  it("on: a checked switch; clicking turns it off", async () => {
    fake = installFakePush({
      subscription: makeSubscription(ENDPOINT, KEY),
    });
    writePushMarker(USER, SERVER, ENDPOINT);
    renderSection();
    await waitFor(() =>
      expect(theSwitch()).toHaveAttribute("aria-checked", "true"),
    );
    expect(theSwitch()).toBeEnabled();

    fireEvent.click(theSwitch());

    await waitFor(() =>
      expect(theSwitch()).toHaveAttribute("aria-checked", "false"),
    );
    expect(remove).toHaveBeenCalledWith(USER, ENDPOINT);
  });

  it("turns off and stays clickable while the server has not answered the disable; turning on waits for it", async () => {
    fake = installFakePush({
      subscription: makeSubscription(ENDPOINT, KEY),
    });
    writePushMarker(USER, SERVER, ENDPOINT);
    let answer!: () => void;
    remove.mockReturnValueOnce(new Promise<void>((r) => (answer = r)));
    settlers.push(() => answer());
    renderSection();
    await waitFor(() =>
      expect(theSwitch()).toHaveAttribute("aria-checked", "true"),
    );

    fireEvent.click(theSwitch());

    await waitFor(() =>
      expect(theSwitch()).toHaveAttribute("aria-checked", "false"),
    );
    expect(theSwitch()).toBeEnabled();
    expect(theSwitch()).toHaveAttribute("aria-busy", "false");

    fireEvent.click(theSwitch());
    await act(() => new Promise((r) => setTimeout(r, 50)));

    expect(theSwitch()).toHaveAttribute("aria-busy", "true");
    expect(theSwitch()).toBeDisabled();
    expect(register).not.toHaveBeenCalled();

    await act(async () => answer());

    await waitFor(() =>
      expect(theSwitch()).toHaveAttribute("aria-checked", "true"),
    );
    expect(theSwitch()).toBeEnabled();
    expect(register).toHaveBeenCalledTimes(1);
  });

  it("shows a failed switch's error under the hint", async () => {
    fake = installFakePush();
    register.mockRejectedValue(new Error("boom"));
    renderSection();
    await waitFor(() => expect(theSwitch()).toBeEnabled());

    fireEvent.click(theSwitch());

    const error = await screen.findByText(ENABLE_FAILED);
    expect(error).toHaveClass("text-red-600");
    expect(screen.getByText(HINT)).toBeInTheDocument();
    expect(theSwitch()).toHaveAttribute("aria-checked", "false");
  });

  it("keeps the switch on with the disable error when both sides refuse, and retries on click", async () => {
    const sub = makeSubscription(ENDPOINT, KEY);
    fake = installFakePush({ subscription: sub });
    writePushMarker(USER, SERVER, ENDPOINT);
    sub.unsubscribe.mockResolvedValueOnce(false);
    remove.mockRejectedValueOnce(new Error("boom"));
    renderSection();
    await waitFor(() =>
      expect(theSwitch()).toHaveAttribute("aria-checked", "true"),
    );

    fireEvent.click(theSwitch());

    const error = await screen.findByText(DISABLE_FAILED);
    expect(error).toHaveClass("text-red-600");
    expect(screen.queryByText(ENABLE_FAILED)).not.toBeInTheDocument();
    expect(theSwitch()).toHaveAttribute("aria-checked", "true");
    expect(theSwitch()).toBeEnabled();

    fireEvent.click(theSwitch());

    await waitFor(() =>
      expect(theSwitch()).toHaveAttribute("aria-checked", "false"),
    );
    expect(remove).toHaveBeenCalledTimes(2);
    expect(sub.unsubscribe).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(DISABLE_FAILED)).not.toBeInTheDocument();
  });

  it("keeps the switch usable after a disable nobody answered within 10 s, and a retry turns it off", async () => {
    const sub = makeSubscription(ENDPOINT, KEY);
    fake = installFakePush({ subscription: sub });
    writePushMarker(USER, SERVER, ENDPOINT);
    sub.unsubscribe.mockReturnValueOnce(new Promise<boolean>(() => {}));
    let answer!: () => void;
    remove.mockReturnValueOnce(new Promise<void>((r) => (answer = r)));
    settlers.push(() => answer());
    renderSection();
    await waitFor(() =>
      expect(theSwitch()).toHaveAttribute("aria-checked", "true"),
    );
    // Fake timers from here on: no waitFor / findBy* below (see .claude/rules/test.md).
    vi.useFakeTimers();

    fireEvent.click(theSwitch());
    await act(() => vi.advanceTimersByTimeAsync(9_999));
    expect(theSwitch()).toHaveAttribute("aria-busy", "true");

    await act(() => vi.advanceTimersByTimeAsync(1));

    expect(screen.getByText(DISABLE_FAILED)).toHaveClass("text-red-600");
    expect(theSwitch()).toHaveAttribute("aria-checked", "true");
    expect(theSwitch()).toHaveAttribute("aria-busy", "false");
    expect(theSwitch()).toBeEnabled();

    fireEvent.click(theSwitch());
    await act(() => vi.advanceTimersByTimeAsync(0));

    expect(theSwitch()).toHaveAttribute("aria-checked", "false");
    expect(theSwitch()).toBeEnabled();
    expect(screen.queryByText(DISABLE_FAILED)).not.toBeInTheDocument();
    expect(remove).toHaveBeenCalledTimes(2);
    expect(sub.unsubscribe).toHaveBeenCalledTimes(2);
  });

  it("keeps the switch usable after a disable whose subscription lookup never answered, and a retry turns it off", async () => {
    const sub = makeSubscription(ENDPOINT, KEY);
    fake = installFakePush({ subscription: sub });
    writePushMarker(USER, SERVER, ENDPOINT);
    renderSection();
    await waitFor(() =>
      expect(theSwitch()).toHaveAttribute("aria-checked", "true"),
    );
    fake.pushManager.getSubscription.mockReturnValueOnce(new Promise(() => {}));
    // Fake timers from here on: no waitFor / findBy* below (see .claude/rules/test.md).
    vi.useFakeTimers();

    fireEvent.click(theSwitch());
    await act(() => vi.advanceTimersByTimeAsync(9_999));
    expect(theSwitch()).toHaveAttribute("aria-busy", "true");

    await act(() => vi.advanceTimersByTimeAsync(1));

    expect(screen.getByText(DISABLE_FAILED)).toHaveClass("text-red-600");
    expect(theSwitch()).toHaveAttribute("aria-checked", "true");
    expect(theSwitch()).toBeEnabled();
    expect(remove).not.toHaveBeenCalled();

    fireEvent.click(theSwitch());
    await act(() => vi.advanceTimersByTimeAsync(0));

    expect(theSwitch()).toHaveAttribute("aria-checked", "false");
    expect(theSwitch()).toBeEnabled();
    expect(screen.queryByText(DISABLE_FAILED)).not.toBeInTheDocument();
    expect(remove).toHaveBeenCalledTimes(1);
    expect(sub.unsubscribe).toHaveBeenCalledTimes(1);
  });

  it("collapses and keeps the switch state when reopened", async () => {
    fake = installFakePush({
      subscription: makeSubscription(ENDPOINT, KEY),
    });
    writePushMarker(USER, SERVER, ENDPOINT);
    renderSection();
    await waitFor(() =>
      expect(theSwitch()).toHaveAttribute("aria-checked", "true"),
    );
    const header = screen.getByRole("button", { name: SECTION_TITLE });

    fireEvent.click(header);
    expect(header).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("switch")).not.toBeInTheDocument();

    fireEvent.click(header);
    expect(theSwitch()).toHaveAttribute("aria-checked", "true");
    expect(getConfig).toHaveBeenCalledTimes(1);
  });
});
