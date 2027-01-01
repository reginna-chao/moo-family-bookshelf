import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import "@testing-library/jest-dom/vitest";
import {
  render,
  screen,
  fireEvent,
  waitFor,
  act,
  within,
} from "@testing-library/react";
import React from "react";
import type { BookSeries } from "moo-family-bookshelf-shared/api/bookSeries";
import {
  BATCH_ALL_PENDING_TEXT,
  BORROW_BATCH_UNSUPPORTED_TEXT,
  PREF_CAP_TEXT,
  borrowBatchSentText,
} from "moo-family-bookshelf-shared/borrow/batchMessages";
import { buildBorrowFailureText } from "moo-family-bookshelf-shared/borrow/messages";
import type {
  BorrowBatchResult,
  CreateBorrowPayload,
} from "moo-family-bookshelf-shared/borrow/types";
import { FAMILY_PREF_BATCH_TOTAL_MAX } from "moo-family-bookshelf-shared/familyShelf/prefLimits";
import { FLUSH_DEBOUNCE_MS } from "moo-family-bookshelf-shared/familyShelf/prefsSync";
import { FamilyShelfToolbar } from "@/components/FamilyShelfToolbar";
import { SeriesDetailHeader } from "@/components/SeriesDetailHeader";
import { FamilyShelfPage } from "@/pages/FamilyShelfPage";
import { FamilyDataProvider, useFamilyData } from "@/hooks/useFamilyData";
import {
  ApiError,
  BoolFlag,
  BorrowStatus,
  type ApiClient,
  type BookEntry,
  type BorrowRequest,
} from "@/api/client";
import { memberFilterTrigger } from "./helpers/memberFilter";

/**
 * Multi-select on the family shelf, end to end below the ApiClient: entering and leaving the mode,
 * hiding and favoriting several books, the batch-borrow window, its notices, and where the keyboard
 * focus lands after each step.
 *
 * Fixture: Bob lends to nobody. 「書五」 is shared by Bob (listed first, so the card shows his title) and
 * by Alice under another title, so it can still be requested — from Alice, by her title. 「書六」 is
 * Bob's only, so it cannot. 「書一」「書二」 form the series 「星海」, 「書四」 the series 「山岳」.
 *
 * Mock policy: only the ApiClient is stubbed. Cases that search or wait for the preference save
 * install fake timers after the shelf has loaded and never use `waitFor` from there on.
 *
 * Focus: `fireEvent.click` moves no focus, so wherever a case finds the focus, production put it.
 *
 * What each piece does by itself is in ShelfActionMenu.test.tsx, BatchBorrowDialog.test.tsx,
 * FamilyBook{Card,Row}.selection.test.tsx and unit/hooks/use{ShelfSelection,BatchBorrow}.test.ts.
 *
 * Mirrors extension/tests/component/FamilyShelf.multiselect.test.tsx.
 */

/** Longer than the 300 ms debounce in pwa/src/hooks/useSearch.ts. */
const PAST_SEARCH_DEBOUNCE_MS = 400;

const FAMILY_ID = "fam-1";
const VIEWER_ID = "user-self";
const ALICE_ID = "user-alice";
const BOB_ID = "user-bob";

const STARS = "星海";
const MOUNTAINS = "山岳";
const ALICE_TITLE_OF_FIVE = "第五本書";
const ALL_TITLES = ["書一", "書二", "書三", "書四", "書五", "書六"];

const SEND = "送出申請";
const LENDING_DISABLED_TEXT = buildBorrowFailureText("LENDING_DISABLED");

function book(bookId: string, title: string, series?: BookSeries): BookEntry {
  return {
    bookId,
    title,
    author: `${title}的作者`,
    isbn: "",
    coverUrl: `https://cdn.readmoo.com/cover/${bookId}.jpg`,
    readmooUrl: `https://readmoo.com/book/${bookId}`,
    category: "",
    isShared: BoolFlag.TRUE,
    ...series,
  };
}

const inSeries = (seriesTitle: string, seriesOrder: number): BookSeries => ({
  seriesId: `s-${seriesTitle}`,
  seriesTitle,
  seriesOrder,
});

