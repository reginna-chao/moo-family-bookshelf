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
import type { BookSeries } from "moo-family-bookshelf-shared/api/bookSeries";
import { FamilyShelf } from "@/dialog/FamilyShelf";
import { FamilyDataProvider, useFamilyData } from "@/dialog/FamilyDataContext";
import { BoolFlag, type ApiClient, type BookEntry } from "@/api/client";
import { memberFilterTrigger } from "./helpers/memberFilter";

/**
 * Series view of the family shelf, end to end below the ApiClient: the 書籍／系列 switch, the series
 * cards, an open series and the way back, with where the keyboard focus lands at each step.
 *
 * Fixture: Alice and Bob both share 「啟程」 (one bookId) but synced at different times, so their copies
 * carry different orders and titles; the shelf merges them into one volume under Alice's title, the
 * first in the list. 「中途」 sits between the two stored orders. No volume title holds its series' name,
 * so a hit for the name can only come from the series field. Carol shares one book without a series.
 *
 * Mock policy: only the ApiClient and `chrome.storage` are stubbed. Cases that search install fake
 * timers after the shelf has loaded, to step the search debounce; they never use `waitFor`.
 *
 * Mirrored by pwa/tests/component/FamilyShelfPage.series.test.tsx.
 */

vi.mock("@/constants", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/constants")>();
  return { ...actual, DEFAULT_API_ENDPOINT: "https://default.workers.dev" };
});

/** Literals from src/dialog/FamilySeriesList.tsx. */
const EMPTY_SEARCH = "找不到符合的系列";
const EMPTY_NO_DATA =
  "還沒有系列資料。家人更新擴充功能並同步書單後，同系列的書就會出現在這裡。";
const EMPTY_FILTER = "目前篩選條件下沒有系列書籍";
const EMPTY_MESSAGES = [EMPTY_SEARCH, EMPTY_NO_DATA, EMPTY_FILTER];

/** Longer than the 300 ms debounce in src/dialog/useSearch.ts. */
const PAST_SEARCH_DEBOUNCE_MS = 400;

const VIEWER_ID = "user-1";
const ALICE_ID = "user-2";
const BOB_ID = "user-3";
const CAROL_ID = "user-4";

const GALAXY = "銀河鐵道";
const OCEAN = "深海探險";
const FIRST_ID = "210000000000001";
const OCEAN_ID = "210000000000005";
const cover = (n: number) => `https://cdn.readmoo.com/cover/${n}.jpg`;

function book(
  bookId: string,
  title: string,
  series?: BookSeries,
  coverUrl = "",
): BookEntry {
  return {
    bookId,
    title,
    author: "作者",
    isbn: "",
    coverUrl,
    readmooUrl: `https://readmoo.com/book/${bookId}`,
    category: "",
    isShared: BoolFlag.TRUE,
    ...series,
  };
}

const galaxy = (seriesOrder: number): BookSeries => ({
  seriesId: "s-galaxy",
  seriesTitle: GALAXY,
  seriesOrder,
});

const ALICE_BOOKS = [
  book("210000000000004", "終點", galaxy(4), cover(4)),
  book(FIRST_ID, "啟程", galaxy(1), cover(1)),
  book("210000000000002", "中途", galaxy(2), cover(1)),
  book(OCEAN_ID, "潛航", {
    seriesId: "s-ocean",
    seriesTitle: OCEAN,
    seriesOrder: 1,
  }),
  book("210000000000006", "單行本"),
];
/** Bob's title for 「啟程」; on screen only where Alice's copy is filtered out. */
const BOB_TITLE = "啟程（新版）";
const BOB_BOOKS = [
  book(FIRST_ID, BOB_TITLE, galaxy(3), "https://evil.example/x.jpg"),
];
const CAROL_BOOKS = [book("210000000000007", "食譜")];

/** The highest stored order wins for 「啟程」 (3), so it follows 「中途」 (2). */
const GALAXY_VOLUMES = ["中途", "啟程", "終點"];
const ALL_TITLES = [...GALAXY_VOLUMES, "潛航", "單行本", "食譜"];

interface MockOpts {
  /** False: nobody's book carries a series. */
  withSeries?: boolean;
  createBorrowRequest?: ReturnType<typeof vi.fn>;
}

