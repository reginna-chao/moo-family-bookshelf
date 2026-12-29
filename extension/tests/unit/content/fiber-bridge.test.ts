import { describe, it, expect, beforeAll, beforeEach, afterEach } from "vitest";
import { ATTR_LIBRARY_IDS, ATTR_LIST_TOTAL } from "@/content/fiber-data";
import { ATTR_BOOK_SERIES, readBookSeries } from "@/content/fiber-series";

/**
 * Main-world fiber bridge (`src/content/fiber-bridge.ts`), list-total half
 * (#236 F1). On `moo-request-fiber-data` it publishes Readmoo's
 * `filteredItemList.length` — found by walking `fiber.return` from the first
 * `.library-item` (else from `.books .row`) — as `data-moo-list-total` on
 * `<html>`, removes the attribute whenever that cannot be read, and always
 * answers with `moo-fiber-data`.
 *
 * Library-ids half (#241): from the SAME host lookup it publishes the deduped
 * `book.id`s of `itemList`, `archivedLibraryItems` and `loanedLibraryItems`
 * as `data-moo-library-ids` (comma-joined; `""` = three empty lists). The
 * attribute is removed when there is no host, when any of the three is not an
 * array, or when reading them throws — a partial union would let the pruning
 * drop a book Readmoo still holds. The attribute names are imported from
 * `fiber-data.ts`, whose own test pins the literals the bridge writes.
 *
 * Series half: from the same host and the same ids it answers a request marked
 * with `data-moo-book-series` (`fiber-series.ts`, whose own test covers the
 * value format). Here: that a failing series read never costs the total, the ids
 * or the answering event.
 *
 * The module registers its listener at import time and exposes no teardown, so
 * it is imported ONCE for this file (Vitest isolates each test file's
 * environment); every case resets the DOM and the attribute.
 */

interface FakeFiber {
  memoizedProps?: Record<string, unknown>;
  return: FakeFiber | null;
}

const root = document.documentElement;
let fiberDataEvents = 0;
const countFiberData = () => {
  fiberDataEvents++;
};

/** Attach `fiber` to `el` the way React does (an own `__reactFiber$…` key). */
function attachFiber(el: Element, fiber: unknown): void {
  Object.defineProperty(el, "__reactFiber$test", {
    value: fiber,
    enumerable: true,
    configurable: true,
  });
}

/** `depth` prop-less fibers, then `top` (or the end of the chain). */
function chain(depth: number, top: FakeFiber | null): FakeFiber | null {
  let fiber = top;
  for (let i = 0; i < depth; i++) fiber = { memoizedProps: {}, return: fiber };
  return fiber;
}

function host(list: unknown): FakeFiber {
  return { memoizedProps: { filteredItemList: list }, return: null };
}

/** A library item as Readmoo's host lists hold it. */
function item(id: unknown): { book: { id: unknown } } {
  return { book: { id } };
}

/** A host carrying the three library lists (each an empty array unless overridden). */
function libraryHost(
  lists: Record<string, unknown> = {},
  filteredItemList: unknown[] = [],
): FakeFiber {
  return {
    memoizedProps: {
      filteredItemList,
      itemList: [],
      archivedLibraryItems: [],
      loanedLibraryItems: [],
      ...lists,
    },
    return: null,
  };
}

function mountCard(childFiber: unknown): HTMLElement {
  const card = document.createElement("div");
  card.className = "library-item";
  card.innerHTML = `<div class="info"><span class="title" title="書">書</span></div>`;
  document.body.appendChild(card);
  const span = card.querySelector(".title");
  if (!span) throw new Error("fixture missing .title");
  attachFiber(span, childFiber);
  return card;
}

function request(): void {
  document.dispatchEvent(new CustomEvent("moo-request-fiber-data"));
}

beforeAll(async () => {
  await import("@/content/fiber-bridge");
});

beforeEach(() => {
  document.body.innerHTML = "";
  root.removeAttribute(ATTR_LIST_TOTAL);
  root.removeAttribute(ATTR_LIBRARY_IDS);
  fiberDataEvents = 0;
  document.addEventListener("moo-fiber-data", countFiberData);
});

