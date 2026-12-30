import {
  render,
  screen,
  fireEvent,
  waitFor,
  act,
} from "@testing-library/react";
import {
  describe,
  it,
  expect,
  vi,
  beforeEach,
  afterEach,
  onTestFinished,
} from "vitest";
import { SYNC_CODE_HOST_SETTLE_DELAY_MS } from "moo-family-bookshelf-shared/api/syncCodeHost";
import { Onboarding, OnboardingProps } from "@/dialog/Onboarding";
import {
  BoolFlag,
  validateEndpointUrl,
  type ApiClient,
  type BookEntry,
} from "@/api/client";
import { scrapeUserEmail } from "@/content/scraper";
import {
  API_ENDPOINT_KEY,
  DECLINED_FAMILY_ENDPOINT_KEY,
  DEFAULT_API_ENDPOINT,
  FAMILY_ID_KEY,
  PERSONAL_BOOKS_CACHE_KEY,
  USER_ID_KEY,
} from "@/constants";
import { encodeSyncCode } from "moo-family-bookshelf-shared/crypto/syncCode";
import { verificationLockedMessage } from "@/dialog/verificationMessages";
import { encodePersonalBooksCache } from "@/dialog/personalBooksCache";
import { NO_HOST_CODE, SPOOFED_CODE } from "../helpers/syncCodeHostFixtures";
import { consentAndStart, consentCheckbox } from "./helpers/consent";

import { webcrypto } from "node:crypto";

/**
 * Onboarding container: the welcome → create / join / recovery flows, endpoint adoption, and the
 * server disclosures (SyncCodeHostNote) shown along the way.
 *
 * Lockout timing: the retryAfter test freezes Date.now only. The lockout line re-renders from
 * Date.now() once a second and this file's fake clock auto-advances with real time
 * (shouldAdvanceTime), so a join flow taking over a second would tick 90 → 89 and flake the exact
 * copy assertion; the timer machinery clickStartAndWait drives keeps advancing normally.
 *
 * @host refusal: the refusal is the whole attack. A server that FAILS the join has proven nothing,
 * yet an adopted endpoint outlives the attempt. Left in force it would still be the address when the
 * user gives up and presses 建立家庭 — shipping the userId, the token that create issues and the
 * entire personal book list (unshared books included) to that host, which would then be baked into
 * the sync code handed to the rest of the family.
 *
 * Verification challenge disclosure: the challenge REPLACES the join screen, taking that screen's
 * `@host` disclosure with it — precisely when the user is asked to hand a PIN/pattern to whichever
 * server the sync code named. So the challenge carries its own note, and its verdict comes from the
 * endpoint the client has ACTUALLY adopted (never from input text): a sync-code join has already
 * applied its `@host` by the time the challenge opens, while a create/lookup challenge is still on
 * the official default and must stay silent. The copy follows the same boundary — no sync code is
 * visible there, so the note drops the join screens' "此同步碼" lead-in (`variant="verify"`).
 *
 * Container disclosure: the onboarding CONTAINER carries a note of its own, above whichever step is
 * showing. Every button underneath it — create, join, recovery — hits the ADOPTED endpoint, and until
 * it existed nothing on the welcome or join screen said which server that is: the join screen's note
 * only ever described the code being TYPED, so a self-hoster whose client already pointed at a custom
 * Worker could not see that from the screen they act on. Its verdict comes from
 * `classifyAdoptedEndpoint` (dialog/adoptedEndpoint.ts) — the endpoint the client actually holds,
 * never input text — so it cannot vouch for an address the user has not accepted, and it says nothing
 * on the official default (docs/architecture.md → 揭露採用中的伺服器位址, invariant 2).
 * `verify-prompt` is the one state it is withheld from: that screen renders the same component
 * with its own lead-in, and two notes naming one address in two tenses is exactly the noise that
 * teaches a user to scroll past both. The lead-in
 * literals are reached by rendering the real Onboarding → real SyncCodeHostNote → real shared copy
 * map, so the lead-in a wrong `variant` would produce fails here; the literals only name what is
 * expected.
 *
 * Two notes on the join screen: they legitimately coexist and answer DIFFERENT questions about
 * DIFFERENT addresses — "which server am I on now" vs "which server does this pasted code point at".
 * Pinning both catches either wire crossing: the container fed the typed text (the spoof-vouching bug
 * adoptedEndpoint.ts exists to prevent) or the join note fed the adopted endpoint. Both collapse the
 * pair onto one address, and both would still look plausible on screen.
 *
 * Same-address suppression: the one case where that pair collapses into noise is the join note
 * naming the VERY SAME address as the container, so the user reads two amber lines about one fact —
 * which teaches them to skim the whole note family, including the time it matters. The container's
 * note stands down there, and only there. Each test pins one edge of that "only there": suppression
 * fires on two ALREADY-VALIDATED canonicals being byte-equal (never on raw text, so the codes are
 * deliberately spelled differently from the adopted endpoint — raw-text equality would fail and the
 * repeated note would survive), it is a function of the CURRENT input, and it never fires on a screen
 * that renders no typed-code note of its own. Typed text may HIDE a note whose content it exactly
 * reproduces; it may never change what a note says nor make one appear (docs/architecture.md →
 * 揭露採用中的伺服器位址, invariant 1). On an `invalid` verdict the two notes say "this code's server is unsafe" and "you are
 * currently on nas.example.com", so they must coexist: suppressing there would drop the only line
 * naming where the buttons below would go, at the moment the user is warned off the typed address.
 *
 * Copy sync code: the 已複製 reset is a 2s timer armed by the copy click, and closing the dialog
 * inside that window must cancel it — a bare `setTimeout(() => setCopied(false), 2000)` would fire on
 * a component that is gone; useTimedFlag's unmount cleanup does the cancelling. restoreClearTimeout
 * undoes that test's clearTimeout spy, and must run BEFORE the outer afterEach's
 * `vi.useRealTimers()`: the spy wraps the FAKE clearTimeout, so restoring after the clock swap would
 * strand the fake on globalThis for every later test. Vitest runs a nested suite's afterEach ahead of
 * its parent's, which is exactly that order.
 */

beforeAll(() => {
  if (!globalThis.crypto?.subtle) {
    Object.defineProperty(globalThis, "crypto", {
      value: webcrypto,
      writable: true,
    });
  }
});

// Mock the shared crypto/hash module (the deriveUserId Extension and PWA both import): its
// crypto.subtle competes with fake timers in the test environment, causing CI flakes.
vi.mock("moo-family-bookshelf-shared/crypto/hash", () => ({
  deriveUserId: vi.fn().mockResolvedValue("a".repeat(64)),
  sha256Hex: vi.fn().mockResolvedValue("b".repeat(64)),
}));

// Mock the scraper module
vi.mock("@/content/scraper", () => ({
  scrapeUserEmail: vi.fn().mockReturnValue("test@example.com"),
  scrapeDisplayName: vi.fn().mockReturnValue("Test User"),
  scrapeBooks: vi.fn().mockResolvedValue([]),
}));

// The pre-upload account re-check (#281) navigates `#/me` again (another
// 1500ms); here it is the confirmed account. Covered in useAutoSetup.test.ts.
vi.mock("@/dialog/accountIdentityCheck", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/dialog/accountIdentityCheck")>()),
  verifyAccountIdentity: vi.fn().mockResolvedValue("match"),
}));

function createMockApiClient(
  overrides: Partial<ApiClient> = {},
  initialEndpoint = "https://test.workers.dev",
): ApiClient {
  // Mirrors the real client: setEndpoint canonicalizes through the shared validator and getEndpoint
  // reports it back, so the join path persists — and the verify screen discloses — what production would.
  let endpoint = validateEndpointUrl(initialEndpoint);
  return {
    lookupUser: vi
      .fn()
      .mockResolvedValue({ data: { existingFamilyId: null, memberCount: 0 } }),
    createFamily: vi.fn().mockResolvedValue({
      data: {
        familyId: "fam-123",
        members: ["user-1"],
        createdAt: "2026-01-01",
      },
    }),
    joinFamily: vi.fn().mockResolvedValue({ data: { ok: true } }),
    leaveFamily: vi.fn(),
    getPersonalBooks: vi.fn().mockResolvedValue({ data: null }),
    updatePersonalBooks: vi.fn().mockResolvedValue({ data: { ok: true } }),
    getFamilyMembers: vi.fn().mockResolvedValue({
      data: {
        familyId: "fam-123",
        members: ["user-1"],
        createdAt: "2026-01-01",
      },
    }),
    getFamilyBookshelf: vi.fn(),
    getVerifyMethod: vi
      .fn()
      .mockResolvedValue({ data: { method: "pin", prompted: 0 } }),
    getEndpoint: vi.fn(() => endpoint),
    setEndpoint: vi.fn((url: string) => {
      endpoint = validateEndpointUrl(url);
    }),
    setAuthToken: vi.fn(),
    updateFamilyEndpoint: vi.fn().mockResolvedValue({ data: { ok: true } }),
    ...overrides,
  } as unknown as ApiClient;
}

function renderOnboarding(props: Partial<OnboardingProps> = {}) {
  const defaultProps: OnboardingProps = {
    onFamilyJoined: vi.fn(),
    apiClient: createMockApiClient(),
  };
  return render(<Onboarding {...defaultProps} {...props} />);
}

/** Flush microtask queue */
function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
    vi.advanceTimersByTime(0);
  });
}