function createMockApiClient(opts: MockOpts = {}) {
  const createBorrowRequest =
    opts.createBorrowRequest ?? vi.fn().mockResolvedValue(undefined);
  const member = (userId: string, displayName: string, books: BookEntry[]) => ({
    userId,
    displayName,
    books: opts.withSeries === false ? books.filter((b) => !b.seriesId) : books,
    lastUpdated: "2026-01-01",
  });
  const people = [
    member(VIEWER_ID, "我", []),
    member(ALICE_ID, "Alice", ALICE_BOOKS),
    member(BOB_ID, "Bob", BOB_BOOKS),
    member(CAROL_ID, "Carol", CAROL_BOOKS),
  ];
  /** From the next read on, nobody shares any volume of 深海探險, or Alice does again. */
  const setOceanShared = (shared: boolean) => {
    const members = shared
      ? people
      : people.map((m) => ({
          ...m,
          books: m.books.filter((b) => b.bookId !== OCEAN_ID),
        }));
    getFamilyBookshelf.mockResolvedValue({
      data: { familyId: "fam-1", members },
    });
  };
  const getFamilyBookshelf = vi
    .fn()
    .mockResolvedValue({ data: { familyId: "fam-1", members: people } });
  const apiClient = {
    getPersonalBooks: vi.fn().mockResolvedValue({
      data: { familyShelfPrefs: { hidden: [], favorites: [] } },
    }),
    updateFamilyPrefs: vi.fn().mockResolvedValue({
      data: { ok: true, hidden: [], favorites: [] },
    }),
    getFamilyMembers: vi.fn().mockResolvedValue({
      data: {
        familyId: "fam-1",
        ownerId: VIEWER_ID,
        members: people.map(({ userId, displayName }) => ({
          userId,
          displayName,
        })),
      },
    }),
    getFamilyBookshelf,
    listBorrowRequests: vi.fn().mockResolvedValue([]),
    borrowedBooks: { get: vi.fn().mockResolvedValue({ data: [] }) },
    createBorrowRequest,
    getEndpoint: vi.fn().mockReturnValue("https://test.workers.dev"),
    setEndpoint: vi.fn(),
    setAuthToken: vi.fn(),
  } as unknown as ApiClient;
  return { apiClient, createBorrowRequest, setOceanShared };
}

/** Re-reads the bookshelf the way any other screen does, through the provider. */
function RefreshProbe() {
  const { refreshBookshelf } = useFamilyData();
  return <button onClick={() => void refreshBookshelf()}>refresh-probe</button>;
}

/** Renders inside `act` so the provider's whole initial load has committed before any assertion. */
async function renderShelf(opts: MockOpts = {}, pageSize?: number) {
  const mock = createMockApiClient(opts);
  await act(async () => {
    render(
      <FamilyDataProvider
        familyId="fam-1"
        userId={VIEWER_ID}
        apiClient={mock.apiClient}
      >
        <FamilyShelf userId={VIEWER_ID} pageSize={pageSize} />
        <RefreshProbe />
      </FamilyDataProvider>,
    );
  });
  await waitFor(() => {
    expect(groupingButton("書籍")).toBeInTheDocument();
  });
  return mock;
}

function groupingButton(name: "書籍" | "系列"): HTMLElement {
  const group = screen.getByRole("group", { name: "家庭書櫃分組方式" });
  return within(group).getByRole("button", { name });
}

function showSeries() {
  fireEvent.click(groupingButton("系列"));
}

/** A series card's accessible name is its series name and count; matched whole. */
function querySeriesCard(title: string, count: number): HTMLElement | null {
  return (
    screen
      .queryAllByRole("button")
      .find((el) => el.textContent === `${title}${count} 本`) ?? null
  );
}

function seriesCard(title: string, count: number): HTMLElement {
  const card = querySeriesCard(title, count);
  if (!card) throw new Error(`series card not found: ${title} ${count} 本`);
  return card;
}

function openSeries(title: string, count: number) {
  fireEvent.click(seriesCard(title, count));
}

const backButton = () => screen.getByRole("button", { name: "返回系列" });