const PEOPLE = [
  { userId: VIEWER_ID, displayName: "我", books: [] },
  {
    userId: BOB_ID,
    displayName: "Bob",
    canLend: BoolFlag.FALSE,
    books: [book("b5", "書五"), book("b6", "書六")],
  },
  {
    userId: ALICE_ID,
    displayName: "Alice",
    books: [
      book("b1", "書一", inSeries(STARS, 1)),
      book("b2", "書二", inSeries(STARS, 2)),
      book("b3", "書三"),
      book("b4", "書四", inSeries(MOUNTAINS, 1)),
      book("b5", ALICE_TITLE_OF_FIVE),
    ],
  },
];

function pendingRequest(bookId: string): BorrowRequest {
  return {
    requestId: `req-${bookId}`,
    familyId: FAMILY_ID,
    borrowerId: VIEWER_ID,
    borrowerName: "我",
    ownerId: ALICE_ID,
    bookId,
    bookTitle: "",
    bookAuthor: "",
    bookCoverUrl: "",
    status: BorrowStatus.PENDING,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

/** What the server answers when it takes `created` and refuses `rejected` with their codes. */
function batchReply(
  created: string[],
  rejected: Record<string, string> = {},
): BorrowBatchResult {
  return {
    created: created.map(pendingRequest),
    rejected: Object.entries(rejected).map(([bookId, code]) => ({
      bookId,
      ownerId: ALICE_ID,
      code,
    })),
  };
}

type CreateBatch = (
  familyId: string,
  items: CreateBorrowPayload[],
) => Promise<BorrowBatchResult>;

interface MockOpts {
  createBatch?: CreateBatch;
  hidden?: string[];
  favorites?: string[];
  borrowRequests?: BorrowRequest[];
}

function createMockApiClient(opts: MockOpts) {
  const createBatch = vi.fn<CreateBatch>(
    opts.createBatch ??
      (async (_familyId, items) => batchReply(items.map((i) => i.bookId))),
  );
  const updateFamilyPrefs = vi.fn().mockResolvedValue({
    data: { ok: true, hidden: [], favorites: [] },
  });
  const listBorrowRequests = vi
    .fn()
    .mockResolvedValue(opts.borrowRequests ?? []);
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
        familyId: FAMILY_ID,
        ownerId: VIEWER_ID,
        members: PEOPLE.map(({ userId, displayName, canLend }) => ({
          userId,
          displayName,
          canLend,
        })),
      },
    }),
    getFamilyBookshelf: vi.fn().mockResolvedValue({
      data: {
        familyId: FAMILY_ID,
        members: PEOPLE.map(({ userId, displayName, books }) => ({
          userId,
          displayName,
          books,
          lastUpdated: "2026-01-01",
        })),
      },
    }),
    listBorrowRequests,
    borrowedBooks: { get: vi.fn().mockResolvedValue({ data: [] }) },
    borrow: { createBatch },
  } as unknown as ApiClient;
  return { apiClient, createBatch, updateFamilyPrefs, listBorrowRequests };
}

/** Re-reads the borrow list the way any other screen does, through the provider. */
function RefreshProbe() {
  const { refreshBorrowRequests } = useFamilyData();
  return (
    <button onClick={() => void refreshBorrowRequests()}>refresh-probe</button>
  );
}

/** Renders inside `act` so the provider's whole initial load has committed before any assertion. */
async function renderShelf(opts: MockOpts = {}, pageSize?: number) {
  const mock = createMockApiClient(opts);
  await act(async () => {
    render(
      <FamilyDataProvider
        familyId={FAMILY_ID}
        userId={VIEWER_ID}
        apiClient={mock.apiClient}
      >
        <FamilyShelfPage userId={VIEWER_ID} pageSize={pageSize} />
        <RefreshProbe />
      </FamilyDataProvider>,
    );
  });
  await waitFor(() => {
    expect(selectToggle()).toBeInTheDocument();
  });
  return mock;
}

const clickButton = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));

const selectToggle = () => screen.queryByRole("button", { name: "多選" });
const doneToggle = () => screen.getByRole("button", { name: "完成" });
const actionBar = () =>
  screen.queryByRole("toolbar", { name: "批次操作工具列" });
const actionsButton = () => screen.getByRole("button", { name: "動作" });
const selectAllBox = () => screen.queryByRole("checkbox", { name: "全選" });
const groupingButton = (name: "書籍" | "系列") =>
  within(screen.getByRole("group", { name: "家庭書櫃分組方式" })).getByRole(
    "button",
    { name },
  );
const tickBox = (title: string) =>
  screen.getByRole("checkbox", { name: `選取 ${title}` });

