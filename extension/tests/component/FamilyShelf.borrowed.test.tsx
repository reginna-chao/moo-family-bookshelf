import {
  render,
  screen,
  fireEvent,
  waitFor,
  act,
  within,
} from "@testing-library/react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React from "react";
import {
  BORROWED_FILTER_LABEL,
  BORROW_MARK_LABEL,
} from "moo-family-bookshelf-shared/borrow/marks";
import { FamilyShelf } from "@/dialog/FamilyShelf";
import { FamilyDataProvider } from "@/dialog/FamilyDataContext";
import { BoolFlag, BorrowStatus, type ApiClient } from "@/api/client";
import {
  memberFilterTrigger,
  menuOptionCount,
  triggerCount,
} from "./helpers/memberFilter";

/**
 * Borrow marks on the family shelf, end to end below the ApiClient: the provider's initial load reads
 * the remembered ids and the live requests, and the shelf renders 借閱中 / 借閱過 and the 借閱過 view.
 *
 * Mock policy: only the ApiClient and `chrome.storage` are stubbed. The 借閱過 view's trigger carries
 * the same text as the 借閱過 mark, so a mark is always looked up inside its own card (`markOf`).
 *
 * The viewer owns a copy of the remembered book too, under another title. 所有人的書 merges the two into
 * one card with the viewer's title (the first copy) and the mark of Alice's copy.
 *
 * An empty result prints one of two lines, or the whole-shelf empty screen when nobody shares anything.
 * The search case installs fake timers only after the shelf has loaded, to step the search debounce.
 *
 * Mirrored by pwa/tests/component/FamilyShelfPage.borrowed.test.tsx.
 */

vi.mock("@/constants", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/constants")>();
  return { ...actual, DEFAULT_API_ENDPOINT: "https://default.workers.dev" };
});

/** Literals from src/dialog/FamilyShelfBookList.tsx (no search / search active) and FamilyShelfStatus.tsx. */
const EMPTY_VIEW = "目前篩選條件下沒有書籍";
const EMPTY_SEARCH = "找不到符合的書籍";
const EMPTY_FAMILY = "尚無家人分享書籍";

/** Longer than the 300 ms debounce in src/dialog/useSearch.ts. */
const PAST_SEARCH_DEBOUNCE_MS = 400;

const VIEWER_ID = "user-1";
const ALICE_ID = "user-2";

const LENT = { bookId: "210000000000001", title: "借著看的書" };
const RETURNED = { bookId: "210000000000002", title: "還掉的書" };
const REMEMBERED = { bookId: "210000000000003", title: "很久以前的書" };
const NEVER = { bookId: "210000000000004", title: "沒看過的書" };
const OWN_COPY = { bookId: REMEMBERED.bookId, title: "自己也買了" };

function sharedBook({ bookId, title }: { bookId: string; title: string }) {
  return {
    bookId,
    title,
    author: "作者",
    isbn: "",
    coverUrl: "",
    readmooUrl: `https://readmoo.com/book/${bookId}`,
    category: "",
    isShared: BoolFlag.TRUE,
  };
}

function ownRequest(bookId: string, status: BorrowStatus) {
  return {
    requestId: `req-${bookId}`,
    familyId: "fam-1",
    borrowerId: VIEWER_ID,
    borrowerName: "我",
    ownerId: ALICE_ID,
    bookId,
    bookTitle: "",
    bookAuthor: "",
    bookCoverUrl: "",
    status,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
  };
}

interface MockOpts {
  borrowedBooks?: ReturnType<typeof vi.fn>;
  requests?: ReturnType<typeof ownRequest>[];
  hidden?: string[];
  nobodyShares?: boolean;
}