afterEach(() => {
  document.removeEventListener("moo-fiber-data", countFiberData);
  document.body.innerHTML = "";
  root.removeAttribute(ATTR_LIST_TOTAL);
  root.removeAttribute(ATTR_LIBRARY_IDS);
});

describe("fiber-bridge list total", () => {
  it("publishes filteredItemList.length of the host above the first card, and stamps the card", () => {
    const bookFiber: FakeFiber = {
      memoizedProps: { libraryItem: { book: { id: "210439468000301" } } },
      return: chain(6, host([1, 2, 3])),
    };
    const card = mountCard({ memoizedProps: {}, return: bookFiber });

    request();

    expect(root.getAttribute(ATTR_LIST_TOTAL)).toBe("3");
    expect(card.getAttribute("data-moo-book-id")).toBe("210439468000301");
    expect(fiberDataEvents).toBe(1);
  });

  it("uses the FIRST card's host when several cards exist", () => {
    mountCard(chain(2, host(new Array(7).fill(0))));
    mountCard(chain(2, host([1])));

    request();

    expect(root.getAttribute(ATTR_LIST_TOTAL)).toBe("7");
  });

  it("starts from `.books .row` when no card is rendered (an empty filter)", () => {
    document.body.innerHTML = `<div class="books"><div class="row"></div></div>`;
    const row = document.querySelector(".books .row");
    if (!row) throw new Error("fixture missing .books .row");
    attachFiber(row, chain(3, host([])));

    request();

    expect(root.getAttribute(ATTR_LIST_TOTAL)).toBe("0");
    expect(fiberDataEvents).toBe(1);
  });

  it.each([
    { name: "39 hops (inside the bound)", depth: 39, expected: "2" },
    { name: "40 hops (past the bound)", depth: 40, expected: null },
  ])("finds the host at $name → $expected", ({ depth, expected }) => {
    mountCard(chain(depth, host([1, 2])));

    request();

    expect(root.getAttribute(ATTR_LIST_TOTAL)).toBe(expected);
  });

  describe("removes the attribute (a stale value never survives)", () => {
    beforeEach(() => {
      root.setAttribute(ATTR_LIST_TOTAL, "9");
    });

    it("when nothing to start from is on the page", () => {
      request();

      expect(root.hasAttribute(ATTR_LIST_TOTAL)).toBe(false);
      expect(fiberDataEvents).toBe(1);
    });

    it("when the card carries no React fiber at all", () => {
      document.body.innerHTML = `<div class="library-item"><span>書</span></div>`;

      request();

      expect(root.hasAttribute(ATTR_LIST_TOTAL)).toBe(false);
    });

    it("when no ancestor holds filteredItemList", () => {
      mountCard(chain(5, null));

      request();

      expect(root.hasAttribute(ATTR_LIST_TOTAL)).toBe(false);
    });

    it.each([
      { name: "an array-like object", list: { length: 5 } },
      { name: "a number", list: 5 },
      { name: "null", list: null },
    ])("when filteredItemList is $name, not an array", ({ list }) => {
      mountCard(chain(2, host(list)));

      request();

      expect(root.hasAttribute(ATTR_LIST_TOTAL)).toBe(false);
    });

    it("when walking the fibers throws, and still answers moo-fiber-data", () => {
      const throwing = {
        get memoizedProps(): never {
          throw new Error("hostile fiber");
        },
        return: null,
      };
      mountCard(throwing);

      expect(() => request()).not.toThrow();
      expect(root.hasAttribute(ATTR_LIST_TOTAL)).toBe(false);
      expect(fiberDataEvents).toBe(1);
    });
  });

  it("still publishes the total and answers when stamping a card throws", () => {
    // The card's OWN fiber leads to the host (the total path); its child's
    // fiber throws (the stamping path walks descendants only).
    const card = mountCard({
      get memoizedProps(): never {
        throw new Error("hostile fiber");
      },
      return: null,
    });
    attachFiber(card, chain(1, host([1, 2])));

    expect(() => request()).not.toThrow();
    expect(root.getAttribute(ATTR_LIST_TOTAL)).toBe("2");
    expect(card.hasAttribute("data-moo-book-id")).toBe(false);
    expect(fiberDataEvents).toBe(1);
  });
});

