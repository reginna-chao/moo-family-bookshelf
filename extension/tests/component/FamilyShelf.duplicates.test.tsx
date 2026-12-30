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
import { FLUSH_DEBOUNCE_MS } from "moo-family-bookshelf-shared/familyShelf/prefsSync";
import { familyPrefRef } from "moo-family-bookshelf-shared/familyShelf/prefRefs";
import { FamilyShelf } from "@/dialog/FamilyShelf";
import { FamilyDataProvider } from "@/dialog/FamilyDataContext";
import { BoolFlag, BorrowStatus, type ApiClient } from "@/api/client";
import {
  memberFilterTrigger,
  menuOptionCount,
  triggerCount,
} from "./helpers/memberFilter";

/**
 * A book two members share, on the whole family shelf below the ApiClient: one card for it in every
 * view, and what one press on that card sends to the server.
 *
 * Fixture: a two-member family, the largest there is. The viewer (「我」) and Alice both share one
 * bookId under different titles, authors and covers; each also shares one book of their own. The viewer
 * comes first, so 「所有人的書」 shows the viewer's title while a borrow request must carry Alice's: she
 * searches her own Readmoo shelf by it.
 *
 * Preferences saved before the merge can mark one copy only ("partly"); those records must still show
 * and clear correctly.
 *
 * Mock policy: only the ApiClient and `chrome.storage` are stubbed. `renderShelf` installs fake timers
 * once the shelf has loaded, to step the preference save's debounce, so no case uses `waitFor`.
 *
 * Mirrored by pwa/tests/component/FamilyShelfPage.duplicates.test.tsx.
 */

vi.mock("@/constants", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/constants")>();
  return { ...actual, DEFAULT_API_ENDPOINT: "https://default.workers.dev" };
});

const VIEWER_ID = "user-1";
const ALICE_ID = "user-2";

const DUP_ID = "210000000000001";
const MINE = {
  bookId: DUP_ID,
  title: "小王子",
  author: "安東尼",
  coverUrl: "https://cdn.readmoo.com/cover/1.jpg",
};
const HERS = {
  bookId: DUP_ID,
  title: "小王子（新版）",
  author: "聖修伯里",
  coverUrl: "https://cdn.readmoo.com/cover/2.jpg",
};
const ONLY_MINE = {
  bookId: "210000000000002",
  title: "我的食譜",
  author: "廚師",
  coverUrl: "",
};
const ONLY_HERS = {
  bookId: "210000000000003",
  title: "她的遊記",
  author: "旅人",
  coverUrl: "",
};

const MY_REF = familyPrefRef(VIEWER_ID, DUP_ID);
const HER_REF = familyPrefRef(ALICE_ID, DUP_ID);

const VIEWS = {
  all: "所有人的書",
  others: "其他家人的書",
  own: "自己的書",
  alice: "Alice",
  favorites: "我的最愛",
  borrowed: "借閱過",
  hidden: "隱藏的書",
};

interface MockOpts {
  hidden?: string[];
  favorites?: string[];
  borrowedIds?: string[];
  aliceCanLend?: BoolFlag;
  /** The viewer already has a PENDING request for the shared book. */
  pending?: boolean;
}