function selectedCount(): string | undefined {
  return actionBar()?.querySelector("span")?.textContent ?? undefined;
}

/** Titles of the ticked books on screen, in document order. */
function tickedTitles(): string[] {
  return screen
    .getAllByRole<HTMLInputElement>("checkbox", { name: /^選取 / })
    .filter((el) => el.checked)
    .map((el) => el.getAttribute("aria-label")?.replace("選取 ", "") ?? "");
}

const shownTitles = () =>
  ALL_TITLES.filter((title) => screen.queryByText(title) !== null);

/** Turns the mode on and ticks the books. */
function selectBooks(...titles: string[]) {
  clickButton("多選");
  for (const title of titles) fireEvent.click(tickBox(title));
}

function chooseAction(name: string) {
  fireEvent.click(actionsButton());
  fireEvent.click(screen.getByRole("menuitem", { name }));
}

const dialog = () => screen.queryByRole("dialog");
const sendButton = () => screen.getByRole("button", { name: SEND });

/** Opens the confirm window for the ticked books. */
function openBorrowWindow(count: number) {
  chooseAction(`申請借閱 ${count} 本`);
  expect(dialog()).toHaveAccessibleName(`申請借閱 ${count} 本`);
}

const confirmBorrow = () =>
  act(async () => {
    fireEvent.click(sendButton());
  });

/** Ticks 「書一」 and 「書二」, opens the window and sends. */
async function sendTwoBooks() {
  selectBooks("書一", "書二");
  openBorrowWindow(2);
  await confirmBorrow();
}

const notice = () => screen.queryByRole("status");

function expectNotice(text: string, tone: "green" | "amber") {
  expect(notice()?.textContent).toBe(text);
  expect(notice()).toHaveClass(`bg-${tone}-100`);
}

function selectFilter(label: string) {
  fireEvent.click(memberFilterTrigger());
  const option = screen
    .getAllByRole("option")
    .find((el) => el.textContent?.startsWith(label));
  if (!option) throw new Error(`member option not found: ${label}`);
  fireEvent.click(option);
}

function openSeries(title: string, count: number) {
  const card = screen
    .getAllByRole("button")
    .find((el) => el.textContent === `${title}${count} 本`);
  if (!card) throw new Error(`series card not found: ${title} ${count} 本`);
  fireEvent.click(card);
}

/** Needs fake timers. */
function search(value: string) {
  fireEvent.change(screen.getByRole("textbox", { name: "搜尋書名或作者" }), {
    target: { value },
  });
  act(() => {
    vi.advanceTimersByTime(PAST_SEARCH_DEBOUNCE_MS);
  });
}

/** Runs out the preference-save debounce; needs fake timers. */
const passPrefsDebounce = () =>
  act(async () => {
    vi.advanceTimersByTime(FLUSH_DEBOUNCE_MS);
  });

const ghostRefs = (count: number) =>
  Array.from({ length: count }, (_, i) => `ghost:g${i}`);