describe("fiber-bridge library ids", () => {
  const OWNED = "210439468000401";
  const ARCHIVED = "210439468000402";
  const LOANED = "210439468000403";

  it("publishes the deduped union of the three lists with the list total, from one request", () => {
    mountCard(
      chain(
        3,
        libraryHost(
          {
            itemList: [item(OWNED), item(Number(ARCHIVED))],
            archivedLibraryItems: [item(ARCHIVED)],
            loanedLibraryItems: [item(LOANED), item(OWNED)],
          },
          [1, 2],
        ),
      ),
    );

    request();

    expect(root.getAttribute(ATTR_LIBRARY_IDS)).toBe(
      `${OWNED},${ARCHIVED},${LOANED}`,
    );
    expect(root.getAttribute(ATTR_LIST_TOTAL)).toBe("2");
    expect(fiberDataEvents).toBe(1);
  });

  it("skips items without a string or number book.id", () => {
    mountCard(
      chain(
        1,
        libraryHost({
          itemList: [
            null,
            {},
            { book: null },
            item(undefined),
            item({ id: OWNED }),
            item(true),
            item(OWNED),
          ],
        }),
      ),
    );

    request();

    expect(root.getAttribute(ATTR_LIBRARY_IDS)).toBe(OWNED);
  });

  it("publishes an empty value when all three lists are empty arrays", () => {
    root.setAttribute(ATTR_LIBRARY_IDS, OWNED);
    mountCard(chain(1, libraryHost()));

    request();

    // Present but empty: a known-empty library, not an unreadable one.
    expect(root.getAttribute(ATTR_LIBRARY_IDS)).toBe("");
    expect(root.getAttribute(ATTR_LIST_TOTAL)).toBe("0");
  });

  it("reads the lists from the `.books .row` host when no card is rendered", () => {
    document.body.innerHTML = `<div class="books"><div class="row"></div></div>`;
    const row = document.querySelector(".books .row");
    if (!row) throw new Error("fixture missing .books .row");
    attachFiber(
      row,
      chain(2, libraryHost({ archivedLibraryItems: [item(ARCHIVED)] })),
    );

    request();

    expect(root.getAttribute(ATTR_LIBRARY_IDS)).toBe(ARCHIVED);
  });

  describe("removes the attribute (a partial or stale list never survives)", () => {
    beforeEach(() => {
      root.setAttribute(ATTR_LIBRARY_IDS, OWNED);
    });

    it.each([
      { list: "itemList", value: undefined },
      { list: "archivedLibraryItems", value: undefined },
      { list: "loanedLibraryItems", value: undefined },
      { list: "loanedLibraryItems", value: { length: 0 } },
      { list: "archivedLibraryItems", value: null },
    ])(
      "when $list is $value, while the list total is still published",
      ({ list, value }) => {
        mountCard(
          chain(
            1,
            libraryHost({ itemList: [item(OWNED)], [list]: value }, [1]),
          ),
        );

        request();

        expect(root.hasAttribute(ATTR_LIBRARY_IDS)).toBe(false);
        expect(root.getAttribute(ATTR_LIST_TOTAL)).toBe("1");
      },
    );

    it("when no host is found", () => {
      mountCard(chain(5, null));

      request();

      expect(root.hasAttribute(ATTR_LIBRARY_IDS)).toBe(false);
      expect(fiberDataEvents).toBe(1);
    });

    it("when nothing to start from is on the page", () => {
      request();

      expect(root.hasAttribute(ATTR_LIBRARY_IDS)).toBe(false);
    });

    it("when reading a list throws, and still publishes the total and answers", () => {
      const hostile = libraryHost({}, [1, 2, 3]);
      if (!hostile.memoizedProps) throw new Error("fixture missing props");
      Object.defineProperty(hostile.memoizedProps, "loanedLibraryItems", {
        get(): never {
          throw new Error("hostile list");
        },
        enumerable: true,
      });
      mountCard(chain(1, hostile));

      expect(() => request()).not.toThrow();
      expect(root.hasAttribute(ATTR_LIBRARY_IDS)).toBe(false);
      expect(root.getAttribute(ATTR_LIST_TOTAL)).toBe("3");
      expect(fiberDataEvents).toBe(1);
    });

    it("when an item's book throws on read", () => {
      const hostileItem = {
        get book(): never {
          throw new Error("hostile item");
        },
      };
      mountCard(
        chain(1, libraryHost({ itemList: [item(OWNED), hostileItem] })),
      );

      expect(() => request()).not.toThrow();
      expect(root.hasAttribute(ATTR_LIBRARY_IDS)).toBe(false);
    });
  });
});