function createMockApiClient(opts: MockOpts) {
  const toEntry = (b: typeof MINE) => ({
    ...b,
    isbn: "",
    readmooUrl: `https://readmoo.com/book/${b.bookId}`,
    category: "",
    isShared: BoolFlag.TRUE,
  });
  const member = (
    userId: string,
    displayName: string,
    books: Array<typeof MINE>,
  ) => ({
    userId,
    displayName,
    books: books.map(toEntry),
    lastUpdated: "2026-01-01",
  });
  const pendingRequest = {
    requestId: "req-1",
    familyId: "fam-1",
    borrowerId: VIEWER_ID,
    borrowerName: "我",
    ownerId: ALICE_ID,
    bookId: DUP_ID,
    bookTitle: HERS.title,
    bookAuthor: "",
    bookCoverUrl: "",
    status: BorrowStatus.PENDING,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
  };
  const updateFamilyPrefs = vi
    .fn()
    .mockResolvedValue({ data: { ok: true, hidden: [], favorites: [] } });
  const createBorrowRequest = vi.fn().mockResolvedValue(undefined);
  const apiClient = {
    getPersonalBooks: vi.fn().mockResolvedValue({
      data: {
        familyShelfPrefs: {
          hidden: opts.hidden ?? [],
          favorites: opts.favorites ?? [],
        },
      },
    }),
    updateFamilyPrefs,
    getFamilyMembers: vi.fn().mockResolvedValue({
      data: {
        familyId: "fam-1",
        ownerId: VIEWER_ID,
        members: [
          { userId: VIEWER_ID, displayName: "我" },
          {
            userId: ALICE_ID,
            displayName: "Alice",
            canLend: opts.aliceCanLend ?? BoolFlag.TRUE,
          },
        ],
      },
    }),
    getFamilyBookshelf: vi.fn().mockResolvedValue({
      data: {
        familyId: "fam-1",
        members: [
          member(VIEWER_ID, "我", [MINE, ONLY_MINE]),
          member(ALICE_ID, "Alice", [HERS, ONLY_HERS]),
        ],
      },
    }),
    listBorrowRequests: vi
      .fn()
      .mockResolvedValue(opts.pending ? [pendingRequest] : []),
    borrowedBooks: {
      get: vi.fn().mockResolvedValue({ data: opts.borrowedIds ?? [] }),
    },
    createBorrowRequest,
    getEndpoint: vi.fn().mockReturnValue("https://test.workers.dev"),
    setEndpoint: vi.fn(),
    setAuthToken: vi.fn(),
  } as unknown as ApiClient;
  return { apiClient, updateFamilyPrefs, createBorrowRequest };
}

/** Renders inside `act` so the whole initial load has committed, then switches to fake timers. */
async function renderShelf(opts: MockOpts = {}) {
  const mock = createMockApiClient(opts);
  await act(async () => {
    render(
      <FamilyDataProvider
        familyId="fam-1"
        userId={VIEWER_ID}
        apiClient={mock.apiClient}
      >
        <FamilyShelf userId={VIEWER_ID} />
      </FamilyDataProvider>,
    );
  });
  await waitFor(() => {
    expect(screen.getByText(ONLY_HERS.title)).toBeInTheDocument();
  });
  vi.useFakeTimers();
  return mock;
}

/** The card holding `title`: its nearest ancestor that also holds a 更多選項 button. */
function cardOf(title: string): HTMLElement {
  let el: HTMLElement | null = screen.getByText(title);
  while (el) {
    if (within(el).queryByRole("button", { name: "更多選項" })) return el;
    el = el.parentElement;
  }
  throw new Error(`card root not found for ${title}`);
}

/** Every card on screen has exactly one 更多選項 button. */
const cardCount = () =>
  screen.queryAllByRole("button", { name: "更多選項" }).length;

/** The shared book's cards on screen, as [title, owners]; both copies' titles are looked up. */
function sharedCards(): Array<[string, string | undefined]> {
  return [MINE.title, HERS.title].flatMap((title) =>
    screen
      .queryAllByText(title)
      .map((): [string, string | undefined] => [title, ownersOn(title)]),
  );
}

function ownersOn(title: string): string | undefined {
  const names = within(cardOf(title)).queryAllByText(/^(我|Alice|我、Alice)$/);
  if (names.length > 1) throw new Error(`two owner lines on ${title}`);
  return names[0]?.textContent ?? undefined;
}

function selectView(label: string) {
  fireEvent.click(memberFilterTrigger());
  const option = screen
    .getAllByRole("option")
    .find((el) => el.textContent?.startsWith(label));
  if (!option) throw new Error(`member option not found: ${label}`);
  fireEvent.click(option);
}

function pressHeart(title: string, label: "加入最愛" | "取消最愛") {
  fireEvent.click(within(cardOf(title)).getByRole("button", { name: label }));
}

function pressMenuItem(title: string, label: "隱藏書籍" | "取消隱藏") {
  fireEvent.click(
    within(cardOf(title)).getByRole("button", { name: "更多選項" }),
  );
  fireEvent.click(screen.getByRole("menuitem", { name: label }));
}

/** Runs well past the save's debounce, so a second request would show up too. */
async function letPrefsSave() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(FLUSH_DEBOUNCE_MS * 5);
  });
}