describe("Onboarding", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ shouldAdvanceTime: true });

    // Restore default scraper mock
    vi.mocked(scrapeUserEmail).mockReturnValue("test@example.com");

    // Reset chrome.storage.local mock — handle both callback-based and promise-based calls
    vi.mocked(chrome.storage.local.get).mockImplementation(
      (
        _keys: unknown,
        callback?: (result: Record<string, unknown>) => void,
      ) => {
        if (typeof callback === "function") {
          callback({});
        }
        return Promise.resolve({}) as unknown as void;
      },
    );
    vi.mocked(chrome.storage.local.set).mockImplementation(() => {
      return Promise.resolve();
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /** Agree, click the start button and wait the start flow out. */
  async function clickStartAndWait() {
    consentAndStart();
    await drainStartFlow();
  }

  /** Advance timers enough to complete the navigateAndRun flow (1500ms timeout + microtasks). */
  async function drainStartFlow() {
    // handleStart → scrapeProfile → navigateAndRun sets location.hash then calls wait(1500);
    // let the microtask chain progress while advancing timers.
    for (let i = 0; i < 5; i++) {
      await act(async () => {
        vi.advanceTimersByTime(500);
        await flushMicrotasks();
      });
    }
  }

  it("renders welcome state with '開始使用' button on first load", () => {
    renderOnboarding();

    expect(screen.getByText("歡迎使用家庭書櫃")).toBeInTheDocument();
    expect(screen.getByText("開始使用")).toBeInTheDocument();
    expect(
      screen.getByText(/一鍵開始，自動同步你的讀墨帳號與書單/),
    ).toBeInTheDocument();
  });

  it("reads and sends nothing when the start button is pressed without consent", async () => {
    const apiClient = createMockApiClient();
    renderOnboarding({ apiClient });

    fireEvent.click(screen.getByText("開始使用"));
    await drainStartFlow();

    expect(scrapeUserEmail).not.toHaveBeenCalled();
    expect(apiClient.lookupUser).not.toHaveBeenCalled();
    expect(screen.queryByTestId("loading-overlay")).not.toBeInTheDocument();

    // The same press goes through once the user agreed.
    await clickStartAndWait();
    expect(scrapeUserEmail).toHaveBeenCalled();
    expect(apiClient.lookupUser).toHaveBeenCalled();
  });

  it("asks for consent again after coming back to the welcome screen", async () => {
    vi.mocked(scrapeUserEmail).mockReturnValue(null);
    renderOnboarding();
    await clickStartAndWait();
    expect(screen.getByText("發生錯誤")).toBeInTheDocument();

    fireEvent.click(screen.getByText("重試"));

    expect(consentCheckbox()).not.toBeChecked();
    expect(screen.getByText("開始使用")).toBeDisabled();
  });

  it("does not show the old '前往個人帳戶頁面' link", () => {
    renderOnboarding();

    expect(screen.queryByText("前往個人帳戶頁面")).not.toBeInTheDocument();
  });

  it("shows loading overlay when '開始使用' is clicked", async () => {
    renderOnboarding();

    // Click start — overlay should appear before timer advances
    await act(async () => {
      consentAndStart();
      // Let the setPhase("scraping-profile") microtask run
      await flushMicrotasks();
    });

    expect(screen.getByTestId("loading-overlay")).toBeInTheDocument();
    expect(screen.getByText("正在取得帳號資訊...")).toBeInTheDocument();

    // Clean up by completing the flow
    for (let i = 0; i < 5; i++) {
      await act(async () => {
        vi.advanceTimersByTime(500);
        await flushMicrotasks();
      });
    }
  });

  it("transitions to idle state after successful profile scrape", async () => {
    renderOnboarding();

    await clickStartAndWait();

    await waitFor(() => {
      expect(screen.getByText("建立家庭書櫃")).toBeInTheDocument();
      expect(screen.getByText("加入家庭書櫃")).toBeInTheDocument();
    });
  });

  it("shows error when profile scrape fails to find email", async () => {
    vi.mocked(scrapeUserEmail).mockReturnValue(null);

    renderOnboarding();

    await clickStartAndWait();

    await waitFor(() => {
      expect(screen.getByText("發生錯誤")).toBeInTheDocument();
      expect(screen.getByText(/無法取得帳號信箱/)).toBeInTheDocument();
    });
  });

  it("join button is disabled when sync code input is empty", async () => {
    renderOnboarding();

    await clickStartAndWait();

    await waitFor(() => {
      const joinBtn = screen.getByText("加入家庭書櫃");
      expect(joinBtn).toBeDisabled();
    });
  });

  it("shows error state on API failure during create", async () => {
    const mockApi = createMockApiClient({
      createFamily: vi.fn().mockResolvedValue({
        error: { code: "INTERNAL_ERROR", message: "伺服器錯誤" },
      }),
    });

    renderOnboarding({ apiClient: mockApi });

    await clickStartAndWait();

    await waitFor(() => {
      expect(screen.getByText("建立家庭書櫃")).toBeInTheDocument();
    });

    await act(async () => {
      fireEvent.click(screen.getByText("建立家庭書櫃"));
    });

    await waitFor(() => {
      expect(screen.getByText("發生錯誤")).toBeInTheDocument();
      expect(screen.getByText("伺服器錯誤")).toBeInTheDocument();
    });
  });

  it("retry from error returns to welcome if no email", async () => {
    vi.mocked(scrapeUserEmail).mockReturnValue(null);

    renderOnboarding();

    await clickStartAndWait();

    await waitFor(() => {
      expect(screen.getByText("發生錯誤")).toBeInTheDocument();
    });

    await act(async () => {
      fireEvent.click(screen.getByText("重試"));
    });

    expect(screen.getByText("開始使用")).toBeInTheDocument();
  });

  it("retry from error returns to idle if email was already captured", async () => {
    const mockApi = createMockApiClient({
      createFamily: vi.fn().mockResolvedValue({
        error: { code: "INTERNAL_ERROR", message: "伺服器錯誤" },
      }),
    });

    renderOnboarding({ apiClient: mockApi });

    // Complete start flow to capture email
    await clickStartAndWait();

    await waitFor(() => {
      expect(screen.getByText("建立家庭書櫃")).toBeInTheDocument();
    });

    // Create fails with error
    await act(async () => {
      fireEvent.click(screen.getByText("建立家庭書櫃"));
    });

    await waitFor(() => {
      expect(screen.getByText("發生錯誤")).toBeInTheDocument();
      expect(screen.getByText("伺服器錯誤")).toBeInTheDocument();
    });

    // Retry should go back to idle (not welcome) because email is known
    await act(async () => {
      fireEvent.click(screen.getByText("重試"));
    });

    await waitFor(() => {
      expect(screen.getByText("建立家庭書櫃")).toBeInTheDocument();
    });
  });

  describe("handleCreate flow", () => {
    it("generates key, creates family, stores auth token, and shows created view", async () => {
      const onFamilyJoined = vi.fn();
      const mockApi = createMockApiClient({
        createFamily: vi.fn().mockResolvedValue({
          data: {
            familyId: "fam-new-123",
            members: ["user-1"],
            createdAt: "2026-01-01",
            authToken: "auth-token-abc",
          },
        }),
      });

      renderOnboarding({ onFamilyJoined, apiClient: mockApi });

      await clickStartAndWait();

      await waitFor(() => {
        expect(screen.getByText("建立家庭書櫃")).toBeInTheDocument();
      });

      await act(async () => {
        fireEvent.click(screen.getByText("建立家庭書櫃"));
        await flushMicrotasks();
      });

      // Wait for the async create flow to complete
      await waitFor(() => {
        expect(screen.getByText("家庭書櫃已建立")).toBeInTheDocument();
      });

      // Should have called createFamily
      expect(mockApi.createFamily).toHaveBeenCalled();

      // Should have stored authToken
      expect(chrome.storage.local.set).toHaveBeenCalled();

      // Should show sync code and copy/continue buttons
      expect(screen.getByText("複製同步碼")).toBeInTheDocument();
      expect(screen.getByText("繼續")).toBeInTheDocument();
    });

    it("shows error when lookupUser fails", async () => {
      const mockApi = createMockApiClient({
        lookupUser: vi.fn().mockResolvedValue({
          error: { code: "INTERNAL_ERROR", message: "Lookup failed" },
        }),
      });

      renderOnboarding({ apiClient: mockApi });

      await clickStartAndWait();

      await waitFor(() => {
        expect(screen.getByText("建立家庭書櫃")).toBeInTheDocument();
      });

      await act(async () => {
        fireEvent.click(screen.getByText("建立家庭書櫃"));
      });

      await waitFor(() => {
        expect(screen.getByText("發生錯誤")).toBeInTheDocument();
        expect(screen.getByText("無法驗證帳號，請重試。")).toBeInTheDocument();
      });
    });

    it("shows error when createFamily returns no data", async () => {
      const mockApi = createMockApiClient({
        createFamily: vi.fn().mockResolvedValue({
          data: null,
        }),
      });

      renderOnboarding({ apiClient: mockApi });

      await clickStartAndWait();

      await waitFor(() => {
        expect(screen.getByText("建立家庭書櫃")).toBeInTheDocument();
      });

      await act(async () => {
        fireEvent.click(screen.getByText("建立家庭書櫃"));
      });

      await waitFor(() => {
        expect(screen.getByText("發生錯誤")).toBeInTheDocument();
        expect(screen.getByText("伺服器未回傳資料")).toBeInTheDocument();
      });
    });

    it("handles exception during create flow", async () => {
      const mockApi = createMockApiClient({
        createFamily: vi.fn().mockRejectedValue(new Error("Network failure")),
      });

      renderOnboarding({ apiClient: mockApi });

      await clickStartAndWait();

      await waitFor(() => {
        expect(screen.getByText("建立家庭書櫃")).toBeInTheDocument();
      });

      await act(async () => {
        fireEvent.click(screen.getByText("建立家庭書櫃"));
      });

      await waitFor(() => {
        expect(screen.getByText("發生錯誤")).toBeInTheDocument();
        expect(screen.getByText("Network failure")).toBeInTheDocument();
      });
    });
  });

  describe("handleJoin flow", () => {
    it("validates sync code and joins family", async () => {
      const onFamilyJoined = vi.fn();
      const mockApi = createMockApiClient({
        joinFamily: vi.fn().mockResolvedValue({
          data: {
            familyId: "abcd-efgh",
            members: [],
            createdAt: "2026-01-01",
            authToken: "join-token",
          },
        }),
      });

      renderOnboarding({ onFamilyJoined, apiClient: mockApi });

      await clickStartAndWait();

      await waitFor(() => {
        expect(
          screen.getByPlaceholderText("輸入家庭同步碼"),
        ).toBeInTheDocument();
      });

      // Enter a valid sync code
      fireEvent.change(screen.getByPlaceholderText("輸入家庭同步碼"), {
        target: { value: "moo-abcd-efgh-someEncryptionKey" },
      });

      await act(async () => {
        fireEvent.click(screen.getByText("加入家庭書櫃"));
        // Drain handleJoin → performJoin → autoSetup.syncBooks (keyFingerprint included) in one pass; a
        // fixed iteration count grows fragile as awaits are added to production code.
        await vi.runAllTimersAsync();
      });

      await waitFor(() => {
        expect(mockApi.joinFamily).toHaveBeenCalled();
        expect(onFamilyJoined).toHaveBeenCalledWith(
          "abcd-efgh",
          expect.any(String),
        );
      });
    });

    it("shows error for invalid sync code format", async () => {
      renderOnboarding();

      await clickStartAndWait();

      await waitFor(() => {
        expect(
          screen.getByPlaceholderText("輸入家庭同步碼"),
        ).toBeInTheDocument();
      });

      fireEvent.change(screen.getByPlaceholderText("輸入家庭同步碼"), {
        target: { value: "invalid-code" },
      });

      await act(async () => {
        fireEvent.click(screen.getByText("加入家庭書櫃"));
      });

      await waitFor(() => {
        expect(screen.getByText("發生錯誤")).toBeInTheDocument();
        expect(screen.getByText(/同步碼格式錯誤/)).toBeInTheDocument();
      });
    });

    it("shows error when joinFamily API fails", async () => {
      const mockApi = createMockApiClient({
        joinFamily: vi.fn().mockResolvedValue({
          error: { code: "FAMILY_FULL", message: "家庭成員已滿" },
        }),
      });

      renderOnboarding({ apiClient: mockApi });

      await clickStartAndWait();

      await waitFor(() => {
        expect(
          screen.getByPlaceholderText("輸入家庭同步碼"),
        ).toBeInTheDocument();
      });

      fireEvent.change(screen.getByPlaceholderText("輸入家庭同步碼"), {
        target: { value: "moo-abcd-efgh-validKey123" },
      });

      await act(async () => {
        fireEvent.click(screen.getByText("加入家庭書櫃"));
      });

      await waitFor(() => {
        expect(screen.getByText("發生錯誤")).toBeInTheDocument();
        expect(screen.getByText("家庭成員已滿")).toBeInTheDocument();
      });
    });

    // Note: the join flow no longer calls lookupUser — it hashes client-side
    // via deriveUserId, so there is no server-side hash failure path to test.
  });

  describe("handleContinueAfterCreate when sync fails", () => {
    it("calls onFamilyJoined even when book sync fails", async () => {
      const onFamilyJoined = vi.fn();
      const mockApi = createMockApiClient({
        createFamily: vi.fn().mockResolvedValue({
          data: {
            familyId: "fam-sync-fail",
            members: ["user-1"],
            createdAt: "2026-01-01",
            authToken: "token-abc",
          },
        }),
        // getPersonalBooks is called during syncBooks — make it fail
        getPersonalBooks: vi.fn().mockRejectedValue(new Error("sync boom")),
      });

      renderOnboarding({ onFamilyJoined, apiClient: mockApi });

      await clickStartAndWait();

      await waitFor(() => {
        expect(screen.getByText("建立家庭書櫃")).toBeInTheDocument();
      });

      // Create family
      await act(async () => {
        fireEvent.click(screen.getByText("建立家庭書櫃"));
        await flushMicrotasks();
      });

      await waitFor(() => {
        expect(screen.getByText("家庭書櫃已建立")).toBeInTheDocument();
      });

      // Click continue — syncBooks will fail but onFamilyJoined should still be called
      await act(async () => {
        fireEvent.click(screen.getByText("繼續"));
        for (let i = 0; i < 10; i++) {
          vi.advanceTimersByTime(500);
          await flushMicrotasks();
        }
      });

      await waitFor(() => {
        expect(onFamilyJoined).toHaveBeenCalledWith(
          "fam-sync-fail",
          expect.any(String),
        );
      });
    });
  });

  describe("handleJoin with custom API endpoint", () => {
    /** An `@host` sync code is an explicit server choice: joining persists it with a direct storage.local write. */
    it("persists the endpoint when the sync code contains @host", async () => {
      const onFamilyJoined = vi.fn();
      const mockApi = createMockApiClient({
        joinFamily: vi.fn().mockResolvedValue({
          data: {
            familyId: "abcd-efgh",
            members: [],
            createdAt: "2026-01-01",
            authToken: "join-token",
          },
        }),
      });

      renderOnboarding({ onFamilyJoined, apiClient: mockApi });

      await clickStartAndWait();

      await waitFor(() => {
        expect(
          screen.getByPlaceholderText("輸入家庭同步碼"),
        ).toBeInTheDocument();
      });

      // Enter a sync code with @host suffix
      fireEvent.change(screen.getByPlaceholderText("輸入家庭同步碼"), {
        target: { value: "moo-abcd-efgh-someKey123@https://custom.api.dev" },
      });

      await act(async () => {
        fireEvent.click(screen.getByText("加入家庭書櫃"));
        for (let i = 0; i < 10; i++) {
          vi.advanceTimersByTime(500);
          await flushMicrotasks();
        }
      });

      await waitFor(() => {
        // The direct storage write is what makes the choice stick.
        expect(chrome.storage.local.set).toHaveBeenCalledWith({
          [API_ENDPOINT_KEY]: "https://custom.api.dev",
        });
        // Also verify the API client endpoint was updated
        expect(mockApi.setEndpoint).toHaveBeenCalledWith(
          "https://custom.api.dev",
        );
      });
      // Pasting an @host code is an explicit acceptance, so any earlier refusal
      // of that endpoint is dropped.
      expect(chrome.storage.local.remove).toHaveBeenCalledWith([
        DECLINED_FAMILY_ENDPOINT_KEY,
      ]);
    });

    /** A server that FAILS the join has proven nothing, yet an adopted endpoint would outlive the attempt
     *  and receive the next 建立家庭's userId, token and book list. See the file header, "@host refusal". */
    it("hands the endpoint back and persists nothing when the @host server refuses the join", async () => {
      const onFamilyJoined = vi.fn();
      const mockApi = createMockApiClient({
        joinFamily: vi.fn().mockResolvedValue({
          error: { code: "FAMILY_NOT_FOUND", message: "找不到這個家庭" },
        }),
      });

      renderOnboarding({ onFamilyJoined, apiClient: mockApi });

      await clickStartAndWait();

      await waitFor(() => {
        expect(
          screen.getByPlaceholderText("輸入家庭同步碼"),
        ).toBeInTheDocument();
      });

      fireEvent.change(screen.getByPlaceholderText("輸入家庭同步碼"), {
        target: { value: "moo-abcd-efgh@https://attacker.example" },
      });

      await act(async () => {
        fireEvent.click(screen.getByText("加入家庭書櫃"));
        for (let i = 0; i < 10; i++) {
          vi.advanceTimersByTime(500);
          await flushMicrotasks();
        }
      });

      // The refusal reaches the user…
      await waitFor(() => {
        expect(screen.getByText("找不到這個家庭")).toBeInTheDocument();
      });
      expect(onFamilyJoined).not.toHaveBeenCalled();

      // …the endpoint was adopted for the request, then handed back.
      expect(mockApi.setEndpoint).toHaveBeenCalledWith(
        "https://attacker.example",
      );
      expect(mockApi.getEndpoint()).toBe("https://test.workers.dev");

      // Nothing durable was written, so a reload lands on the same endpoint.
      expect(chrome.storage.local.set).not.toHaveBeenCalledWith(
        expect.objectContaining({ [API_ENDPOINT_KEY]: expect.anything() }),
      );
      expect(chrome.storage.local.remove).not.toHaveBeenCalledWith([
        DECLINED_FAMILY_ENDPOINT_KEY,
      ]);
    });
  });

  describe("handleJoin when sync fails after join", () => {
    it("calls onFamilyJoined even when book sync fails after successful join", async () => {
      const onFamilyJoined = vi.fn();
      const mockApi = createMockApiClient({
        joinFamily: vi.fn().mockResolvedValue({
          data: {
            familyId: "abcd-efgh",
            members: [],
            createdAt: "2026-01-01",
            authToken: "join-token",
          },
        }),
        // Make book sync fail
        getPersonalBooks: vi.fn().mockRejectedValue(new Error("sync failed")),
      });

      renderOnboarding({ onFamilyJoined, apiClient: mockApi });

      await clickStartAndWait();

      await waitFor(() => {
        expect(
          screen.getByPlaceholderText("輸入家庭同步碼"),
        ).toBeInTheDocument();
      });

      fireEvent.change(screen.getByPlaceholderText("輸入家庭同步碼"), {
        target: { value: "moo-abcd-efgh-someEncryptionKey" },
      });

      await act(async () => {
        fireEvent.click(screen.getByText("加入家庭書櫃"));
        await vi.runAllTimersAsync();
      });

      await waitFor(() => {
        // Despite sync failure, join succeeded so onFamilyJoined should be called
        expect(onFamilyJoined).toHaveBeenCalledWith(
          "abcd-efgh",
          expect.any(String),
        );
      });
    });
  });

  describe("personalBooksCache migration", () => {
    const cachedBooks: BookEntry[] = [
      {
        bookId: "book-cached-1",
        title: "快取書籍一",
        author: "作者X",
        isbn: "",
        coverUrl: "https://example.com/cached1.jpg",
        readmooUrl: "https://readmoo.com/book/book-cached-1",
        category: "",
        isShared: BoolFlag.TRUE,
      },
    ];

    // The userId the deriveUserId mock at the top of this file resolves to.
    const ONBOARDING_USER_ID = "a".repeat(64);

    function setupCacheMock(
      cache: BookEntry[] | null,
      owner: string = ONBOARDING_USER_ID,
    ) {
      vi.mocked(chrome.storage.local.get).mockImplementation(
        (
          keys: unknown,
          callback?: (result: Record<string, unknown>) => void,
        ) => {
          const keyArr = Array.isArray(keys)
            ? keys
            : typeof keys === "string"
              ? [keys]
              : [];
          const result: Record<string, unknown> = {};
          if (cache && keyArr.includes(PERSONAL_BOOKS_CACHE_KEY)) {
            result[PERSONAL_BOOKS_CACHE_KEY] = encodePersonalBooksCache(
              owner,
              cache,
            );
          }
          if (typeof callback === "function") {
            callback(result);
          }
          return Promise.resolve(result) as unknown as void;
        },
      );
    }

    it("migrates cached books when creating a new family", async () => {
      const mockApi = createMockApiClient({
        createFamily: vi.fn().mockResolvedValue({
          data: {
            familyId: "fam-migrate-1",
            members: ["user-1"],
            createdAt: "2026-01-01",
            authToken: "auth-token-migrate",
          },
        }),
      });

      setupCacheMock(cachedBooks);

      renderOnboarding({ apiClient: mockApi });

      await clickStartAndWait();

      await waitFor(() => {
        expect(screen.getByText("建立家庭書櫃")).toBeInTheDocument();
      });

      await act(async () => {
        fireEvent.click(screen.getByText("建立家庭書櫃"));
        await flushMicrotasks();
      });

      await waitFor(() => {
        expect(screen.getByText("家庭書櫃已建立")).toBeInTheDocument();
      });

      // Migration calls updatePersonalBooks with the mocked deriveUserId value as userId — which also
      // proves the module-level hash mock above really intercepts the production import.
      expect(mockApi.updatePersonalBooks).toHaveBeenCalledWith(
        ONBOARDING_USER_ID, // userId (from the mocked deriveUserId)
        expect.objectContaining({
          schemaVersion: 1,
          books: cachedBooks,
        }),
      );

      // Cache should be removed after successful migration
      expect(chrome.storage.local.remove).toHaveBeenCalledWith([
        PERSONAL_BOOKS_CACHE_KEY,
      ]);
    });

    it("migrates cached books when joining a family", async () => {
      const mockApi = createMockApiClient({
        joinFamily: vi.fn().mockResolvedValue({
          data: {
            familyId: "abcd-efgh",
            members: [],
            createdAt: "2026-01-01",
            authToken: "join-token-migrate",
          },
        }),
      });

      setupCacheMock(cachedBooks);

      renderOnboarding({ apiClient: mockApi });

      await clickStartAndWait();

      await waitFor(() => {
        expect(
          screen.getByPlaceholderText("輸入家庭同步碼"),
        ).toBeInTheDocument();
      });

      fireEvent.change(screen.getByPlaceholderText("輸入家庭同步碼"), {
        target: { value: "moo-abcd-efgh-someEncryptionKey" },
      });

      await act(async () => {
        fireEvent.click(screen.getByText("加入家庭書櫃"));
        for (let i = 0; i < 10; i++) {
          vi.advanceTimersByTime(500);
          await flushMicrotasks();
        }
      });

      await waitFor(() => {
        expect(mockApi.joinFamily).toHaveBeenCalled();
      });

      // Migration should have uploaded cached books
      expect(mockApi.updatePersonalBooks).toHaveBeenCalledWith(
        ONBOARDING_USER_ID,
        expect.objectContaining({
          schemaVersion: 1,
          books: cachedBooks,
        }),
      );

      // Cache should be removed
      expect(chrome.storage.local.remove).toHaveBeenCalledWith([
        PERSONAL_BOOKS_CACHE_KEY,
      ]);
    });

    it("skips migration when no cache exists", async () => {
      const mockApi = createMockApiClient({
        createFamily: vi.fn().mockResolvedValue({
          data: {
            familyId: "fam-no-cache",
            members: ["user-1"],
            createdAt: "2026-01-01",
            authToken: "auth-token-no-cache",
          },
        }),
      });

      // No cache
      setupCacheMock(null);

      renderOnboarding({ apiClient: mockApi });

      await clickStartAndWait();

      await waitFor(() => {
        expect(screen.getByText("建立家庭書櫃")).toBeInTheDocument();
      });

      await act(async () => {
        fireEvent.click(screen.getByText("建立家庭書櫃"));
        await flushMicrotasks();
      });

      await waitFor(() => {
        expect(screen.getByText("家庭書櫃已建立")).toBeInTheDocument();
      });

      // updatePersonalBooks should NOT have been called for migration
      expect(mockApi.updatePersonalBooks).not.toHaveBeenCalled();
    });

    it("never uploads a cache another account left behind, and deletes it (#272)", async () => {
      const mockApi = createMockApiClient({
        createFamily: vi.fn().mockResolvedValue({
          data: {
            familyId: "fam-foreign-cache",
            members: ["user-1"],
            createdAt: "2026-01-01",
            authToken: "auth-token-foreign",
          },
        }),
      });

      // Same seed as the "migrates" cases above, but owned by another account.
      setupCacheMock(cachedBooks, "f".repeat(64));

      renderOnboarding({ apiClient: mockApi });

      await clickStartAndWait();

      await waitFor(() => {
        expect(screen.getByText("建立家庭書櫃")).toBeInTheDocument();
      });

      await act(async () => {
        fireEvent.click(screen.getByText("建立家庭書櫃"));
        await flushMicrotasks();
      });

      await waitFor(() => {
        expect(screen.getByText("家庭書櫃已建立")).toBeInTheDocument();
      });

      expect(mockApi.updatePersonalBooks).not.toHaveBeenCalled();
      expect(chrome.storage.local.remove).toHaveBeenCalledWith([
        PERSONAL_BOOKS_CACHE_KEY,
      ]);
    });

    it("keeps the cache for a later retry when the migration upload fails (#328)", async () => {
      const mockApi = createMockApiClient({
        createFamily: vi.fn().mockResolvedValue({
          data: {
            familyId: "fam-fail-migrate",
            members: ["user-1"],
            createdAt: "2026-01-01",
            authToken: "auth-token-fail",
          },
        }),
        // Make migration upload fail
        updatePersonalBooks: vi
          .fn()
          .mockRejectedValue(new Error("Upload failed")),
      });

      setupCacheMock(cachedBooks);

      renderOnboarding({ apiClient: mockApi });

      await clickStartAndWait();

      await waitFor(() => {
        expect(screen.getByText("建立家庭書櫃")).toBeInTheDocument();
      });

      await act(async () => {
        fireEvent.click(screen.getByText("建立家庭書櫃"));
        await flushMicrotasks();
      });

      // The create flow should still succeed despite migration failure
      await waitFor(() => {
        expect(screen.getByText("家庭書櫃已建立")).toBeInTheDocument();
      });

      // The upload was attempted and failed, so the cache stays for the next sync to retry.
      expect(mockApi.updatePersonalBooks).toHaveBeenCalled();
      expect(chrome.storage.local.remove).not.toHaveBeenCalledWith([
        PERSONAL_BOOKS_CACHE_KEY,
      ]);
    });
  });

  describe("auto-recovery flow", () => {
    it("auto-recovers when existingFamilyId is returned from lookup", async () => {
      const onFamilyJoined = vi.fn();
      const mockApi = createMockApiClient({
        lookupUser: vi.fn().mockResolvedValue({
          data: { existingFamilyId: "fam-existing", memberCount: 2 },
        }),
        joinFamily: vi.fn().mockResolvedValue({
          data: {
            familyId: "fam-existing",
            members: [],
            createdAt: "2026-01-01",
            authToken: "recovery-token",
          },
        }),
      });

      renderOnboarding({ onFamilyJoined, apiClient: mockApi });

      await clickStartAndWait();

      // The early recovery in handleStart should fire and call onFamilyJoined
      await waitFor(() => {
        expect(onFamilyJoined).toHaveBeenCalledWith(
          "fam-existing",
          expect.any(String),
        );
      });

      // Should have called joinFamily with the existing family (no verify secret opts)
      expect(mockApi.joinFamily).toHaveBeenCalledWith(
        "fam-existing",
        expect.any(String), // userId
        expect.any(String), // displayName
        undefined, // no verifySecret
      );
    });

    it("sets familyId in sync storage (overwriting stale value) on successful auto-recovery", async () => {
      const onFamilyJoined = vi.fn();
      const mockApi = createMockApiClient({
        lookupUser: vi.fn().mockResolvedValue({
          data: { existingFamilyId: "fam-new-sync", memberCount: 2 },
        }),
        joinFamily: vi.fn().mockResolvedValue({
          data: {
            familyId: "fam-new-sync",
            members: [],
            createdAt: "2026-01-01",
            authToken: "sync-token",
          },
        }),
      });

      renderOnboarding({ onFamilyJoined, apiClient: mockApi });

      await clickStartAndWait();

      await waitFor(() => {
        expect(onFamilyJoined).toHaveBeenCalled();
      });

      // tryAutoRecovery should overwrite sync storage familyId
      expect(chrome.storage.sync.set).toHaveBeenCalledWith(
        expect.objectContaining({ [FAMILY_ID_KEY]: "fam-new-sync" }),
      );
    });

    it("handleStart: auto-recovery failure shows recovery-choice screen", async () => {
      const onFamilyJoined = vi.fn();
      const mockApi = createMockApiClient({
        lookupUser: vi.fn().mockResolvedValue({
          data: { existingFamilyId: "fam-solo", memberCount: 1 },
        }),
        joinFamily: vi.fn().mockResolvedValue({
          error: { code: "UNKNOWN", message: "Server error" },
        }),
      });

      renderOnboarding({ apiClient: mockApi, onFamilyJoined });

      await clickStartAndWait();

      // Auto-recovery failed → user must decide via recovery-choice
      await waitFor(() => {
        expect(screen.getByText("發現您的家庭書架帳號")).toBeInTheDocument();
      });

      expect(onFamilyJoined).not.toHaveBeenCalled();
    });

    it("handleStart: recovery-choice screen displays the scraped userEmail", async () => {
      const mockApi = createMockApiClient({
        lookupUser: vi.fn().mockResolvedValue({
          data: { existingFamilyId: "fam-email-check", memberCount: 1 },
        }),
        joinFamily: vi.fn().mockResolvedValue({
          error: { code: "UNKNOWN", message: "fail" },
        }),
      });

      renderOnboarding({ apiClient: mockApi });

      await clickStartAndWait();

      await waitFor(() => {
        expect(screen.getByText("帳號：test@example.com")).toBeInTheDocument();
      });
    });

    it("recovery-choice: clicking '輸入同步碼' reveals sync code input for recovery", async () => {
      const mockApi = createMockApiClient({
        lookupUser: vi.fn().mockResolvedValue({
          data: { existingFamilyId: "fam-to-recover", memberCount: 2 },
        }),
        joinFamily: vi.fn().mockResolvedValue({
          error: { code: "UNKNOWN", message: "fail" },
        }),
      });

      renderOnboarding({ apiClient: mockApi });

      await clickStartAndWait();

      await waitFor(() => {
        expect(screen.getByText("發現您的家庭書架帳號")).toBeInTheDocument();
      });

      await act(async () => {
        fireEvent.click(screen.getByText("輸入同步碼重新加入"));
        await flushMicrotasks();
      });

      // Now on recovery-join mini view
      expect(screen.getByText("輸入同步碼")).toBeInTheDocument();
      expect(screen.getByPlaceholderText("輸入家庭同步碼")).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: "加入並還原書架" }),
      ).toBeInTheDocument();
    });

    it("recovery-choice: clicking '略過' shows solo-recovery-confirm warning", async () => {
      const mockApi = createMockApiClient({
        lookupUser: vi.fn().mockResolvedValue({
          data: { existingFamilyId: "fam-to-skip", memberCount: 1 },
        }),
        // 1st call (tryAutoRecovery) fails → recovery-choice
        // 2nd call (performSoloRecovery in handleRecoveryChoiceSkip) fails → solo-recovery-confirm
        joinFamily: vi.fn().mockResolvedValue({
          error: { code: "FAIL", message: "recovery failed" },
        }),
      });

      renderOnboarding({ apiClient: mockApi });

      await clickStartAndWait();

      await waitFor(() => {
        expect(screen.getByText("發現您的家庭書架帳號")).toBeInTheDocument();
      });

      await act(async () => {
        fireEvent.click(screen.getByText("略過，重新同步書籍資料"));
        for (let i = 0; i < 5; i++) {
          vi.advanceTimersByTime(500);
          await flushMicrotasks();
        }
      });

      await waitFor(() => {
        expect(screen.getByText("確認重新同步書籍資料？")).toBeInTheDocument();
      });
      expect(
        screen.getByRole("button", { name: "確認重新同步" }),
      ).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "返回" })).toBeInTheDocument();
    });

    it("solo-recovery-confirm: '返回' goes back to recovery-choice", async () => {
      const mockApi = createMockApiClient({
        lookupUser: vi.fn().mockResolvedValue({
          data: { existingFamilyId: "fam-back", memberCount: 1 },
        }),
        // All joinFamily calls fail → forces recovery-choice then solo-recovery-confirm
        joinFamily: vi.fn().mockResolvedValue({
          error: { code: "FAIL", message: "recovery failed" },
        }),
      });

      renderOnboarding({ apiClient: mockApi });

      await clickStartAndWait();

      await waitFor(() => {
        expect(screen.getByText("發現您的家庭書架帳號")).toBeInTheDocument();
      });

      // choice → confirm → back → choice
      await act(async () => {
        fireEvent.click(screen.getByText("略過，重新同步書籍資料"));
        for (let i = 0; i < 5; i++) {
          vi.advanceTimersByTime(500);
          await flushMicrotasks();
        }
      });
      await waitFor(() => {
        expect(screen.getByText("確認重新同步書籍資料？")).toBeInTheDocument();
      });

      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "返回" }));
        await flushMicrotasks();
      });

      expect(screen.getByText("發現您的家庭書架帳號")).toBeInTheDocument();
    });

    it("solo-recovery-confirm: '確認重新同步' triggers performSoloRecovery and calls onFamilyJoined on success", async () => {
      const onFamilyJoined = vi.fn();
      // Calls: tryAutoRecovery (handleStart) fails → recovery-choice; performSoloRecovery
      // (handleRecoveryChoiceSkip) fails → solo-recovery-confirm; (handleSoloRecoveryConfirm) succeeds.
      const joinFamilyMock = vi
        .fn()
        .mockResolvedValueOnce({
          error: { code: "FAIL", message: "auto recovery failed" },
        })
        .mockResolvedValueOnce({
          error: { code: "FAIL", message: "solo recovery failed" },
        })
        .mockResolvedValue({
          data: { authToken: "tok-solo", expiresAt: 9999999999 },
        });
      const mockApi = createMockApiClient({
        lookupUser: vi.fn().mockResolvedValue({
          data: { existingFamilyId: "fam-confirm-solo", memberCount: 1 },
        }),
        joinFamily: joinFamilyMock,
      });

      renderOnboarding({ apiClient: mockApi, onFamilyJoined });

      await clickStartAndWait();

      await waitFor(() => {
        expect(screen.getByText("發現您的家庭書架帳號")).toBeInTheDocument();
      });

      await act(async () => {
        fireEvent.click(screen.getByText("略過，重新同步書籍資料"));
        for (let i = 0; i < 5; i++) {
          vi.advanceTimersByTime(500);
          await flushMicrotasks();
        }
      });

      // Wait for async handleRecoveryChoiceSkip to finish and show solo-recovery-confirm
      await waitFor(() => {
        expect(screen.getByText("確認重新同步書籍資料？")).toBeInTheDocument();
      });

      await act(async () => {
        fireEvent.click(screen.getByText("確認重新同步"));
        await flushMicrotasks();
      });

      // Advance through syncBooks timer
      for (let i = 0; i < 10; i++) {
        await act(async () => {
          vi.advanceTimersByTime(500);
          await flushMicrotasks();
        });
      }

      await waitFor(() => {
        expect(onFamilyJoined).toHaveBeenCalledWith(
          "fam-confirm-solo",
          expect.any(String),
        );
      });
      // Solo recovery calls joinFamily without a verify secret (4th arg undefined)
      expect(joinFamilyMock).toHaveBeenCalledWith(
        "fam-confirm-solo",
        expect.any(String),
        expect.any(String),
        undefined,
      );
    });
  });

  /** SEC-1: a manual sync-code join hitting a verification error must open the prompt (heading "需要驗證")
   *  for the member's PIN/pattern — never be mislabeled as a generic sync-code error. */
  describe("handleJoin verification error responses", () => {
    async function joinWithError(
      code: string,
      overrides: Partial<ApiClient> = {},
    ) {
      const mockApi = createMockApiClient({
        joinFamily: vi.fn().mockResolvedValue({
          error: { code, message: "verification" },
        }),
        ...overrides,
      });

      renderOnboarding({ apiClient: mockApi });

      await clickStartAndWait();

      await waitFor(() => {
        expect(
          screen.getByPlaceholderText("輸入家庭同步碼"),
        ).toBeInTheDocument();
      });

      fireEvent.change(screen.getByPlaceholderText("輸入家庭同步碼"), {
        target: { value: "moo-abcd-efgh-validKey123" },
      });

      await act(async () => {
        fireEvent.click(screen.getByText("加入家庭書櫃"));
        await flushMicrotasks();
      });
    }

    it.each([
      "VERIFICATION_REQUIRED",
      "VERIFICATION_FAILED",
      "VERIFICATION_LOCKED",
    ] as const)(
      "routes server error %s to the verification prompt, not a sync-code error",
      async (code) => {
        await joinWithError(code);

        await waitFor(() => {
          expect(screen.getByText("需要驗證")).toBeInTheDocument();
        });
        // The old stopgap that mislabeled this as a sync-code error is gone.
        expect(screen.queryByText("發生錯誤")).not.toBeInTheDocument();
      },
    );

    it("renders the PIN challenge when the backend method is PIN", async () => {
      await joinWithError("VERIFICATION_REQUIRED", {
        getVerifyMethod: vi
          .fn()
          .mockResolvedValue({ data: { method: "pin", prompted: 0 } }),
      });

      await waitFor(() => {
        expect(screen.getByText("請輸入 PIN 碼")).toBeInTheDocument();
      });
    });

    it("shows the locked message for VERIFICATION_LOCKED", async () => {
      await joinWithError("VERIFICATION_LOCKED");

      await waitFor(() => {
        // Asserted through the production formatter; the literal is pinned in
        // tests/unit/dialog/verificationMessages.test.ts.
        expect(
          screen.getByText(verificationLockedMessage(null)),
        ).toBeInTheDocument();
      });
    });

    it("shows the remaining wait when the backend sends retryAfter with the lock", async () => {
      // Freeze Date only: the lockout line re-renders from Date.now() each second under an auto-advancing
      // fake clock, so a slow join would tick 90 → 89. See the file header, "Lockout timing".
      const frozenNow = Date.now();
      const nowSpy = vi.spyOn(Date, "now").mockReturnValue(frozenNow);
      onTestFinished(() => nowSpy.mockRestore());

      // A locked join that carries `retryAfter` must open the prompt already
      // counting down instead of showing the open-ended static copy.
      await joinWithError("VERIFICATION_LOCKED", {
        joinFamily: vi.fn().mockResolvedValue({
          error: {
            code: "VERIFICATION_LOCKED",
            message: "locked",
            retryAfter: 90,
          },
        }),
      });

      await waitFor(() => {
        expect(
          screen.getByText(verificationLockedMessage(90)),
        ).toBeInTheDocument();
      });
      expect(
        screen.queryByText(verificationLockedMessage(null)),
      ).not.toBeInTheDocument();
    });
  });

  /** The challenge REPLACES the join screen and its `@host` note, so it carries its own, judged from the
   *  ADOPTED endpoint. See the file header, "Verification challenge disclosure". */
  describe("verification challenge endpoint disclosure", () => {
    /** A self-hosted family server, written the way a sync code would carry it. */
    const SELF_HOSTED = "https://nas.example.com/moo/";

    /** Land in idle, paste `syncCode`, press 加入 — the join is refused. */
    async function joinInto(syncCode: string, mockApi: ApiClient) {
      renderOnboarding({ apiClient: mockApi });

      await clickStartAndWait();

      await waitFor(() => {
        expect(
          screen.getByPlaceholderText("輸入家庭同步碼"),
        ).toBeInTheDocument();
      });

      fireEvent.change(screen.getByPlaceholderText("輸入家庭同步碼"), {
        target: { value: syncCode },
      });

      await act(async () => {
        fireEvent.click(screen.getByText("加入家庭書櫃"));
        await flushMicrotasks();
      });

      await waitFor(() => {
        expect(screen.getByText("需要驗證")).toBeInTheDocument();
      });
    }

    it("names the sync code's server above the challenge", async () => {
      const mockApi = createMockApiClient({
        joinFamily: vi.fn().mockResolvedValue({
          error: { code: "VERIFICATION_REQUIRED", message: "verification" },
        }),
      });

      await joinInto(`moo-abcd-efgh@${SELF_HOSTED}`, mockApi);

      const note = screen.getByTestId("sync-code-host-note");
      expect(note).toHaveTextContent("將連線至自訂伺服器：");
      // No sync code is on THIS screen, so no "此同步碼" lead-in. This absence alone pins `variant="verify"`:
      // the join copy contains the verify copy as a substring, so the positive assertion passes either way.
      expect(note.textContent).not.toContain("此同步碼");
      // The canonical adopted address, not the raw `@host` text: a trailing slash / uppercase host / IDN
      // must not make the disclosure read as a different server from the one being talked to.
      expect(mockApi.getEndpoint()).toBe(validateEndpointUrl(SELF_HOSTED));
      expect(note).toHaveTextContent(mockApi.getEndpoint());
    });

    /** A create/lookup challenge never left the official endpoint, so there is nothing to disclose; a note
     *  on EVERY challenge would train the user to ignore the one that means something. */
    it("stays silent when the challenge arrives on the official default endpoint", async () => {
      const mockApi = createMockApiClient(
        {
          lookupUser: vi.fn().mockResolvedValue({
            data: {
              existingFamilyId: null,
              memberCount: 0,
              requiresVerification: BoolFlag.TRUE,
            },
          }),
        },
        DEFAULT_API_ENDPOINT,
      );

      renderOnboarding({ apiClient: mockApi });

      // The lookup inside handleStart is what raises this challenge.
      await clickStartAndWait();

      await waitFor(() => {
        expect(screen.getByText("需要驗證")).toBeInTheDocument();
      });
      expect(mockApi.getEndpoint()).toBe(DEFAULT_API_ENDPOINT);
      expect(
        screen.queryByTestId("sync-code-host-note"),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByTestId("sync-code-host-note-invalid"),
      ).not.toBeInTheDocument();
      // Nothing else on the challenge announces itself, so an alert here could
      // only be the note.
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    });

    /** Defence in depth: setEndpoint validates, so getEndpoint cannot normally return a refused address.
     *  Pinned anyway — the note must warn rather than lend a refused host the reassuring line. */
    it("warns instead of naming an adopted endpoint the validator would refuse", async () => {
      const mockApi = createMockApiClient({
        getEndpoint: vi.fn(() => "https://real.example@evil.com"),
        lookupUser: vi.fn().mockResolvedValue({
          data: {
            existingFamilyId: null,
            memberCount: 0,
            requiresVerification: BoolFlag.TRUE,
          },
        }),
      });

      renderOnboarding({ apiClient: mockApi });

      await clickStartAndWait();

      await waitFor(() => {
        expect(screen.getByText("需要驗證")).toBeInTheDocument();
      });
      const warning = screen.getByTestId("sync-code-host-note-invalid");
      expect(warning).toHaveAttribute("role", "alert");
      expect(
        screen.queryByTestId("sync-code-host-note"),
      ).not.toBeInTheDocument();
      // Neither the masqueraded name nor the host the browser would reach.
      expect(warning.textContent).not.toContain("real.example");
      expect(warning.textContent).not.toContain("evil.com");
    });

    it("keeps the challenge itself intact alongside the note", async () => {
      const mockApi = createMockApiClient({
        joinFamily: vi.fn().mockResolvedValue({
          error: { code: "VERIFICATION_REQUIRED", message: "verification" },
        }),
      });

      await joinInto(`moo-abcd-efgh@${SELF_HOSTED}`, mockApi);

      // The disclosure is added ABOVE the prompt, not in place of it.
      expect(screen.getByTestId("sync-code-host-note")).toBeInTheDocument();
      await waitFor(() => {
        expect(screen.getByText("請輸入 PIN 碼")).toBeInTheDocument();
      });
      expect(screen.getByRole("button", { name: "返回" })).toBeInTheDocument();
    });
  });

  /** The forgot-secret hint under the challenge: recovery-form link on the official endpoint, admin line
   *  (no link) on a self-hosted one. Copy pinned as literals, as in ForgotSecretHint.test.tsx. */
  describe("forgot-secret hint on the verification challenge", () => {
    const LINK_LABEL = "填寫救援申請";
    const SELF_HOSTED_LINE = "忘記的話，請找伺服器管理者協助。";

    /** Start onboarding on `endpoint`; the lookup inside handleStart raises the challenge. */
    async function reachChallenge(endpoint?: string) {
      const mockApi = createMockApiClient(
        {
          lookupUser: vi.fn().mockResolvedValue({
            data: {
              existingFamilyId: null,
              memberCount: 0,
              requiresVerification: BoolFlag.TRUE,
            },
          }),
        },
        endpoint,
      );
      renderOnboarding({ apiClient: mockApi });
      // Positive companion for the link assertions below: no hint before the challenge.
      expect(screen.queryByText(/沒辦法完成驗證/)).not.toBeInTheDocument();
      expect(screen.queryByText(SELF_HOSTED_LINE)).not.toBeInTheDocument();

      await clickStartAndWait();

      await waitFor(() => {
        expect(screen.getByText("需要驗證")).toBeInTheDocument();
      });
    }

    it("links to the recovery form on the official endpoint", async () => {
      await reachChallenge(DEFAULT_API_ENDPOINT);

      const link = screen.getByRole("link", { name: LINK_LABEL });
      expect(link).toHaveAttribute(
        "href",
        `https://reginna-chao.github.io/moo-family-bookshelf/feedback.html?platform=googleform&topic=recovery&v=${__APP_VERSION__}`,
      );
      expect(link).toHaveAttribute("target", "_blank");
      expect(link.closest("p")?.textContent).toBe(
        `沒辦法完成驗證？${LINK_LABEL}`,
      );
      expect(screen.queryByText(SELF_HOSTED_LINE)).not.toBeInTheDocument();
    });

    it("points a self-hosted user at the admin, with no link", async () => {
      await reachChallenge("https://test.workers.dev");

      expect(screen.getByText(SELF_HOSTED_LINE)).toBeInTheDocument();
      expect(
        screen.queryByRole("link", { name: LINK_LABEL }),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByText(new RegExp(LINK_LABEL)),
      ).not.toBeInTheDocument();
    });
  });

  /** The container's own note names the ADOPTED server above every step; silent on the official default,
   *  withheld in `verify-prompt`. See the file header, "Container disclosure". */
  describe("onboarding container endpoint disclosure", () => {
    /** A self-hosted family server, as an ApiClient would already hold it. */
    const SELF_HOSTED = "https://nas.example.com/moo/";

    /** Production copy, reached through the real component chain. The same set is pinned in
     *  SyncCodeHostNote.test.tsx ("the valid-branch lead-in per variant") — keep them in step. */
    const ONBOARDING_LEAD_IN = "目前使用自訂伺服器：";
    const VERIFY_LEAD_IN = "將連線至自訂伺服器：";
    const JOIN_LEAD_IN = "此同步碼將連線至自訂伺服器：";

    /** Full text of EVERY valid-branch note on screen, as a list: the failure to catch is a SECOND note,
     *  which a singular `getByTestId` throws on instead of describing. */
    function noteTexts(): string[] {
      return screen
        .queryAllByTestId("sync-code-host-note")
        .map((note) => note.textContent ?? "");
    }

    it("names the adopted server on the first screen the user sees", async () => {
      const mockApi = createMockApiClient({}, SELF_HOSTED);

      await act(async () => {
        renderOnboarding({ apiClient: mockApi });
      });

      // The welcome step — before any create / join / recovery button exists.
      expect(screen.getByText("開始使用")).toBeInTheDocument();
      // Present tense, no sync code named (nothing handed over yet). Exact equality pins
      // `variant="onboarding"`: the join and verify lead-ins would both pass a substring match.
      expect(noteTexts()).toEqual([
        `${ONBOARDING_LEAD_IN}${validateEndpointUrl(SELF_HOSTED)}`,
      ]);
      // The canonical address the client holds, not the configured string — a trailing slash must not
      // make the disclosure read as a different server from the one being talked to.
      expect(mockApi.getEndpoint()).toBe(validateEndpointUrl(SELF_HOSTED));
    });

    /** docs/architecture.md → 揭露採用中的伺服器位址, invariant 2: the official default discloses
     *  nothing — a banner on every onboarding trains the user to skip the one that matters. */
    it("stays silent when the client is on the official default endpoint", async () => {
      const mockApi = createMockApiClient({}, DEFAULT_API_ENDPOINT);

      await act(async () => {
        renderOnboarding({ apiClient: mockApi });
      });

      expect(screen.getByText("開始使用")).toBeInTheDocument();
      expect(mockApi.getEndpoint()).toBe(DEFAULT_API_ENDPOINT);
      expect(noteTexts()).toEqual([]);
      expect(
        screen.queryByTestId("sync-code-host-note-invalid"),
      ).not.toBeInTheDocument();
      // Nothing else on the welcome screen announces itself, so an alert here
      // could only be the note's warning branch.
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    });

    /** Mounted by the container, not by a step, so walking to the create/join screen must not drop it —
     *  that screen is where the buttons the disclosure is ABOUT actually live. */
    it("keeps naming the adopted server once the flow reaches the join screen", async () => {
      const mockApi = createMockApiClient({}, SELF_HOSTED);

      renderOnboarding({ apiClient: mockApi });
      await clickStartAndWait();

      await waitFor(() => {
        expect(
          screen.getByPlaceholderText("輸入家庭同步碼"),
        ).toBeInTheDocument();
      });
      // The join screen's own note describes the TYPED code and is silent while the field is empty, so
      // this single note can only be the container's.
      expect(noteTexts()).toEqual([
        `${ONBOARDING_LEAD_IN}${validateEndpointUrl(SELF_HOSTED)}`,
      ]);
    });

    /** The challenge brings its own note ("this PIN is about to go to…"); the container's steps aside
     *  rather than stack a second, differently-worded line about the same address. */
    it("yields to the challenge's own note instead of stacking a second one", async () => {
      const mockApi = createMockApiClient(
        {
          lookupUser: vi.fn().mockResolvedValue({
            data: {
              existingFamilyId: null,
              memberCount: 0,
              requiresVerification: BoolFlag.TRUE,
            },
          }),
        },
        SELF_HOSTED,
      );

      renderOnboarding({ apiClient: mockApi });

      // On screen before the challenge opens — this is the note that must go.
      expect(noteTexts()).toEqual([
        `${ONBOARDING_LEAD_IN}${validateEndpointUrl(SELF_HOSTED)}`,
      ]);

      // The lookup inside handleStart is what raises the challenge.
      await clickStartAndWait();

      await waitFor(() => {
        expect(screen.getByText("需要驗證")).toBeInTheDocument();
      });
      expect(noteTexts()).toEqual([
        `${VERIFY_LEAD_IN}${validateEndpointUrl(SELF_HOSTED)}`,
      ]);
      expect(screen.queryByText(/目前使用自訂伺服器/)).toBeNull();
    });

    /** On the join screen the two notes answer different questions about different addresses; pinning
     *  both catches either wire crossing. See the file header, "Two notes on the join screen". */
    it("tells the adopted server apart from the pasted code's server", async () => {
      const PASTED = "https://other.example.com/api";
      const mockApi = createMockApiClient({}, SELF_HOSTED);

      renderOnboarding({ apiClient: mockApi });
      await clickStartAndWait();

      await waitFor(() => {
        expect(
          screen.getByPlaceholderText("輸入家庭同步碼"),
        ).toBeInTheDocument();
      });

      fireEvent.change(screen.getByPlaceholderText("輸入家庭同步碼"), {
        target: { value: `moo-abcd-efgh@${PASTED}` },
      });

      // A `valid` verdict is never delayed by the settle timer, so the join
      // note is on screen as soon as the field holds a parseable @host.
      await waitFor(() => {
        expect(noteTexts()).toHaveLength(2);
      });
      expect(noteTexts()).toEqual(
        expect.arrayContaining([
          `${ONBOARDING_LEAD_IN}${validateEndpointUrl(SELF_HOSTED)}`,
          `${JOIN_LEAD_IN}${validateEndpointUrl(PASTED)}`,
        ]),
      );
      // Typing a code adopts nothing — the join has not happened, so the
      // container must still report the endpoint the client came in with.
      expect(mockApi.getEndpoint()).toBe(validateEndpointUrl(SELF_HOSTED));
    });

    /** The container's note stands down only when the join note names the very same address (validated
     *  canonicals byte-equal). See the file header, "Same-address suppression". */
    describe("same-address suppression", () => {
      /** What the container says about the server the client already holds. */
      const ADOPTED_NOTE = `${ONBOARDING_LEAD_IN}${validateEndpointUrl(SELF_HOSTED)}`;
      /** What a join screen says about a typed code naming that SAME server. */
      const TYPED_SAME_ADDRESS_NOTE = `${JOIN_LEAD_IN}${validateEndpointUrl(SELF_HOSTED)}`;

      /** The sync-code field — same placeholder on IdleView and RecoveryJoinView. */
      function syncCodeField(): HTMLElement {
        return screen.getByPlaceholderText("輸入家庭同步碼");
      }

      /** Walk welcome → the create/join screen with `mockApi` in force. */
      async function renderIntoJoinScreen(mockApi: ApiClient): Promise<void> {
        renderOnboarding({ apiClient: mockApi });
        await clickStartAndWait();
        await waitFor(() => {
          expect(syncCodeField()).toBeInTheDocument();
        });
      }

      it("stands down when the typed code names the very same server", async () => {
        const mockApi = createMockApiClient({}, SELF_HOSTED);
        await renderIntoJoinScreen(mockApi);

        // Same server, different spelling: uppercase host and trailing slash collapse in validateEndpointUrl,
        // so it equals the adopted endpoint only after canonicalization — the comparison suppression may make.
        fireEvent.change(syncCodeField(), {
          target: { value: "moo-abcd-efgh@https://NAS.Example.com/moo/" },
        });

        // Exactly one note, and it is the view's own: the container's lead-in is
        // a different string, so exact equality is what tells the two apart.
        expect(noteTexts()).toEqual([TYPED_SAME_ADDRESS_NOTE]);
        expect(screen.queryByText(/目前使用自訂伺服器/)).toBeNull();
        // Typing adopts nothing, so the surviving note describes a match with
        // the current endpoint — not a switch to a new one.
        expect(mockApi.getEndpoint()).toBe(validateEndpointUrl(SELF_HOSTED));
      });

      it("returns the moment the same-address code is cleared", async () => {
        const mockApi = createMockApiClient({}, SELF_HOSTED);
        await renderIntoJoinScreen(mockApi);

        fireEvent.change(syncCodeField(), {
          target: { value: `moo-abcd-efgh@${SELF_HOSTED}` },
        });
        expect(noteTexts()).toEqual([TYPED_SAME_ADDRESS_NOTE]);

        fireEvent.change(syncCodeField(), { target: { value: "" } });

        // An emptied field renders no note of its own, so a suppression that outlived the input would
        // leave the create/join buttons with nothing naming the server they are about to hit.
        expect(noteTexts()).toEqual([ADOPTED_NOTE]);
      });

      it("stays when the typed code carries no @host at all", async () => {
        const mockApi = createMockApiClient({}, SELF_HOSTED);
        await renderIntoJoinScreen(mockApi);

        fireEvent.change(syncCodeField(), { target: { value: NO_HOST_CODE } });

        // A code with no `@host` classifies as `none` — the view says nothing,
        // so there is nothing for the container's note to be redundant WITH.
        expect(noteTexts()).toEqual([ADOPTED_NOTE]);
        expect(
          screen.queryByTestId("sync-code-host-note-invalid"),
        ).not.toBeInTheDocument();
      });

      /** On an `invalid` verdict the two notes say different things and must coexist: suppressing would
       *  drop the only line naming where the buttons go. See the file header, "Same-address suppression". */
      it("stays beside the warning when the typed @host would be refused", async () => {
        const mockApi = createMockApiClient({}, SELF_HOSTED);
        await renderIntoJoinScreen(mockApi);

        fireEvent.change(syncCodeField(), { target: { value: SPOOFED_CODE } });

        // The warning is withheld until the value settles (no flicker per keystroke), so the container's
        // note is alone on screen — and must be, since nothing else names a server yet.
        expect(noteTexts()).toEqual([ADOPTED_NOTE]);
        expect(
          screen.queryByTestId("sync-code-host-note-invalid"),
        ).not.toBeInTheDocument();

        act(() => {
          vi.advanceTimersByTime(SYNC_CODE_HOST_SETTLE_DELAY_MS);
        });

        expect(
          screen.getByTestId("sync-code-host-note-invalid"),
        ).toHaveAttribute("role", "alert");
        expect(noteTexts()).toEqual([ADOPTED_NOTE]);
      });

      /** Keyed on the SCREEN as well as the input: leaving the join screen keeps `flow.syncCodeInput`, so a
       *  state-blind check would hide the container's note on a view that renders none. */
      it("comes back once the same-address code leaves the join screen", async () => {
        const mockApi = createMockApiClient({}, SELF_HOSTED);
        await renderIntoJoinScreen(mockApi);

        fireEvent.change(syncCodeField(), {
          target: { value: `moo-abcd-efgh@${SELF_HOSTED}` },
        });
        expect(noteTexts()).toEqual([TYPED_SAME_ADDRESS_NOTE]);

        await act(async () => {
          fireEvent.click(screen.getByText("建立家庭書櫃"));
          await flushMicrotasks();
        });
        await waitFor(() => {
          expect(screen.getByText("家庭書櫃已建立")).toBeInTheDocument();
        });

        // The typed code is still in flow state but its screen is gone — and this screen hands out a sync
        // code, so which server the family lives on matters more here, not less.
        expect(noteTexts()).toEqual([ADOPTED_NOTE]);
      });

      /** The real collision: a device that onboarded before, lost its local familyId and still has one in
       *  storage.sync — useOnboardingFlow pre-fills the join field with the ADOPTED endpoint as `@host`. */
      it("shows one note, not two, for a sync-remnant prefill of the adopted server", async () => {
        const REMNANT_FAMILY_ID = "abcd-efgh";

        // Onboarded (local userId) but no local familyId — the exact shape
        // `readSyncFamilyIdRemnant` requires before it consults storage.sync.
        vi.mocked(chrome.storage.local.get).mockImplementation(
          (
            keys: unknown,
            callback?: (result: Record<string, unknown>) => void,
          ) => {
            const keyList = Array.isArray(keys)
              ? keys
              : typeof keys === "string"
                ? [keys]
                : [];
            const onboarded = keyList.includes(USER_ID_KEY);
            const result: Record<string, unknown> = onboarded
              ? { [USER_ID_KEY]: "u".repeat(64) }
              : {};
            if (typeof callback === "function") {
              callback(result);
            }
            return Promise.resolve(result) as unknown as void;
          },
        );
        // The setup mock's sync area is a real in-memory store, and it outlives
        // this file's `clearAllMocks`, so the entry is removed afterwards.
        chrome.storage.sync.set({ [FAMILY_ID_KEY]: REMNANT_FAMILY_ID });
        onTestFinished(() => {
          chrome.storage.sync.remove([FAMILY_ID_KEY]);
        });

        const mockApi = createMockApiClient({}, SELF_HOSTED);
        await renderIntoJoinScreen(mockApi);

        // Built with the production encoder: the prefill is only the guaranteed
        // duplicate as long as it keeps carrying the adopted endpoint.
        await waitFor(() => {
          expect(syncCodeField()).toHaveValue(
            encodeSyncCode({
              familyId: REMNANT_FAMILY_ID,
              apiHost: validateEndpointUrl(SELF_HOSTED),
            }),
          );
        });
        expect(noteTexts()).toEqual([TYPED_SAME_ADDRESS_NOTE]);
      });

      /** The recovery join screen is the other typed-code-note screen, outside renderContent's fallback
       *  branch — every test above would still pass if it were dropped from the suppression. */
      it("stands down on the recovery join screen too", async () => {
        const mockApi = createMockApiClient(
          {
            lookupUser: vi.fn().mockResolvedValue({
              data: { existingFamilyId: "abcd-efgh", memberCount: 2 },
            }),
            joinFamily: vi.fn().mockResolvedValue({
              error: { code: "UNKNOWN", message: "fail" },
            }),
          },
          SELF_HOSTED,
        );

        renderOnboarding({ apiClient: mockApi });
        await clickStartAndWait();

        await waitFor(() => {
          expect(screen.getByText("發現您的家庭書架帳號")).toBeInTheDocument();
        });
        // recovery-choice renders no note of its own, so the container's stands.
        expect(noteTexts()).toEqual([ADOPTED_NOTE]);

        await act(async () => {
          fireEvent.click(screen.getByText("輸入同步碼重新加入"));
          await flushMicrotasks();
        });

        fireEvent.change(syncCodeField(), {
          target: { value: `moo-abcd-efgh@${SELF_HOSTED}` },
        });

        expect(noteTexts()).toEqual([TYPED_SAME_ADDRESS_NOTE]);
      });
    });
  });

  describe("copy sync code", () => {
    /** Create a family and land on the created view with the clipboard stubbed (複製同步碼 resolves);
     *  returns the render handle (for `unmount`) and the clipboard spy. */
    async function reachCreatedViewWithClipboard() {
      const writeText = vi.fn().mockResolvedValue(undefined);
      Object.assign(navigator, { clipboard: { writeText } });

      const mockApi = createMockApiClient({
        createFamily: vi.fn().mockResolvedValue({
          data: {
            familyId: "fam-copy-test",
            members: [],
            createdAt: "2026-01-01",
            authToken: "token",
          },
        }),
      });

      const view = renderOnboarding({ apiClient: mockApi });

      await clickStartAndWait();

      await waitFor(() => {
        expect(screen.getByText("建立家庭書櫃")).toBeInTheDocument();
      });

      await act(async () => {
        fireEvent.click(screen.getByText("建立家庭書櫃"));
        await flushMicrotasks();
      });

      await waitFor(() => {
        expect(screen.getByText("複製同步碼")).toBeInTheDocument();
      });

      return { view, writeText };
    }

    /** Undoes the unmount test's clearTimeout spy BEFORE the outer afterEach's `vi.useRealTimers()` (the
     *  spy wraps the FAKE clearTimeout). See the file header, "Copy sync code". */
    let restoreClearTimeout = () => {};

    afterEach(() => {
      restoreClearTimeout();
      restoreClearTimeout = () => {};
    });

    it("copies sync code to clipboard", async () => {
      const { writeText } = await reachCreatedViewWithClipboard();

      await act(async () => {
        fireEvent.click(screen.getByText("複製同步碼"));
      });

      expect(writeText).toHaveBeenCalled();

      await waitFor(() => {
        expect(screen.getByText("已複製")).toBeInTheDocument();
      });

      // After 2000ms, should revert
      await act(async () => {
        vi.advanceTimersByTime(2000);
      });

      expect(screen.getByText("複製同步碼")).toBeInTheDocument();
    });

    /** Unmounting inside the 2s 已複製 window must cancel the reset timer (a bare setTimeout would fire on
     *  a gone component); useTimedFlag's unmount cleanup does it. */
    it("clears the pending 已複製 reset timer when the dialog unmounts", async () => {
      const { view } = await reachCreatedViewWithClipboard();

      await act(async () => {
        fireEvent.click(screen.getByText("複製同步碼"));
      });

      // The flag on screen is the proof the 2s reset timer is now armed.
      await waitFor(() => {
        expect(screen.getByText("已複製")).toBeInTheDocument();
      });

      // Spy only from here, so nothing the copy itself cleared can be mistaken
      // for the unmount cleanup.
      const clearSpy = vi.spyOn(globalThis, "clearTimeout");
      restoreClearTimeout = () => clearSpy.mockRestore();

      view.unmount();

      expect(clearSpy).toHaveBeenCalled();
    });
  });
});