/** Book titles on screen, in document order. */
function shownTitles(): string[] {
  const found = [...ALL_TITLES, BOB_TITLE].flatMap((title) =>
    screen.queryAllByText(title),
  );
  found.sort((a, b) =>
    a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1,
  );
  return found.map((el) => el.textContent ?? "");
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

function hideBook(title: string) {
  fireEvent.click(
    within(cardOf(title)).getByRole("button", { name: "更多選項" }),
  );
  fireEvent.click(screen.getByRole("menuitem", { name: "隱藏書籍" }));
}

function selectFilter(label: string) {
  fireEvent.click(memberFilterTrigger());
  const option = screen
    .getAllByRole("option")
    .find((el) => el.textContent?.startsWith(label));
  if (!option) throw new Error(`member option not found: ${label}`);
  fireEvent.click(option);
}

function chooseSort(label: string) {
  fireEvent.click(screen.getByRole("button", { name: "排序方式" }));
  fireEvent.click(screen.getByRole("option", { name: label }));
}

/** The series cards' texts, in document order. */
function shownSeries(): string[] {
  return screen
    .queryAllByRole("button")
    .map((el) => el.textContent ?? "")
    .filter((text) => [GALAXY, OCEAN].some((title) => text.startsWith(title)));
}

const searchBox = () => screen.getByRole("textbox", { name: "搜尋書名或作者" });

/** Needs fake timers. */
function search(value: string) {
  fireEvent.change(searchBox(), { target: { value } });
  act(() => {
    vi.advanceTimersByTime(PAST_SEARCH_DEBOUNCE_MS);
  });
}

function expectOnlyMessage(message: string) {
  const shown = EMPTY_MESSAGES.filter((m) => screen.queryByText(m) !== null);
  expect(shown).toEqual([message]);
}

/** The text that counts search results, or null. */
function searchCount(): string | null {
  return screen.queryByTestId("search-count")?.textContent ?? null;
}

const COUNT_TEXT = {
  oneSeries: "顯示 1 / 2 個系列",
  galaxyBooks: "顯示 3 / 6 本",
};

describe("FamilyShelf — series view", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(chrome.storage.local.get).mockResolvedValue({} as never);
  });

  afterEach(async () => {
    vi.useRealTimers();
    await act(async () => {});
    // The sort menu persists its choice there.
    await chrome.storage.local.clear();
  });

  describe("the 書籍／系列 switch", () => {
    it("starts on books, and 系列 leaves only the series cards with their counts", async () => {
      await renderShelf();
      expect(groupingButton("書籍")).toHaveAttribute("aria-pressed", "true");
      expect(groupingButton("系列")).toHaveAttribute("aria-pressed", "false");
      expect([...shownTitles()].sort()).toEqual([...ALL_TITLES].sort());
      const viewMode = { name: "家庭書櫃顯示模式" };
      expect(screen.getByRole("group", viewMode)).toBeInTheDocument();

      showSeries();

      expect(groupingButton("書籍")).toHaveAttribute("aria-pressed", "false");
      expect(groupingButton("系列")).toHaveAttribute("aria-pressed", "true");
      expect(shownTitles()).toEqual([]);
      // The two family copies of 「啟程」 count once.
      expect(querySeriesCard(GALAXY, 3)).toBeInTheDocument();
      expect(querySeriesCard(OCEAN, 1)).toBeInTheDocument();
      expect(screen.queryByRole("group", viewMode)).not.toBeInTheDocument();

      fireEvent.click(groupingButton("書籍"));
      expect([...shownTitles()].sort()).toEqual([...ALL_TITLES].sort());
      expect(querySeriesCard(GALAXY, 3)).toBeNull();
    });

    it("counts only the volumes the member filter leaves, and stays on series", async () => {
      await renderShelf();
      showSeries();

      selectFilter("Bob");

      expect(groupingButton("系列")).toHaveAttribute("aria-pressed", "true");
      expect(querySeriesCard(GALAXY, 1)).toBeInTheDocument();
      expect(screen.queryByText(OCEAN)).not.toBeInTheDocument();
      openSeries(GALAXY, 1);
      expect(shownTitles()).toEqual([BOB_TITLE]);
    });
  });

  // A → Z moves the cards; only Z → A differs from the volumes' series order.
  it("sorts the cards by the sort menu, and an open series always by volume", async () => {
    await renderShelf();
    showSeries();
    expect(shownSeries()).toEqual([`${GALAXY}3 本`, `${OCEAN}1 本`]);

    chooseSort("書名 A → Z");
    expect(shownSeries()).toEqual([`${OCEAN}1 本`, `${GALAXY}3 本`]);

    chooseSort("書名 Z → A");
    expect(shownSeries()).toEqual([`${GALAXY}3 本`, `${OCEAN}1 本`]);
    openSeries(GALAXY, 3);
    expect(shownTitles()).toEqual(GALAXY_VOLUMES);
  });

  describe("an open series", () => {
    it("lists its volumes in order, a volume two members share once, under its own header", async () => {
      await renderShelf();
      showSeries();
      openSeries(GALAXY, 3);

      expect(shownTitles()).toEqual(GALAXY_VOLUMES);
      expect(screen.getByRole("heading", { name: GALAXY })).toBeInTheDocument();
      expect(screen.getByText("Alice、Bob")).toBeInTheDocument();
      expect(screen.getByText("3 本")).toBeInTheDocument();
      expect(
        screen.queryByRole("textbox", { name: "搜尋書名或作者" }),
      ).not.toBeInTheDocument();
    });

    it("focuses 返回系列, and gives the focus back to the same card on return", async () => {
      await renderShelf();
      showSeries();
      openSeries(OCEAN, 1);
      expect(backButton()).toHaveFocus();

      fireEvent.click(backButton());

      expect(shownTitles()).toEqual([]);
      expect(seriesCard(OCEAN, 1)).toHaveFocus();
      expect(seriesCard(GALAXY, 3)).not.toHaveFocus();
    });

    it("lets the viewer borrow a volume from an owner, by that owner's title", async () => {
      const { createBorrowRequest } = await renderShelf();
      showSeries();
      openSeries(GALAXY, 3);

      await act(async () => {
        fireEvent.click(
          within(cardOf("啟程")).getByRole("button", {
            name: "申請借閱",
          }),
        );
      });

      expect(createBorrowRequest).toHaveBeenCalledTimes(1);
      expect(createBorrowRequest).toHaveBeenCalledWith(
        "fam-1",
        expect.objectContaining({
          bookId: FIRST_ID,
          bookTitle: "啟程",
          ownerId: ALICE_ID,
        }),
      );
    });

    it("shows a failed borrow there", async () => {
      await renderShelf({
        createBorrowRequest: vi.fn().mockRejectedValue(new Error("offline")),
      });
      showSeries();
      openSeries(OCEAN, 1);
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();

      await act(async () => {
        fireEvent.click(
          within(cardOf("潛航")).getByRole("button", { name: "申請借閱" }),
        );
      });

      expect(screen.getByRole("alert")).not.toBeEmptyDOMElement();
      expect(backButton()).toBeInTheDocument();
    });

    it("lets the viewer favorite one volume and hide another", async () => {
      await renderShelf();
      showSeries();
      openSeries(GALAXY, 3);

      fireEvent.click(
        within(cardOf("啟程")).getByRole("button", { name: "加入最愛" }),
      );
      const favorites = GALAXY_VOLUMES.filter((title) =>
        within(cardOf(title)).queryByRole("button", { name: "取消最愛" }),
      );
      expect(favorites).toEqual(["啟程"]);

      hideBook("中途");
      expect(shownTitles()).toEqual(["啟程", "終點"]);
      expect(screen.getByText("2 本")).toBeInTheDocument();
    });

    it("goes back to the list with the focus on the list itself once its last volume is hidden", async () => {
      await renderShelf();
      showSeries();
      openSeries(OCEAN, 1);

      hideBook("潛航");

      expect(
        screen.queryByRole("button", { name: "返回系列" }),
      ).not.toBeInTheDocument();
      expect(screen.queryByText(OCEAN)).not.toBeInTheDocument();
      const focused = document.activeElement;
      expect(focused).not.toBe(document.body);
      expect(focused).toHaveAttribute("tabindex", "-1");
      expect(focused).toContainElement(seriesCard(GALAXY, 3));
    });

    it("closes when its last volume is unshared, and does not open by itself when it is shared again", async () => {
      const { setOceanShared } = await renderShelf();
      const refresh = () =>
        act(async () => {
          fireEvent.click(
            screen.getByRole("button", { name: "refresh-probe" }),
          );
        });
      showSeries();
      openSeries(OCEAN, 1);

      setOceanShared(false);
      await refresh();
      expect(
        screen.queryByRole("button", { name: "返回系列" }),
      ).not.toBeInTheDocument();
      expect(querySeriesCard(OCEAN, 1)).toBeNull();
      expect(querySeriesCard(GALAXY, 3)).toBeInTheDocument();

      setOceanShared(true);
      await refresh();
      expect(querySeriesCard(OCEAN, 1)).toBeInTheDocument();
      expect(shownTitles()).toEqual([]);
    });
  });

  describe("search", () => {
    it("finds the volumes by series name in the books view", async () => {
      await renderShelf();
      vi.useFakeTimers();

      search(GALAXY);

      expect([...shownTitles()].sort()).toEqual([...GALAXY_VOLUMES].sort());
      expect(searchCount()).toBe(COUNT_TEXT.galaxyBooks);
    });

    it("finds the series by name, counting series", async () => {
      await renderShelf();
      showSeries();
      vi.useFakeTimers();
      expect(searchCount()).toBeNull();

      search(GALAXY);

      expect(querySeriesCard(GALAXY, 3)).toBeInTheDocument();
      expect(screen.queryByText(OCEAN)).not.toBeInTheDocument();
      expect(searchCount()).toBe(COUNT_TEXT.oneSeries);
    });

    it.each([
      { name: "the title shown", term: "啟程" },
      { name: "the other owner's title", term: "新版" },
    ])(
      "counts and opens only the volume found by $name, with no result count while open",
      async ({ term }) => {
        await renderShelf();
        showSeries();
        vi.useFakeTimers();

        search(term);
        openSeries(GALAXY, 1);

        expect(shownTitles()).toEqual(["啟程"]);
        expect(searchCount()).toBeNull();
      },
    );

    it("never takes the focus from the search box when the card returned to re-appears", async () => {
      await renderShelf();
      showSeries();
      openSeries(OCEAN, 1);
      fireEvent.click(backButton());
      // Positive companion: this card did take the focus once.
      expect(seriesCard(OCEAN, 1)).toHaveFocus();
      vi.useFakeTimers();
      act(() => searchBox().focus());

      search(GALAXY);
      expect(screen.queryByText(OCEAN)).not.toBeInTheDocument();
      expect(searchBox()).toHaveFocus();

      search("");
      expect(querySeriesCard(OCEAN, 1)).toBeInTheDocument();
      expect(searchBox()).toHaveFocus();
    });
  });

  describe("series covers", () => {
    /** The stack's layers, and the image sources in them, front first. */
    function coversOf(card: HTMLElement) {
      return {
        layers: card.firstElementChild?.children.length,
        images: [...card.querySelectorAll("img")].map((img) => img.src),
      };
    }

    it("stacks different covers in volume order, leaving out repeats and foreign hosts", async () => {
      await renderShelf();
      showSeries();
      expect(coversOf(seriesCard(GALAXY, 3))).toEqual({
        layers: 2,
        images: [cover(1), cover(4)],
      });
    });

    it("shows one blank cover when no volume has a usable one", async () => {
      await renderShelf();
      showSeries();
      expect(coversOf(seriesCard(OCEAN, 1))).toEqual({ layers: 1, images: [] });
    });
  });

  describe("empty messages", () => {
    it("says no series matches while searching", async () => {
      await renderShelf();
      showSeries();
      vi.useFakeTimers();
      search("完全不存在");
      expectOnlyMessage(EMPTY_SEARCH);
    });

    it("explains how series data arrives when nobody's book has any", async () => {
      await renderShelf({ withSeries: false });
      showSeries();
      expectOnlyMessage(EMPTY_NO_DATA);
    });

    it("blames the filter when the family has series outside it", async () => {
      await renderShelf();
      showSeries();
      selectFilter("Carol");
      expectOnlyMessage(EMPTY_FILTER);
    });
  });

  describe("load more", () => {
    const loadMore = () =>
      screen.queryByRole("button", { name: /^載入更多/ })?.textContent ?? null;

    it("pages the series, and lists every volume of an open one", async () => {
      await renderShelf({}, 1);
      expect(loadMore()).toBe("載入更多（已顯示 1 / 共 6 本）");

      showSeries();
      expect(loadMore()).toBe("載入更多（已顯示 1 / 共 2 個系列）");
      expect(screen.queryByText(OCEAN)).not.toBeInTheDocument();

      openSeries(GALAXY, 3);
      expect(shownTitles()).toEqual(GALAXY_VOLUMES);
      expect(loadMore()).toBeNull();
      fireEvent.click(backButton());

      fireEvent.click(screen.getByRole("button", { name: /^載入更多/ }));
      expect(querySeriesCard(GALAXY, 3)).toBeInTheDocument();
      expect(querySeriesCard(OCEAN, 1)).toBeInTheDocument();
      expect(loadMore()).toBeNull();
    });
  });
});
