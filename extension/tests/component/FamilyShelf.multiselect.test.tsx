import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React from "react";
import {
  BATCH_ALL_PENDING_TEXT,
  BATCH_SKIP_REASON_TEXT,
  BORROW_BATCH_UNSUPPORTED_TEXT,
  borrowBatchSentText,
  PREF_CAP_TEXT,
} from "moo-family-bookshelf-shared/borrow/batchMessages";
import { buildBorrowFailureText } from "moo-family-bookshelf-shared/borrow/messages";
import type {
  BorrowBatchResult,
  CreateBorrowPayload,
} from "moo-family-bookshelf-shared/borrow/types";
import { FLUSH_DEBOUNCE_MS } from "moo-family-bookshelf-shared/familyShelf/prefsSync";
import { FamilyShelf } from "@/dialog/FamilyShelf";
import { FamilyShelfToolbar } from "@/dialog/FamilyShelfToolbar";
import { FamilyDataProvider, useFamilyData } from "@/dialog/FamilyDataContext";
import {
  BoolFlag,
  BorrowStatus,
  type ApiClient,
  type BookEntry,
  type BorrowRequest,
} from "@/api/client";
import { ApiError } from "@/api/types";
import { memberFilterTrigger } from "./helpers/memberFilter";

/**
 * Multi-select on the family shelf, end to end below the ApiClient: entering the mode, ticking, the batch
 * hide / favorite actions, and a batch borrow through its confirm window, with where the keyboard focus
 * lands at each step.
 *
 * Fixture: Alice shares four books. 「甲書」 and 「乙書」 are the two volumes of one series, 「丙書」 is the
 * only volume of another, 「丁書」 belongs to none. Bob shares 「甲書」 too, so hiding it must mark two copies.
 * The viewer's own 「戊書」 shows only under 「所有人的書」.
 *
 * The borrow mock behaves like the server: a created request is in the next borrow list.
 *
 * Mock policy: only the ApiClient and `chrome.storage` are stubbed. Cases that wait out a debounce install
 * fake timers after the shelf has loaded; they never use `waitFor`. The sentences come from the shared
 * exports pinned in tests/unit/batchMessages.test.ts and borrowMessages.test.ts.
 *
 * Mirrored by pwa/tests/component/FamilyShelfPage.multiselect.test.tsx.
 */

vi.mock("@/constants", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/constants")>();
  return { ...actual, DEFAULT_API_ENDPOINT: "https://default.workers.dev" };
});

/** Longer than the 300 ms debounce in src/dialog/useSearch.ts. */
const PAST_SEARCH_DEBOUNCE_MS = 400;

const FAMILY_ID = "fam-1";
const VIEWER_ID = "user-1";
const ALICE_ID = "user-2";
const BOB_ID = "user-3";

const PAIR_SERIES = "銀河鐵道";
const SINGLE_SERIES = "深海探險";
const ID = {
  甲書: "210000000000001",
  乙書: "210000000000002",
  丙書: "210000000000003",
  丁書: "210000000000004",
  戊書: "210000000000005",
} as const;
type Title = keyof typeof ID;
const TITLES = Object.keys(ID) as Title[];
const ON_SHELF: Title[] = ["甲書", "乙書", "丙書", "丁書"];

function book(
  title: Title,
  series?: { id: string; title: string; order: number },
): BookEntry {
  return {
    bookId: ID[title],
    title,
    author: `${title}作者`,
    isbn: "",
    coverUrl: `https://cdn.readmoo.com/cover/${ID[title]}.jpg`,
    readmooUrl: `https://readmoo.com/book/${ID[title]}`,
    category: "",
    isShared: BoolFlag.TRUE,
    ...(series && {
      seriesId: series.id,
      seriesTitle: series.title,
      seriesOrder: series.order,
    }),
  };
}

const PEOPLE = [
  { userId: VIEWER_ID, displayName: "我", books: [book("戊書")] },
  {
    userId: ALICE_ID,
    displayName: "Alice",
    books: [
      book("甲書", { id: "s1", title: PAIR_SERIES, order: 1 }),
      book("乙書", { id: "s1", title: PAIR_SERIES, order: 2 }),
      book("丙書", { id: "s2", title: SINGLE_SERIES, order: 1 }),
      book("丁書"),
    ],
  },
  { userId: BOB_ID, displayName: "Bob", books: [book("甲書")] },
];