function createMockApiClient(opts: MockOpts = {}) {
  const getBorrowedBooks =
    opts.borrowedBooks ??
    vi.fn().mockResolvedValue({ data: [REMEMBERED.bookId] });
  const createBorrowRequest = vi.fn().mockResolvedValue(undefined);
  const apiClient = {
    getPersonalBooks: vi.fn().mockResolvedValue({
      data: { familyShelfPrefs: { hidden: opts.hidden ?? [], favorites: [] } },
    }),
    updateFamilyPrefs: vi.fn().mockResolvedValue({
      data: { ok: true, hidden: [], favorites: [] },
    }),
    getFamilyMembers: vi.fn().mockResolvedValue({
      data: {
        familyId: "fam-1",
        ownerId: VIEWER_ID,
        members: [
          { userId: VIEWER_ID, displayName: "我" },
          { userId: ALICE_ID, displayName: "Alice" },
        ],
      },
    }),
    getFamilyBookshelf: vi.fn().mockResolvedValue({
      data: {
        familyId: "fam-1",
        members: [
          {
            userId: VIEWER_ID,
            displayName: "我",
            books: opts.nobodyShares ? [] : [sharedBook(OWN_COPY)],
            lastUpdated: "2026-01-01",
          },
          {
            userId: ALICE_ID,
            displayName: "Alice",
            books: opts.nobodyShares
              ? []
              : [LENT, RETURNED, REMEMBERED, NEVER].map(sharedBook),
            lastUpdated: "2026-01-01",
          },
        ],
      },
    }),
    listBorrowRequests: vi
      .fn()
      .mockResolvedValue(
        opts.requests ?? [
          ownRequest(LENT.bookId, BorrowStatus.LENT),
          ownRequest(RETURNED.bookId, BorrowStatus.RETURNED),
        ],
      ),
    borrowedBooks: { get: getBorrowedBooks },
    createBorrowRequest,
    getEndpoint: vi.fn().mockReturnValue("https://test.workers.dev"),
    setEndpoint: vi.fn(),
    setAuthToken: vi.fn(),
  } as unknown as ApiClient;
  return { apiClient, getBorrowedBooks, createBorrowRequest };
}

/** Renders inside `act` so the provider's whole initial load has committed before any assertion. */
async function renderShelf(apiClient: ApiClient, readyText = NEVER.title) {
  await act(async () => {
    render(
      <FamilyDataProvider
        familyId="fam-1"
        userId={VIEWER_ID}
        apiClient={apiClient}
      >
        <FamilyShelf userId={VIEWER_ID} />
      </FamilyDataProvider>,
    );
  });
  await waitFor(() => {
    expect(screen.getByText(readyText)).toBeInTheDocument();
  });
}

/** The nearest ancestor of the title that also holds the card's 更多選項 button: the card root. */
function cardOf(title: string): HTMLElement {
  let el: HTMLElement | null = screen.getByText(title);
  while (el) {
    if (within(el).queryByRole("button", { name: "更多選項" })) return el;
    el = el.parentElement;
  }
  throw new Error(`card root not found for ${title}`);
}

/** The exact mark text on one card, or null. Throws when a card carries both marks. */
function markOf(title: string): string | null {
  const card = within(cardOf(title));
  const found = Object.values(BORROW_MARK_LABEL).filter(
    (label) => card.queryByText(label) !== null,
  );
  if (found.length > 1) throw new Error(`two marks on ${title}`);
  return found[0] ?? null;
}

function selectFilter(label: string) {
  fireEvent.click(memberFilterTrigger());
  const option = screen
    .getAllByRole("option")
    .find((el) => el.textContent?.startsWith(label));
  if (!option) throw new Error(`member option not found: ${label}`);
  fireEvent.click(option);
}

const ALL_TITLES = [LENT, RETURNED, REMEMBERED, NEVER, OWN_COPY].map(
  (b) => b.title,
);

function shownTitles(): string[] {
  return ALL_TITLES.filter((title) => screen.queryByText(title) !== null);
}