describe("fiber-bridge book series", () => {
  const OLDEST = "210439468000501";
  const UNOWNED = "210439468000502";
  const NEWEST = "210439468000503";
  const STACK = [
    { book: { id: OLDEST } },
    {
      installmentId: "s1",
      installment: {
        attributes: { title: "系列一" },
        relationships: {
          books: { data: [{ id: NEWEST }, { id: UNOWNED }, { id: OLDEST }] },
        },
      },
    },
  ];

  function mountLibrary(lists: Record<string, unknown>): void {
    mountCard(
      chain(
        2,
        libraryHost(
          {
            itemList: [item(OLDEST)],
            archivedLibraryItems: [item(NEWEST)],
            ...lists,
          },
          [1],
        ),
      ),
    );
  }

  /** The other hand-offs of the same request still happened. */
  function expectRestPublished(ids: string | null): void {
    expect(root.getAttribute(ATTR_LIST_TOTAL)).toBe("1");
    expect(root.getAttribute(ATTR_LIBRARY_IDS)).toBe(ids);
    expect(fiberDataEvents).toBe(1);
  }

  beforeEach(() => root.setAttribute(ATTR_BOOK_SERIES, ""));
  afterEach(() => root.removeAttribute(ATTR_BOOK_SERIES));

  it("answers a request with the series of every library book, archived ones included", () => {
    mountLibrary({ installmentStack: STACK });

    request();

    expectRestPublished(`${OLDEST},${NEWEST}`);
    expect(Object.fromEntries(readBookSeries())).toEqual({
      [OLDEST]: { seriesId: "s1", seriesTitle: "系列一", seriesOrder: 1 },
      [NEWEST]: { seriesId: "s1", seriesTitle: "系列一", seriesOrder: 3 },
    });
  });

  it("writes nothing for a request that did not ask for series (the lending search)", () => {
    root.removeAttribute(ATTR_BOOK_SERIES);
    mountLibrary({ installmentStack: STACK });

    request();

    expect(root.hasAttribute(ATTR_BOOK_SERIES)).toBe(false);
    expectRestPublished(`${OLDEST},${NEWEST}`);
  });

  it.each([
    { name: "is missing", lists: {} },
    { name: "is not an array", lists: { installmentStack: { length: 2 } } },
  ])("removes the attribute when installmentStack $name", ({ lists }) => {
    mountLibrary(lists);

    request();

    expect(root.hasAttribute(ATTR_BOOK_SERIES)).toBe(false);
    expectRestPublished(`${OLDEST},${NEWEST}`);
  });

  it("removes the attribute when the library ids cannot be read", () => {
    mountLibrary({ installmentStack: STACK, loanedLibraryItems: null });

    request();

    expect(root.hasAttribute(ATTR_BOOK_SERIES)).toBe(false);
    expectRestPublished(null);
  });

  it("removes the attribute and still answers when no host is found", () => {
    request();

    expect(root.hasAttribute(ATTR_BOOK_SERIES)).toBe(false);
    expect(fiberDataEvents).toBe(1);
  });

  it("still publishes the total and ids and answers when reading installmentStack throws", () => {
    const hostile = libraryHost({ itemList: [item(OLDEST)] }, [1]);
    if (!hostile.memoizedProps) throw new Error("fixture missing props");
    Object.defineProperty(hostile.memoizedProps, "installmentStack", {
      get(): never {
        throw new Error("hostile stack");
      },
      enumerable: true,
    });
    mountCard(chain(1, hostile));

    expect(() => request()).not.toThrow();
    expect(root.hasAttribute(ATTR_BOOK_SERIES)).toBe(false);
    expectRestPublished(OLDEST);
  });
});