describe("FamilyShelf — a book two members share", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(chrome.storage.local.get).mockResolvedValue({} as never);
  });

  afterEach(async () => {
    vi.useRealTimers();
    await act(async () => {});
  });

  it.each([
    { view: VIEWS.all, card: [MINE.title, "我、Alice"], cards: 3 },
    { view: VIEWS.others, card: [HERS.title, "Alice"], cards: 2 },
    { view: VIEWS.own, card: [MINE.title, "我"], cards: 2 },
    { view: VIEWS.alice, card: [HERS.title, "Alice"], cards: 2 },
  ])("is one card in $view, naming $card.1", async ({ view, card, cards }) => {
    await renderShelf();
    selectView(view);
    expect(sharedCards()).toEqual([card]);
    expect(cardCount()).toBe(cards);
  });

  it.each<{ name: string; opts: MockOpts; expected: Record<string, number> }>([
    {
      name: "nothing is marked",
      opts: {},
      expected: { 所有人的書: 3, 我的最愛: 0, 借閱過: 0, 隱藏的書: 0 },
    },
    {
      name: "both copies are favorites and the book was borrowed before",
      opts: { favorites: [MY_REF, HER_REF], borrowedIds: [DUP_ID] },
      expected: { 所有人的書: 3, 我的最愛: 1, 借閱過: 1, 隱藏的書: 0 },
    },
    {
      name: "both copies are hidden",
      opts: { hidden: [MY_REF, HER_REF] },
      expected: { 所有人的書: 2, 我的最愛: 0, 借閱過: 0, 隱藏的書: 1 },
    },
    {
      name: "only Alice's copy is hidden and a favorite",
      opts: { hidden: [HER_REF], favorites: [HER_REF] },
      expected: { 所有人的書: 3, 我的最愛: 1, 借閱過: 0, 隱藏的書: 1 },
    },
  ])(
    "shows as many cards as each option's count when $name",
    async ({ opts, expected }) => {
      await renderShelf(opts);
      const counts: Record<string, number> = {};
      for (const view of Object.values(VIEWS)) {
        counts[view] = Number(menuOptionCount(view));
        selectView(view);
        expect([view, triggerCount(), cardCount()]).toEqual([
          view,
          String(counts[view]),
          counts[view],
        ]);
      }
      expect(counts).toMatchObject(expected);
    },
  );

  // The card stays mounted across the switch, so a failed cover must not stick to it.
  it.each(["切換為網格檢視", "切換為列表檢視"])(
    "shows the viewer's own cover after Alice's failed to load (%s)",
    async (layout) => {
      await renderShelf();
      const layoutButton = screen.getByRole("button", { name: layout });
      fireEvent.click(layoutButton);
      expect(layoutButton).toHaveAttribute("aria-pressed", "true");

      selectView(VIEWS.others);
      const herCover = screen.getByAltText(HERS.title);
      expect(herCover).toHaveAttribute("src", HERS.coverUrl);
      fireEvent.error(herCover);
      expect(screen.queryByAltText(HERS.title)).not.toBeInTheDocument();

      selectView(VIEWS.own);
      expect(sharedCards()).toEqual([[MINE.title, "我"]]);
      const myCover = within(cardOf(MINE.title)).queryByRole("img");
      expect(myCover?.getAttribute("src")).toBe(MINE.coverUrl);
    },
  );

  describe("borrowing", () => {
    it("asks Alice at once, by her own copy's title, author and cover", async () => {
      const { createBorrowRequest } = await renderShelf();
      selectView(VIEWS.all);

      await act(async () => {
        fireEvent.click(
          within(cardOf(MINE.title)).getByRole("button", { name: "申請借閱" }),
        );
      });

      expect(createBorrowRequest.mock.calls).toEqual([
        [
          "fam-1",
          {
            bookId: DUP_ID,
            bookTitle: HERS.title,
            bookAuthor: HERS.author,
            bookCoverUrl: HERS.coverUrl,
            ownerId: ALICE_ID,
          },
        ],
      ]);
      expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    });

    it("has no button while Alice's lending is off", async () => {
      await renderShelf({ aliceCanLend: BoolFlag.FALSE });
      selectView(VIEWS.all);
      expect(sharedCards()).toEqual([[MINE.title, "我、Alice"]]);
      expect(
        screen.queryByRole("button", { name: /^申請/ }),
      ).not.toBeInTheDocument();
    });

    it("shows a disabled 申請中 while a request is pending", async () => {
      const { createBorrowRequest } = await renderShelf({ pending: true });
      selectView(VIEWS.all);
      const button = within(cardOf(MINE.title)).getByRole("button", {
        name: "申請中",
      });
      expect(button).toBeDisabled();
      fireEvent.click(button);
      expect(createBorrowRequest).not.toHaveBeenCalled();
    });
  });

  describe("favoriting", () => {
    it("clears a partly favorited book in one request, then marks both copies in one", async () => {
      const { updateFamilyPrefs } = await renderShelf({ favorites: [HER_REF] });
      selectView(VIEWS.all);

      pressHeart(MINE.title, "取消最愛");
      await letPrefsSave();
      expect(updateFamilyPrefs.mock.calls).toEqual([
        [VIEWER_ID, { hidden: [], favorites: [] }],
      ]);

      updateFamilyPrefs.mockClear();
      pressHeart(MINE.title, "加入最愛");
      await letPrefsSave();
      expect(updateFamilyPrefs.mock.calls).toEqual([
        [VIEWER_ID, { hidden: [], favorites: [MY_REF, HER_REF] }],
      ]);
      expect(menuOptionCount(VIEWS.favorites)).toBe("1");
    });

    it("names both owners in 我的最愛 when only one copy is a favorite", async () => {
      await renderShelf({ favorites: [HER_REF] });
      selectView(VIEWS.favorites);
      expect(sharedCards()).toEqual([[MINE.title, "我、Alice"]]);
    });
  });

  describe("hiding", () => {
    it("hides both copies in one request, and brings both back in one", async () => {
      const { updateFamilyPrefs } = await renderShelf();
      selectView(VIEWS.all);

      pressMenuItem(MINE.title, "隱藏書籍");
      expect(sharedCards()).toEqual([]);
      await letPrefsSave();
      expect(updateFamilyPrefs.mock.calls).toEqual([
        [VIEWER_ID, { hidden: [MY_REF, HER_REF], favorites: [] }],
      ]);

      updateFamilyPrefs.mockClear();
      selectView(VIEWS.hidden);
      expect(sharedCards()).toEqual([[MINE.title, "我、Alice"]]);
      pressMenuItem(MINE.title, "取消隱藏");
      expect(sharedCards()).toEqual([]);
      await letPrefsSave();
      expect(updateFamilyPrefs.mock.calls).toEqual([
        [VIEWER_ID, { hidden: [], favorites: [] }],
      ]);
    });

    it("splits a partly hidden book: each view names the owner that belongs in it", async () => {
      await renderShelf({ hidden: [HER_REF] });
      selectView(VIEWS.all);
      expect(sharedCards()).toEqual([[MINE.title, "我"]]);
      selectView(VIEWS.hidden);
      expect(sharedCards()).toEqual([[HERS.title, "Alice"]]);
    });
  });

  // Neither view lists the viewer's own copy, so a press there must not reach it.
  describe.each([{ view: VIEWS.others }, { view: VIEWS.alice }])(
    "in $view",
    ({ view }) => {
      it("un-favorites Alice's copy only, and the book stays in 我的最愛", async () => {
        const { updateFamilyPrefs } = await renderShelf({
          favorites: [MY_REF, HER_REF],
        });
        selectView(view);

        pressHeart(HERS.title, "取消最愛");
        await letPrefsSave();

        expect(updateFamilyPrefs.mock.calls).toEqual([
          [VIEWER_ID, { hidden: [], favorites: [MY_REF] }],
        ]);
        selectView(VIEWS.favorites);
        expect(sharedCards()).toEqual([[MINE.title, "我、Alice"]]);
      });

      it("hides Alice's copy only, and 所有人的書 still lists the viewer's", async () => {
        const { updateFamilyPrefs } = await renderShelf();
        selectView(view);

        pressMenuItem(HERS.title, "隱藏書籍");
        await letPrefsSave();

        expect(updateFamilyPrefs.mock.calls).toEqual([
          [VIEWER_ID, { hidden: [HER_REF], favorites: [] }],
        ]);
        expect(sharedCards()).toEqual([]);
        selectView(VIEWS.all);
        expect(sharedCards()).toEqual([[MINE.title, "我"]]);
      });
    },
  );
});