const ref = (ownerId: string, title: Title) => `${ownerId}:${ID[title]}`;

function requestFor(bookId: string, ownerId: string = ALICE_ID): BorrowRequest {
  return {
    requestId: `req-${bookId}`,
    familyId: FAMILY_ID,
    borrowerId: VIEWER_ID,
    borrowerName: "我",
    ownerId,
    bookId,
    bookTitle: "",
    bookAuthor: "",
    bookCoverUrl: "",
    status: BorrowStatus.PENDING,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

type CreateBatch = (
  familyId: string,
  items: CreateBorrowPayload[],
) => Promise<BorrowBatchResult>;

interface MockOpts {
  /** Books the viewer already has a request waiting for. */
  pending?: Title[];
  hidden?: string[];
  favorites?: string[];
  createBatch?: CreateBatch;
}

function createMockApiClient({
  pending = [],
  hidden = [],
  favorites = [],
  createBatch,
}: MockOpts) {
  const requests = pending.map((title) => requestFor(ID[title]));
  const acceptAll: CreateBatch = async (_familyId, items) => {
    const created = items.map((i) => requestFor(i.bookId, i.ownerId));
    requests.push(...created);
    return { created, rejected: [] };
  };
  const mocks = {
    createBatch: vi.fn<CreateBatch>(createBatch ?? acceptAll),
    listBorrowRequests: vi.fn(async () => [...requests]),
    updateFamilyPrefs: vi.fn().mockResolvedValue({ data: { ok: true } }),
  };
  const apiClient = {
    getPersonalBooks: vi
      .fn()
      .mockResolvedValue({ data: { familyShelfPrefs: { hidden, favorites } } }),
    updateFamilyPrefs: mocks.updateFamilyPrefs,
    getFamilyMembers: vi.fn().mockResolvedValue({
      data: {
        familyId: FAMILY_ID,
        ownerId: VIEWER_ID,
        members: PEOPLE.map(({ userId, displayName }) => ({
          userId,
          displayName,
        })),
      },
    }),
    getFamilyBookshelf: vi.fn().mockResolvedValue({
      data: {
        familyId: FAMILY_ID,
        members: PEOPLE.map((m) => ({ ...m, lastUpdated: "2026-01-01" })),
      },
    }),
    listBorrowRequests: mocks.listBorrowRequests,
    borrowedBooks: { get: vi.fn().mockResolvedValue({ data: [] }) },
    accountSettings: {
      get: vi.fn().mockResolvedValue({ data: {} }),
      patch: vi.fn().mockResolvedValue({ data: {} }),
    },
    createBorrowRequest: vi.fn().mockResolvedValue(undefined),
    borrow: { createBatch: mocks.createBatch },
    getEndpoint: vi.fn().mockReturnValue("https://test.workers.dev"),
    setEndpoint: vi.fn(),
    setAuthToken: vi.fn(),
  } as unknown as ApiClient;
  return { apiClient, requests, ...mocks };
}

/** Re-reads the borrow list the way another tab of the Dialog does, through the provider. */
function RefreshProbe() {
  const { refreshBorrowRequests } = useFamilyData();
  return (
    <button onClick={() => void refreshBorrowRequests()}>refresh-probe</button>
  );
}

/** Renders inside `act` so the provider's whole initial load has committed before any assertion. */
async function renderShelf(opts: MockOpts = {}) {
  const mock = createMockApiClient(opts);
  await act(async () => {
    render(
      <FamilyDataProvider
        familyId={FAMILY_ID}
        userId={VIEWER_ID}
        apiClient={mock.apiClient}
      >
        <FamilyShelf userId={VIEWER_ID} />
        <RefreshProbe />
      </FamilyDataProvider>,
    );
  });
  await waitFor(() => {
    expect(groupingButton("書籍")).toBeInTheDocument();
  });
  return mock;
}

const button = (name: string) => screen.getByRole("button", { name });
const queryButton = (name: string) => screen.queryByRole("button", { name });
const click = (name: string) => fireEvent.click(button(name));
/** Presses and lets every promise the press started settle. */
const clickAndSettle = (name: string) =>
  act(async () => {
    click(name);
  });

const groupingButton = (name: "書籍" | "系列") =>
  within(screen.getByRole("group", { name: "家庭書櫃分組方式" })).getByRole(
    "button",
    { name },
  );
const shownTitles = () =>
  TITLES.filter((title) => screen.queryByText(title) !== null);
const checkbox = (title: Title) =>
  screen.getByRole<HTMLInputElement>("checkbox", { name: `選取 ${title}` });
const selectAll = () =>
  screen.getByRole<HTMLInputElement>("checkbox", { name: "全選" });
const tickedTitles = () =>
  TITLES.filter(
    (title) =>
      screen.queryByRole<HTMLInputElement>("checkbox", {
        name: `選取 ${title}`,
      })?.checked === true,
  );

function tick(...titles: Title[]) {
  for (const title of titles) fireEvent.click(checkbox(title));
}

/** Enter the mode and tick. */
function selectBooks(...titles: Title[]) {
  click("多選");
  tick(...titles);
}

const actionBar = () =>
  screen.queryByRole("toolbar", { name: "批次操作工具列" });
const countText = () => within(actionBar()!).getByText(/^已選/).textContent;

function chooseAction(name: string) {
  click("動作");
  fireEvent.click(screen.getByRole("menuitem", { name }));
}

const dialog = () => screen.queryByRole("dialog");

/** Tick and open the confirm window. */
function openBorrowDialog(...titles: Title[]) {
  selectBooks(...titles);
  chooseAction(`申請借閱 ${titles.length} 本`);
}

const dialogTitles = () =>
  TITLES.filter((title) => within(dialog()!).queryByText(title) !== null);

const notice = () => screen.queryByRole("status");

/** Still selecting, nothing ticked, the focus on 「完成」: how every finished action leaves the shelf. */
function expectReadyForMore() {
  expect(button("完成")).toHaveFocus();
  expect(tickedTitles()).toEqual([]);
  expect(countText()).toBe("已選 0 本");
  expect(button("動作")).toBeDisabled();
}

function selectFilter(label: string) {
  fireEvent.click(memberFilterTrigger());
  const option = screen
    .getAllByRole("option")
    .find((el) => el.textContent?.startsWith(label));
  if (!option) throw new Error(`member option not found: ${label}`);
  fireEvent.click(option);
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

function openSeries(title: string, count: number) {
  const card = screen
    .getAllByRole("button")
    .find((el) => el.textContent === `${title}${count} 本`);
  if (!card) throw new Error(`series card not found: ${title} ${count} 本`);
  fireEvent.click(card);
}

const LAYOUTS = [
  { layout: "grid", toggle: "切換為網格檢視" },
  { layout: "list", toggle: "切換為列表檢視" },
];

const rejectWith =
  (code: string): CreateBatch =>
  () =>
    Promise.reject(new ApiError(code, "server text"));

const refuseAllWith =
  (code: string): CreateBatch =>
  async (_familyId, items) => ({
    created: [],
    rejected: items.map(({ bookId, ownerId }) => ({ bookId, ownerId, code })),
  });

describe("FamilyShelf — multi-select", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(chrome.storage.local.get).mockResolvedValue({} as never);
  });

  afterEach(async () => {
    vi.useRealTimers();
    await act(async () => {});
    await chrome.storage.local.clear();
  });

  describe("the mode", () => {
    it.each(LAYOUTS)(
      "turns the $layout into tickable books, and 「完成」 turns it back and forgets the ticks",
      async ({ toggle }) => {
        await renderShelf();
        click(toggle);
        expect(actionBar()).toBeNull();
        expect(screen.queryAllByRole("checkbox")).toEqual([]);
        expect(
          screen.getAllByRole("button", { name: "更多選項" }),
        ).toHaveLength(ON_SHELF.length);

        click("多選");

        expect(queryButton("多選")).toBeNull();
        expect(button("完成")).toHaveAttribute("aria-pressed", "true");
        // One per book, and 「全選」.
        expect(screen.getAllByRole("checkbox")).toHaveLength(5);
        expect(queryButton("更多選項")).toBeNull();
        expect(groupingButton("書籍")).toBeDisabled();
        expect(groupingButton("系列")).toBeDisabled();
        expect(countText()).toBe("已選 0 本");
        expect(button("動作")).toBeDisabled();

        tick("甲書");
        expect(countText()).toBe("已選 1 本");
        expect(button("動作")).toBeEnabled();

        click("完成");
        expect(actionBar()).toBeNull();
        expect(screen.queryAllByRole("checkbox")).toEqual([]);
        expect(groupingButton("系列")).toBeEnabled();

        click("多選");
        expect(tickedTitles()).toEqual([]);
      },
    );

    it("ticks and unticks everything on screen with 「全選」, half-ticked in between", async () => {
      await renderShelf();
      click("多選");
      expect([selectAll().checked, selectAll().indeterminate]).toEqual([
        false,
        false,
      ]);

      tick("乙書");
      expect(selectAll().indeterminate).toBe(true);

      fireEvent.click(selectAll());
      expect(tickedTitles()).toEqual(ON_SHELF);
      expect(countText()).toBe("已選 4 本");
      expect([selectAll().checked, selectAll().indeterminate]).toEqual([
        true,
        false,
      ]);

      fireEvent.click(selectAll());
      expect(tickedTitles()).toEqual([]);
    });

    it("is offered on the books and in an open series, not among the series cards", async () => {
      await renderShelf();
      expect(button("多選")).toBeInTheDocument();

      fireEvent.click(groupingButton("系列"));
      expect(queryButton("多選")).toBeNull();

      openSeries(PAIR_SERIES, 2);
      expect(button("多選")).toBeInTheDocument();
    });

    it("is not offered by a toolbar outside the family shelf page", () => {
      render(
        <FamilyShelfToolbar
          grouping="books"
          onGroupingChange={vi.fn()}
          members={[]}
          userId={VIEWER_ID}
          filterMember="all"
          onMemberFilterChange={vi.fn()}
          favoriteCount={0}
          borrowedCount={0}
          hiddenCount={0}
          hiddenRefs={new Set()}
          sort="default"
          onSortChange={vi.fn()}
          searchTerm=""
          onSearchChange={vi.fn()}
          searchTotalCount={0}
          searchFilteredCount={0}
          isFiltering={false}
          categoryBooks={[]}
          categoryFilter=""
          onCategoryChange={vi.fn()}
          categoryOpen={false}
          onCategoryToggle={vi.fn()}
          viewMode="grid"
          onViewModeChange={vi.fn()}
        />,
      );

      expect(groupingButton("書籍")).toBeEnabled();
      expect(groupingButton("系列")).toBeEnabled();
      expect(queryButton("多選")).toBeNull();
    });
  });

  describe("hiding and favoriting", () => {
    it.each(LAYOUTS)(
      "hides the ticked books of the $layout, every copy of them, in one save",
      async ({ toggle }) => {
        const { updateFamilyPrefs } = await renderShelf();
        click(toggle);
        vi.useFakeTimers();
        selectBooks("甲書", "丙書");

        chooseAction("隱藏");

        expect(shownTitles()).toEqual(["乙書", "丁書"]);
        expectReadyForMore();
        expect(notice()).toBeNull();

        await act(async () => {
          vi.advanceTimersByTime(FLUSH_DEBOUNCE_MS);
        });
        expect(updateFamilyPrefs).toHaveBeenCalledTimes(1);
        const [, prefs] = updateFamilyPrefs.mock.calls[0] as [
          string,
          { hidden: string[]; favorites: string[] },
        ];
        expect([...prefs.hidden].sort()).toEqual(
          [
            ref(ALICE_ID, "甲書"),
            ref(BOB_ID, "甲書"),
            ref(ALICE_ID, "丙書"),
          ].sort(),
        );
        expect(prefs.favorites).toEqual([]);
      },
    );

    it("favorites the ticked books, then offers only the opposite for them", async () => {
      await renderShelf();
      selectBooks("甲書", "丁書");

      chooseAction("加入最愛");

      expect(shownTitles()).toEqual(ON_SHELF);
      expect(screen.getAllByRole("button", { name: "取消最愛" })).toHaveLength(
        2,
      );
      expectReadyForMore();

      tick("甲書", "丁書");
      click("動作");
      expect(screen.getByRole("menuitem", { name: "加入最愛" })).toBeDisabled();
      expect(screen.getByRole("menuitem", { name: "取消最愛" })).toBeEnabled();
    });

    it.each([
      {
        view: "隱藏的書",
        action: "取消隱藏",
        prefs: { hidden: [ref(ALICE_ID, "乙書"), ref(ALICE_ID, "丙書")] },
      },
      {
        view: "我的最愛",
        action: "取消最愛",
        prefs: { favorites: [ref(ALICE_ID, "乙書"), ref(ALICE_ID, "丙書")] },
      },
    ])(
      "takes a ticked book out of 「$view」 with 「$action」",
      async ({ view, action, prefs }) => {
        await renderShelf(prefs);
        selectFilter(view);
        expect(shownTitles()).toEqual(["乙書", "丙書"]);

        selectBooks("乙書");
        chooseAction(action);

        expect(shownTitles()).toEqual(["丙書"]);
        expectReadyForMore();
      },
    );

    it("acts only on the books a search leaves, and keeps the other ticks", async () => {
      await renderShelf();
      vi.useFakeTimers();
      selectBooks("甲書", "丁書");

      search("乙書");
      expect(countText()).toBe("已選 0 本");
      tick("乙書");
      expect(countText()).toBe("已選 1 本");
      chooseAction("隱藏");
      search("");

      expect(shownTitles()).toEqual(["甲書", "丙書", "丁書"]);
      expect(tickedTitles()).toEqual(["甲書", "丁書"]);
    });

    it("refuses to go past 2500 hidden and favorite books, changing nothing, and still takes the last one", async () => {
      const filler = (count: number, owner: string) =>
        Array.from({ length: count }, (_, i) => `${owner}:${i}`);
      const { updateFamilyPrefs } = await renderShelf({
        hidden: filler(1500, "gone-1"),
        favorites: filler(999, "gone-2"),
      });
      vi.useFakeTimers();
      selectBooks("乙書", "丙書");

      chooseAction("隱藏");

      expect(notice()?.textContent).toBe(PREF_CAP_TEXT);
      expect(notice()).toHaveClass("moo-batch-notice--warning");
      expect(shownTitles()).toEqual(ON_SHELF);
      expect(tickedTitles()).toEqual(["乙書", "丙書"]);
      await act(async () => {
        vi.advanceTimersByTime(FLUSH_DEBOUNCE_MS * 2);
      });
      expect(updateFamilyPrefs).not.toHaveBeenCalled();

      // The same refusal again is a new node, or a screen reader would stay silent.
      const first = notice();
      chooseAction("加入最愛");
      expect(notice()?.textContent).toBe(PREF_CAP_TEXT);
      expect(notice()).not.toBe(first);

      // One book is exactly the 2500th; acting also takes the old notice away.
      tick("丙書");
      chooseAction("隱藏");
      expect(shownTitles()).toEqual(["甲書", "丙書", "丁書"]);
      expect(notice()).toBeNull();
    });
  });

  describe("in an open series", () => {
    it("ends the mode when hiding every volume closes the series", async () => {
      await renderShelf();
      fireEvent.click(groupingButton("系列"));
      openSeries(PAIR_SERIES, 2);
      click("多選");
      fireEvent.click(selectAll());
      expect(tickedTitles()).toEqual(["甲書", "乙書"]);

      chooseAction("隱藏");

      expect(queryButton("返回系列")).toBeNull();
      expect(groupingButton("書籍")).toBeEnabled();
      expect(groupingButton("系列")).toBeEnabled();
      expect(actionBar()).toBeNull();
      expect(screen.queryByText("全選")).not.toBeInTheDocument();

      openSeries(SINGLE_SERIES, 1);
      expect(button("多選")).toBeInTheDocument();
      expect(screen.queryAllByRole("checkbox")).toEqual([]);
    });

    it("drops the mode and its notice on the way back to the series", async () => {
      await renderShelf();
      fireEvent.click(groupingButton("系列"));
      openSeries(PAIR_SERIES, 2);
      openBorrowDialog("乙書");
      await clickAndSettle("送出申請");
      expect(notice()?.textContent).toBe(borrowBatchSentText(1, 0));

      click("返回系列");

      expect(notice()).toBeNull();
      expect(actionBar()).toBeNull();
      openSeries(PAIR_SERIES, 2);
      expect(button("多選")).toBeInTheDocument();
      expect(notice()).toBeNull();
    });
  });

  describe("borrowing", () => {
    it.each(LAYOUTS)(
      "sends the ticked books of the $layout after a confirmation and says so",
      async ({ toggle }) => {
        const { createBatch } = await renderShelf({ pending: ["丁書"] });
        click(toggle);
        selectBooks("乙書", "丙書", "丁書");

        chooseAction("申請借閱 2 本");
        expect(dialog()).toHaveAccessibleName("申請借閱 2 本");
        expect(dialog()).toHaveFocus();
        expect(dialogTitles()).toEqual(["乙書", "丙書", "丁書"]);
        expect(
          within(dialog()!).getByText(
            BATCH_SKIP_REASON_TEXT.get("pending") as string,
          ),
        ).toBeInTheDocument();
        expect(createBatch).not.toHaveBeenCalled();

        await clickAndSettle("送出申請");

        expect(createBatch).toHaveBeenCalledTimes(1);
        const payload = (title: Title) => ({
          bookId: ID[title],
          bookTitle: title,
          bookAuthor: `${title}作者`,
          bookCoverUrl: `https://cdn.readmoo.com/cover/${ID[title]}.jpg`,
          ownerId: ALICE_ID,
        });
        expect(createBatch).toHaveBeenCalledWith(FAMILY_ID, [
          payload("乙書"),
          payload("丙書"),
        ]);
        expect(dialog()).toBeNull();
        expect(notice()?.textContent).toBe(borrowBatchSentText(2, 0));
        expect(notice()).toHaveClass("moo-batch-notice--success");
        expectReadyForMore();
        expect(screen.getAllByRole("button", { name: "申請中" })).toHaveLength(
          3,
        );
      },
    );

    it("takes the notice away on 「完成」, and starts the next round without one", async () => {
      await renderShelf();
      openBorrowDialog("乙書");
      await clickAndSettle("送出申請");
      expect(notice()).not.toBeNull();

      click("完成");
      expect(notice()).toBeNull();

      click("多選");
      expect(notice()).toBeNull();
    });

    it("takes the last notice away when the next confirm window opens", async () => {
      await renderShelf();
      openBorrowDialog("乙書");
      await clickAndSettle("送出申請");
      expect(notice()).not.toBeNull();

      tick("丙書");
      chooseAction("申請借閱 1 本");

      expect(dialog()).not.toBeNull();
      expect(notice()).toBeNull();
    });

    it("skips the viewer's own book", async () => {
      await renderShelf();
      selectFilter("所有人的書");
      selectBooks("戊書", "丁書");

      chooseAction("申請借閱 1 本");

      expect(
        within(dialog()!).getByText(
          BATCH_SKIP_REASON_TEXT.get("own") as string,
        ),
      ).toBeInTheDocument();
      expect(dialogTitles()).toEqual(["丁書", "戊書"]);
    });

    it("warns when the server took only some of the books", async () => {
      await renderShelf({
        createBatch: async (_familyId, [first, second]) => ({
          created: [requestFor(first.bookId)],
          rejected: [{ ...second, code: "LENDING_DISABLED" }],
        }),
      });
      openBorrowDialog("乙書", "丙書");

      await clickAndSettle("送出申請");

      expect(dialog()).toBeNull();
      expect(notice()?.textContent).toBe(borrowBatchSentText(1, 1));
      expect(notice()).toHaveClass("moo-batch-notice--warning");
      expectReadyForMore();
    });

    it("keeps the window's lists as they were when it opened", async () => {
      const { requests, createBatch } = await renderShelf();
      openBorrowDialog("乙書", "丙書");

      requests.push(requestFor(ID.乙書));
      await clickAndSettle("refresh-probe");

      // Positive companion: the shelf behind it did take the new list.
      expect(screen.getAllByRole("button", { name: "申請中" })).toHaveLength(1);
      expect(dialog()).toHaveAccessibleName("申請借閱 2 本");
      expect(dialogTitles()).toEqual(["乙書", "丙書"]);
      expect(within(dialog()!).queryByText(/^不會送出/)).toBeNull();

      await clickAndSettle("送出申請");
      expect(createBatch.mock.calls[0][1].map((i) => i.bookId)).toEqual([
        ID.乙書,
        ID.丙書,
      ]);
    });

    it("closes and reports even while the borrow list is still being re-read", async () => {
      const { listBorrowRequests } = await renderShelf();
      openBorrowDialog("乙書");
      const before = listBorrowRequests.mock.calls.length;
      const refresh = deferred<BorrowRequest[]>();
      listBorrowRequests.mockReturnValueOnce(refresh.promise);

      await clickAndSettle("送出申請");

      expect(listBorrowRequests).toHaveBeenCalledTimes(before + 1);
      expect(dialog()).toBeNull();
      expect(notice()?.textContent).toBe(borrowBatchSentText(1, 0));
      await act(async () => refresh.resolve([]));
    });

    it("closes with its own notice when every book already has a request", async () => {
      await renderShelf({ createBatch: refuseAllWith("DUPLICATE_REQUEST") });
      openBorrowDialog("乙書", "丙書");

      await clickAndSettle("送出申請");

      expect(dialog()).toBeNull();
      expect(notice()?.textContent).toBe(BATCH_ALL_PENDING_TEXT);
      expect(notice()).toHaveClass("moo-batch-notice--warning");
      expectReadyForMore();
    });

    it.each([
      {
        name: "every book is refused for another reason",
        createBatch: refuseAllWith("LENDING_DISABLED"),
        text: buildBorrowFailureText("LENDING_DISABLED"),
        focus: "送出申請",
        canRetry: true,
      },
      {
        name: "the connection is lost",
        createBatch: rejectWith("NETWORK_ERROR"),
        text: buildBorrowFailureText("NETWORK_ERROR"),
        focus: "送出申請",
        canRetry: true,
      },
      {
        name: "the server has no batch route",
        createBatch: rejectWith("NOT_FOUND"),
        text: BORROW_BATCH_UNSUPPORTED_TEXT,
        focus: "取消",
        canRetry: false,
      },
    ])(
      "stays open with the error when $name, and is clean when opened again",
      async ({ createBatch, text, focus, canRetry }) => {
        await renderShelf({ createBatch });
        openBorrowDialog("乙書", "丙書");

        await clickAndSettle("送出申請");

        expect(dialog()).not.toBeNull();
        expect(within(dialog()!).getByRole("alert").textContent).toBe(text);
        expect(button("送出申請").matches(":enabled")).toBe(canRetry);
        expect(button(focus)).toHaveFocus();
        expect(notice()).toBeNull();

        click("取消");
        expect(dialog()).toBeNull();
        expect(tickedTitles()).toEqual(["乙書", "丙書"]);

        chooseAction("申請借閱 2 本");
        expect(within(dialog()!).queryByRole("alert")).toBeNull();
        expect(button("送出申請")).toBeEnabled();
      },
    );

    it.each([
      { name: "取消", close: () => click("取消") },
      {
        name: "Escape",
        close: () => fireEvent.keyDown(dialog()!, { key: "Escape" }),
      },
    ])(
      "gives the focus back to 「動作」 on $name and keeps the ticks",
      async ({ close }) => {
        const { createBatch } = await renderShelf();
        openBorrowDialog("乙書", "丙書");

        close();

        expect(dialog()).toBeNull();
        expect(button("動作")).toHaveFocus();
        expect(tickedTitles()).toEqual(["乙書", "丙書"]);
        expect(createBatch).not.toHaveBeenCalled();
      },
    );

    it("holds the focus on the window while sending, and cannot be left or sent twice", async () => {
      const request = deferred<BorrowBatchResult>();
      const { createBatch } = await renderShelf({
        createBatch: () => request.promise,
      });
      openBorrowDialog("乙書");

      act(() => button("送出申請").focus());
      await clickAndSettle("送出申請");

      expect(dialog()).toHaveFocus();
      // `false` = default prevented, so the browser would not move the focus.
      expect(fireEvent.keyDown(dialog()!, { key: "Tab" })).toBe(false);
      expect(dialog()).toHaveFocus();
      fireEvent.keyDown(dialog()!, { key: "Escape" });
      fireEvent.click(button("送出中..."));
      expect(dialog()).not.toBeNull();
      expect(createBatch).toHaveBeenCalledTimes(1);

      await act(async () => {
        request.resolve({ created: [requestFor(ID.乙書)], rejected: [] });
      });
      expect(dialog()).toBeNull();
      expectReadyForMore();
    });
  });
});