describe("FamilyShelfPage — multi-select", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
  });

  afterEach(async () => {
    vi.useRealTimers();
    await act(async () => {});
    localStorage.clear();
  });

  describe("the mode", () => {
    it("shows checkboxes, 全選 and the action bar only between 多選 and 完成", async () => {
      await renderShelf();
      expect(shownTitles()).toEqual(ALL_TITLES);
      expect(screen.queryAllByRole("checkbox")).toEqual([]);
      expect(actionBar()).not.toBeInTheDocument();

      clickButton("多選");

      expect(screen.getAllByRole("checkbox")).toHaveLength(
        ALL_TITLES.length + 1,
      );
      expect(selectAllBox()).toBeInTheDocument();
      expect(selectedCount()).toBe("已選 0 本");
      expect(actionsButton()).toBeDisabled();
      expect(
        screen.queryByRole("button", { name: "更多選項" }),
      ).not.toBeInTheDocument();

      fireEvent.click(tickBox("書一"));
      expect(selectedCount()).toBe("已選 1 本");
      expect(actionsButton()).toBeEnabled();

      fireEvent.click(doneToggle());
      expect(screen.queryAllByRole("checkbox")).toEqual([]);
      expect(actionBar()).not.toBeInTheDocument();
      expect(screen.getAllByRole("button", { name: "更多選項" })).toHaveLength(
        ALL_TITLES.length,
      );

      clickButton("多選");
      expect(tickedTitles()).toEqual([]);
    });

    it.each([
      { layout: "grid", switchName: "切換為網格檢視" },
      { layout: "row", switchName: "切換為列表檢視" },
    ])("ticks books in the $layout layout", async ({ switchName }) => {
      await renderShelf();
      clickButton(switchName);
      expect(screen.getByRole("button", { name: switchName })).toHaveAttribute(
        "aria-pressed",
        "true",
      );

      selectBooks("書二");
      fireEvent.click(screen.getByText("書五"));

      expect(tickedTitles().sort()).toEqual(["書二", "書五"]);
    });

    it("全選 ticks and unticks the books on screen, not the pages still to load", async () => {
      await renderShelf({}, 2);
      clickButton("多選");
      const onScreen = shownTitles();
      expect(onScreen).toHaveLength(2);

      fireEvent.click(tickBox(onScreen[0]));
      expect(selectAllBox()).toBePartiallyChecked();

      fireEvent.click(selectAllBox() as HTMLElement);
      expect(selectAllBox()).toBeChecked();
      expect(selectedCount()).toBe("已選 2 本");

      fireEvent.click(screen.getByRole("button", { name: /^載入更多/ }));
      expect(shownTitles().length).toBeGreaterThan(2);
      expect(tickedTitles().sort()).toEqual([...onScreen].sort());
      expect(selectAllBox()).toBePartiallyChecked();

      fireEvent.click(selectAllBox() as HTMLElement);
      fireEvent.click(selectAllBox() as HTMLElement);
      expect(tickedTitles()).toEqual([]);
      expect(selectAllBox()).not.toBePartiallyChecked();
    });

    it("blocks 書籍／系列 until it is over", async () => {
      await renderShelf();
      expect(groupingButton("系列")).toBeEnabled();

      clickButton("多選");
      expect(groupingButton("書籍")).toBeDisabled();
      expect(groupingButton("系列")).toBeDisabled();

      fireEvent.click(doneToggle());
      expect(groupingButton("系列")).toBeEnabled();
    });

    it("is not offered among the series cards, but is inside a series", async () => {
      await renderShelf();
      expect(selectToggle()).toBeInTheDocument();

      fireEvent.click(groupingButton("系列"));
      expect(selectToggle()).not.toBeInTheDocument();

      openSeries(STARS, 2);
      expect(selectToggle()).toBeInTheDocument();
    });

    it("is not offered by a toolbar or a series header outside the shelf", () => {
      const none = () => undefined;
      render(
        <>
          <FamilyShelfToolbar
            grouping="books"
            onGroupingChange={none}
            searchTerm=""
            onSearchChange={none}
            categoryBooks={[]}
            categoryFilter=""
            onCategoryChange={none}
            viewMode="grid"
            onViewModeChange={none}
            filterMember="all"
            onMemberFilterChange={none}
            members={[]}
            userId={VIEWER_ID}
            sort="default"
            onSortChange={none}
            favoriteCount={0}
            borrowedCount={0}
            hiddenCount={0}
            hiddenRefs={new Set()}
          />
          <SeriesDetailHeader
            title={STARS}
            count={2}
            onBack={none}
            viewMode="grid"
            onViewModeChange={none}
          />
        </>,
      );

      expect(
        screen.getByRole("heading", { name: "家庭開放書櫃" }),
      ).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: "返回系列" }),
      ).toBeInTheDocument();
      expect(groupingButton("系列")).toBeEnabled();
      expect(selectToggle()).not.toBeInTheDocument();
    });
  });

  describe("hide and favorite", () => {
    it("hides the ticked books, unticks everything and stays in the mode", async () => {
      const { updateFamilyPrefs } = await renderShelf();
      selectBooks("書一", "書五");
      vi.useFakeTimers();

      chooseAction("隱藏");

      expect(shownTitles()).toEqual(["書二", "書三", "書四", "書六"]);
      expect(tickedTitles()).toEqual([]);
      expect(selectedCount()).toBe("已選 0 本");
      expect(doneToggle()).toHaveFocus();

      // One save carries them all, both owners' copies of 書五 included.
      await passPrefsDebounce();
      expect(updateFamilyPrefs).toHaveBeenCalledTimes(1);
      const [, prefs] = updateFamilyPrefs.mock.calls[0];
      expect([...prefs.hidden].sort()).toEqual([
        `${ALICE_ID}:b1`,
        `${ALICE_ID}:b5`,
        `${BOB_ID}:b5`,
      ]);
      expect(prefs.favorites).toEqual([]);
    });

    it("shows hidden books again", async () => {
      await renderShelf({ hidden: [`${ALICE_ID}:b1`, `${ALICE_ID}:b2`] });
      selectFilter("隱藏的書");
      expect(shownTitles()).toEqual(["書一", "書二"]);

      selectBooks("書一");
      chooseAction("取消隱藏");
      expect(shownTitles()).toEqual(["書二"]);

      selectFilter("其他家人的書");
      expect(shownTitles()).toContain("書一");
    });

    it("favorites the ticked books, leaving the ones that already are, and takes it back", async () => {
      const already = `${ALICE_ID}:b1`;
      const { updateFamilyPrefs } = await renderShelf({ favorites: [already] });
      const hearts = (name: string) =>
        screen.queryAllByRole("button", { name }).length;
      expect(hearts("取消最愛")).toBe(1);
      selectBooks("書一", "書三");
      vi.useFakeTimers();

      chooseAction("加入最愛");

      expect(hearts("取消最愛")).toBe(2);
      expect(tickedTitles()).toEqual([]);
      expect(doneToggle()).toHaveFocus();
      await passPrefsDebounce();
      expect(updateFamilyPrefs.mock.calls[0][1].favorites).toEqual([
        already,
        `${ALICE_ID}:b3`,
      ]);

      fireEvent.click(tickBox("書一"));
      fireEvent.click(tickBox("書三"));
      chooseAction("取消最愛");
      expect(hearts("取消最愛")).toBe(0);
    });

    it("ends the mode when hiding every volume closes the open series", async () => {
      await renderShelf();
      fireEvent.click(groupingButton("系列"));
      openSeries(STARS, 2);
      clickButton("多選");
      fireEvent.click(selectAllBox() as HTMLElement);
      expect(selectedCount()).toBe("已選 2 本");

      chooseAction("隱藏");

      expect(groupingButton("書籍")).toBeEnabled();
      expect(groupingButton("系列")).toBeEnabled();
      expect(actionBar()).not.toBeInTheDocument();
      expect(selectAllBox()).not.toBeInTheDocument();

      openSeries(MOUNTAINS, 1);
      expect(shownTitles()).toEqual(["書四"]);
      expect(selectToggle()).toBeInTheDocument();
      expect(screen.queryAllByRole("checkbox")).toEqual([]);
      expect(actionBar()).not.toBeInTheDocument();
    });

    it("acts on the search result only, and keeps the ticks outside it", async () => {
      await renderShelf();
      selectBooks("書一");
      vi.useFakeTimers();

      search("書三");
      expect(selectedCount()).toBe("已選 0 本");
      fireEvent.click(tickBox("書三"));
      chooseAction("隱藏");
      search("");

      expect(shownTitles()).toEqual(ALL_TITLES.filter((t) => t !== "書三"));
      expect(tickedTitles()).toEqual(["書一"]);
    });

    describe("the cap on hidden and favorite books together", () => {
      const HIDDEN = 2000;
      const room = (left: number) => ({
        hidden: ghostRefs(HIDDEN),
        favorites: ghostRefs(FAMILY_PREF_BATCH_TOTAL_MAX - HIDDEN - left),
      });

      it.each(["加入最愛", "隱藏"])(
        "refuses 「%s」 past it, changing nothing and keeping the ticks",
        async (action) => {
          const { updateFamilyPrefs } = await renderShelf(room(1));
          selectBooks("書一", "書二");
          vi.useFakeTimers();

          chooseAction(action);

          expectNotice(PREF_CAP_TEXT, "amber");
          expect(shownTitles()).toEqual(ALL_TITLES);
          expect(
            screen.queryByRole("button", { name: "取消最愛" }),
          ).not.toBeInTheDocument();
          expect(tickedTitles()).toEqual(["書一", "書二"]);
          await passPrefsDebounce();
          expect(updateFamilyPrefs).not.toHaveBeenCalled();
        },
      );

      it("lets an action land exactly on it", async () => {
        const { updateFamilyPrefs } = await renderShelf(room(2));
        selectBooks("書一", "書二");
        vi.useFakeTimers();

        chooseAction("加入最愛");

        expect(notice()).not.toBeInTheDocument();
        expect(tickedTitles()).toEqual([]);
        await passPrefsDebounce();
        expect(updateFamilyPrefs).toHaveBeenCalledTimes(1);
      });

      it("reads a repeated refusal out again, and clears it once an action goes through", async () => {
        await renderShelf(room(1));
        selectBooks("書一", "書二");
        chooseAction("加入最愛");
        const first = notice();
        expect(first).toBeInTheDocument();

        chooseAction("加入最愛");
        expectNotice(PREF_CAP_TEXT, "amber");
        expect(notice()).not.toBe(first);

        fireEvent.click(tickBox("書二"));
        chooseAction("加入最愛");
        expect(notice()).not.toBeInTheDocument();
      });
    });
  });

  describe("batch borrow", () => {
    it("sends the listed books in one request and reports them in green", async () => {
      const { createBatch, listBorrowRequests } = await renderShelf();
      const readsBefore = listBorrowRequests.mock.calls.length;
      selectBooks("書一", "書五", "書六");
      openBorrowWindow(2);
      const listed = within(dialog() as HTMLElement);
      expect(listed.getByText("書一")).toBeInTheDocument();
      expect(listed.getByText("書五")).toBeInTheDocument();
      expect(
        listed.getByRole("heading", { name: "不會送出（1 本）" }),
      ).toBeInTheDocument();
      expect(listed.getByText("書六")).toBeInTheDocument();
      expect(createBatch).not.toHaveBeenCalled();

      await confirmBorrow();

      expect(createBatch).toHaveBeenCalledTimes(1);
      const [familyId, items] = createBatch.mock.calls[0];
      expect(familyId).toBe(FAMILY_ID);
      const payload = (bookId: string, title: string) => ({
        bookId,
        bookTitle: title,
        bookAuthor: `${title}的作者`,
        bookCoverUrl: `https://cdn.readmoo.com/cover/${bookId}.jpg`,
        ownerId: ALICE_ID,
      });
      expect(items).toHaveLength(2);
      // 書五 goes to Alice, by the title on her own shelf.
      expect(items).toEqual(
        expect.arrayContaining([
          payload("b1", "書一"),
          payload("b5", ALICE_TITLE_OF_FIVE),
        ]),
      );
      expect(dialog()).not.toBeInTheDocument();
      expectNotice(borrowBatchSentText(2, 0), "green");
      expect(tickedTitles()).toEqual([]);
      expect(doneToggle()).toHaveFocus();
      expect(listBorrowRequests.mock.calls.length).toBe(readsBefore + 1);
    });

    it("warns when the server took only some of them", async () => {
      await renderShelf({
        createBatch: async () => batchReply(["b1"], { b2: "LENDING_DISABLED" }),
      });

      await sendTwoBooks();

      expect(dialog()).not.toBeInTheDocument();
      expectNotice(borrowBatchSentText(1, 1), "amber");
      expect(tickedTitles()).toEqual([]);
      expect(doneToggle()).toHaveFocus();
    });

    it("closes with a notice when every book turns out to be requested already", async () => {
      await renderShelf({
        createBatch: async () =>
          batchReply([], { b1: "DUPLICATE_REQUEST", b2: "DUPLICATE_REQUEST" }),
      });

      await sendTwoBooks();

      expect(dialog()).not.toBeInTheDocument();
      expectNotice(BATCH_ALL_PENDING_TEXT, "amber");
      expect(tickedTitles()).toEqual([]);
      expect(doneToggle()).toHaveFocus();
    });

    it("closes and reports without waiting for the borrow list", async () => {
      const { listBorrowRequests } = await renderShelf();
      listBorrowRequests.mockReturnValue(new Promise(() => {}));

      await sendTwoBooks();

      expect(dialog()).not.toBeInTheDocument();
      expectNotice(borrowBatchSentText(2, 0), "green");
    });

    it("keeps the window's lists when a request turns up meanwhile", async () => {
      const { listBorrowRequests } = await renderShelf();
      selectBooks("書一", "書二");
      openBorrowWindow(2);

      listBorrowRequests.mockResolvedValue([pendingRequest("b1")]);
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "refresh-probe" }));
      });

      expect(dialog()).toHaveAccessibleName("申請借閱 2 本");
      const listed = within(dialog() as HTMLElement);
      expect(listed.getByText("書一")).toBeInTheDocument();
      expect(listed.queryByText(/^不會送出/)).not.toBeInTheDocument();

      // The refresh did land: the next window is built from it.
      clickButton("取消");
      openBorrowWindow(1);
      expect(
        screen.getByRole("heading", { name: "不會送出（1 本）" }),
      ).toBeInTheDocument();
    });

    it("cancels back to 「動作」 with the ticks kept and nothing sent", async () => {
      const { createBatch } = await renderShelf();
      selectBooks("書一", "書二");
      openBorrowWindow(2);
      expect(dialog()).toHaveFocus();

      clickButton("取消");

      expect(dialog()).not.toBeInTheDocument();
      expect(actionsButton()).toHaveFocus();
      expect(tickedTitles()).toEqual(["書一", "書二"]);
      expect(createBatch).not.toHaveBeenCalled();
    });

    it.each([
      {
        name: "every book is refused",
        createBatch: async () =>
          batchReply([], { b1: "LENDING_DISABLED", b2: "LENDING_DISABLED" }),
        text: LENDING_DISABLED_TEXT,
      },
      {
        name: "the request fails",
        createBatch: () =>
          Promise.reject(new ApiError("RATE_LIMITED", "slow down")),
        text: buildBorrowFailureText("RATE_LIMITED"),
      },
    ])(
      "stays open with the error when $name, and starts clean when opened again",
      async ({ createBatch, text }) => {
        await renderShelf({ createBatch });

        await sendTwoBooks();

        expect(dialog()).toBeInTheDocument();
        expect(screen.getByRole("alert").textContent).toBe(text);
        expect(notice()).not.toBeInTheDocument();
        expect(sendButton()).toBeEnabled();
        expect(sendButton()).toHaveFocus();

        clickButton("取消");
        expect(tickedTitles()).toEqual(["書一", "書二"]);
        openBorrowWindow(2);
        expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      },
    );

    it("offers only 取消 on a server without batch borrowing, and can be tried anew", async () => {
      await renderShelf({
        createBatch: () => Promise.reject(new ApiError("NOT_FOUND", "nope")),
      });

      await sendTwoBooks();

      expect(screen.getByRole("alert").textContent).toBe(
        BORROW_BATCH_UNSUPPORTED_TEXT,
      );
      expect(sendButton()).toBeDisabled();
      expect(screen.getByRole("button", { name: "取消" })).toHaveFocus();

      clickButton("取消");
      openBorrowWindow(2);
      expect(sendButton()).toBeEnabled();
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    });

    it("holds the focus in the window, and the window open, while sending", async () => {
      let answer: (reply: BorrowBatchResult) => void = () => {};
      await renderShelf({
        createBatch: () =>
          new Promise((resolve) => {
            answer = resolve;
          }),
      });

      await sendTwoBooks();

      expect(screen.getByRole("button", { name: "送出中..." })).toBeDisabled();
      expect(dialog()).toHaveFocus();
      // jsdom moves nothing on Tab: a cancelled event is what stops a browser.
      expect(fireEvent.keyDown(dialog() as HTMLElement, { key: "Tab" })).toBe(
        false,
      );
      expect(dialog()).toHaveFocus();
      fireEvent.keyDown(dialog() as HTMLElement, { key: "Escape" });
      expect(dialog()).toBeInTheDocument();

      await act(async () => answer(batchReply(["b1", "b2"])));
      expect(dialog()).not.toBeInTheDocument();
      expect(doneToggle()).toHaveFocus();
    });
  });

  describe("the notice", () => {
    it("goes away with 完成, and 多選 starts without one", async () => {
      await renderShelf();
      await sendTwoBooks();
      expect(notice()).toBeInTheDocument();

      fireEvent.click(doneToggle());
      expect(notice()).not.toBeInTheDocument();

      clickButton("多選");
      expect(actionBar()).toBeInTheDocument();
      expect(notice()).not.toBeInTheDocument();
    });

    it("goes away when the open series it was shown in is left", async () => {
      await renderShelf();
      fireEvent.click(groupingButton("系列"));
      openSeries(STARS, 2);
      await sendTwoBooks();
      expect(notice()).toBeInTheDocument();

      clickButton("返回系列");

      expect(notice()).not.toBeInTheDocument();
      expect(actionBar()).not.toBeInTheDocument();
    });

    it("goes away when the next borrow window opens", async () => {
      await renderShelf();
      await sendTwoBooks();
      expect(notice()).toBeInTheDocument();

      fireEvent.click(tickBox("書三"));
      expect(notice()).toBeInTheDocument();
      openBorrowWindow(1);
      expect(notice()).not.toBeInTheDocument();
    });
  });
});