describe("FamilyShelf — borrow marks", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(chrome.storage.local.get).mockResolvedValue({} as never);
  });

  afterEach(async () => {
    vi.useRealTimers();
    await act(async () => {});
  });

  it("reads the viewer's remembered borrows once with the initial load", async () => {
    const { apiClient, getBorrowedBooks } = createMockApiClient();
    await renderShelf(apiClient);

    expect(getBorrowedBooks.mock.calls).toEqual([[VIEWER_ID]]);
  });

  it.each([{ view: "grid" }, { view: "list" }])(
    "marks a loan, a returned book and a remembered book in the $view view, never the viewer's copy on its own",
    async ({ view }) => {
      await renderShelf(createMockApiClient().apiClient);
      if (view === "list") {
        fireEvent.click(screen.getByRole("button", { name: "切換為列表檢視" }));
      }
      selectFilter("所有人的書");

      expect(shownTitles()).toEqual([
        LENT.title,
        RETURNED.title,
        NEVER.title,
        OWN_COPY.title,
      ]);
      expect(markOf(LENT.title)).toBe(BORROW_MARK_LABEL.borrowing);
      expect(markOf(RETURNED.title)).toBe(BORROW_MARK_LABEL.borrowed);
      expect(markOf(NEVER.title)).toBeNull();
      expect(markOf(OWN_COPY.title)).toBe(BORROW_MARK_LABEL.borrowed);

      selectFilter("自己的書");
      expect(shownTitles()).toEqual([OWN_COPY.title]);
      expect(markOf(OWN_COPY.title)).toBeNull();
    },
  );

  it("shows both kinds of marked book, and nothing else, in the 借閱過 view", async () => {
    await renderShelf(createMockApiClient().apiClient);

    selectFilter(BORROWED_FILTER_LABEL);

    expect(memberFilterTrigger()).toHaveAccessibleName(
      `篩選成員：${BORROWED_FILTER_LABEL}，3 本`,
    );
    expect(shownTitles()).toEqual([
      LENT.title,
      RETURNED.title,
      REMEMBERED.title,
    ]);
    expect(markOf(LENT.title)).toBe(BORROW_MARK_LABEL.borrowing);
    expect(markOf(REMEMBERED.title)).toBe(BORROW_MARK_LABEL.borrowed);
  });

  it("keeps a hidden book in the 借閱過 view", async () => {
    const { apiClient } = createMockApiClient({
      hidden: [`${ALICE_ID}:${RETURNED.bookId}`],
    });
    await renderShelf(apiClient);
    expect(screen.queryByText(RETURNED.title)).not.toBeInTheDocument();

    selectFilter(BORROWED_FILTER_LABEL);

    expect(screen.getByText(RETURNED.title)).toBeInTheDocument();
    expect(triggerCount()).toBe("3");
  });

  it("lets the viewer request a book they borrowed before", async () => {
    const { apiClient, createBorrowRequest } = createMockApiClient();
    await renderShelf(apiClient);
    expect(markOf(REMEMBERED.title)).toBe(BORROW_MARK_LABEL.borrowed);

    const button = within(cardOf(REMEMBERED.title)).getByRole("button", {
      name: "申請借閱",
    });
    expect(button).toBeEnabled();
    await act(async () => {
      fireEvent.click(button);
    });

    expect(createBorrowRequest).toHaveBeenCalledTimes(1);
    expect(createBorrowRequest).toHaveBeenCalledWith(
      "fam-1",
      expect.objectContaining({ bookId: REMEMBERED.bookId, ownerId: ALICE_ID }),
    );
  });

  it("keeps the mark and the 借閱過 count when a refresh no longer carries the returned record", async () => {
    const { apiClient, getBorrowedBooks, createBorrowRequest } =
      createMockApiClient({
        borrowedBooks: vi.fn().mockResolvedValue({ data: [] }),
        requests: [ownRequest(RETURNED.bookId, BorrowStatus.RETURNED)],
      });
    await renderShelf(apiClient);
    expect(markOf(RETURNED.title)).toBe(BORROW_MARK_LABEL.borrowed);
    expect(menuOptionCount(BORROWED_FILTER_LABEL)).toBe("1");

    // The server trimmed the record; borrowing another book is what re-reads the list.
    vi.mocked(apiClient.listBorrowRequests).mockResolvedValue([
      ownRequest(NEVER.bookId, BorrowStatus.PENDING),
    ]);
    await act(async () => {
      fireEvent.click(
        within(cardOf(NEVER.title)).getByRole("button", { name: "申請借閱" }),
      );
    });

    // 申請中 comes from the new list, so the trimmed reply is on screen.
    expect(createBorrowRequest).toHaveBeenCalledTimes(1);
    expect(apiClient.listBorrowRequests).toHaveBeenCalledTimes(2);
    expect(
      within(cardOf(NEVER.title)).getByRole("button", { name: "申請中" }),
    ).toBeInTheDocument();
    expect(getBorrowedBooks).toHaveBeenCalledTimes(1);

    expect(markOf(RETURNED.title)).toBe(BORROW_MARK_LABEL.borrowed);
    expect(menuOptionCount(BORROWED_FILTER_LABEL)).toBe("1");
    selectFilter(BORROWED_FILTER_LABEL);
    expect(triggerCount()).toBe("1");
    expect(shownTitles()).toEqual([RETURNED.title]);
  });

  it("says the current filter has no books in the 借閱過 view when nothing was borrowed", async () => {
    const { apiClient } = createMockApiClient({
      borrowedBooks: vi.fn().mockResolvedValue({ data: [] }),
      requests: [],
    });
    await renderShelf(apiClient);

    selectFilter(BORROWED_FILTER_LABEL);

    expect(triggerCount()).toBe("0");
    expect(shownTitles()).toEqual([]);
    expect(screen.getByText(EMPTY_VIEW)).toBeInTheDocument();
    expect(screen.queryByText(EMPTY_SEARCH)).not.toBeInTheDocument();
    expect(screen.queryByText(EMPTY_FAMILY)).not.toBeInTheDocument();

    // Positive companion: the shelf itself is not empty, only this view.
    selectFilter("其他家人的書");
    expect(screen.getByText(NEVER.title)).toBeInTheDocument();
    expect(screen.queryByText(EMPTY_VIEW)).not.toBeInTheDocument();
  });

  it("says no book matches once a search finds nothing, and lists the books again when it is cleared", async () => {
    await renderShelf(createMockApiClient().apiClient);
    const loaded = shownTitles();
    vi.useFakeTimers();
    const search = (value: string) => {
      fireEvent.change(
        screen.getByRole("textbox", { name: "搜尋書名或作者" }),
        { target: { value } },
      );
      act(() => vi.advanceTimersByTime(PAST_SEARCH_DEBOUNCE_MS));
    };

    search("完全不存在的書名");

    expect(shownTitles()).toEqual([]);
    expect(screen.getByText(EMPTY_SEARCH)).toBeInTheDocument();
    expect(screen.queryByText(EMPTY_VIEW)).not.toBeInTheDocument();

    search("");

    expect(loaded).toContain(NEVER.title);
    expect(shownTitles()).toEqual(loaded);
    expect(screen.queryByText(EMPTY_SEARCH)).not.toBeInTheDocument();
  });

  it("keeps the whole-shelf empty screen when nobody shares a book", async () => {
    await renderShelf(
      createMockApiClient({ nobodyShares: true }).apiClient,
      EMPTY_FAMILY,
    );

    expect(screen.queryByText(EMPTY_VIEW)).not.toBeInTheDocument();
    expect(screen.queryByText(EMPTY_SEARCH)).not.toBeInTheDocument();
    expect(
      screen.queryByRole("textbox", { name: "搜尋書名或作者" }),
    ).not.toBeInTheDocument();
  });

  it.each([
    {
      name: "an older server answers 404",
      borrowedBooks: () =>
        vi.fn().mockResolvedValue({
          error: { code: "NOT_FOUND", message: "Not Found" },
        }),
    },
    {
      name: "the request fails",
      borrowedBooks: () =>
        vi.fn().mockRejectedValue(new TypeError("Failed to fetch")),
    },
  ])(
    "falls back to the live requests without any error when $name",
    async ({ borrowedBooks }) => {
      const { apiClient, getBorrowedBooks } = createMockApiClient({
        borrowedBooks: borrowedBooks(),
      });
      await renderShelf(apiClient);

      expect(getBorrowedBooks).toHaveBeenCalledTimes(1);
      expect(markOf(LENT.title)).toBe(BORROW_MARK_LABEL.borrowing);
      expect(markOf(RETURNED.title)).toBe(BORROW_MARK_LABEL.borrowed);
      expect(markOf(REMEMBERED.title)).toBeNull();
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      expect(screen.queryByRole("status")).not.toBeInTheDocument();
    },
  );
});
