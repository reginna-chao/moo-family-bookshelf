import { describe, it, expect } from "vitest";
import {
  batchMarkState,
  batchPrefTargets,
  exceedsPrefCap,
  planBatchBorrow,
  type BatchBook,
} from "moo-family-bookshelf-shared/familyShelf/batchActions";
import { bookOwner } from "../helpers/bookOwner";

/**
 * `shared/src/familyShelf/batchActions.ts`: what each multi-select action would do to the ticked books.
 * Both apps import the module, so its rules are tested once, here; the wiring is in each app's
 * family-shelf multi-select suite.
 *
 * The caps are spelled out as numbers, not imported: 20 requests waiting, 200 / 500 / 200 characters for
 * title / author / bookId, 2500 hidden and favorites together. The Worker refuses the whole batch over one
 * value past them, so moving a cap is a contract change that has to show up here.
 */

const VIEWER = "viewer";
const ALICE = "alice";
const BOB = "bob";

const mine = bookOwner("我", { ownerId: VIEWER });
const alices = bookOwner("Alice", { ownerId: ALICE });
const bobs = bookOwner("Bob", { ownerId: BOB });

const NONE: ReadonlySet<string> = new Set();

function book(bookId: string, owners = [alices]): BatchBook {
  return { bookId, owners };
}

function books(count: number): BatchBook[] {
  return Array.from({ length: count }, (_, i) => book(`b${i}`));
}

const pendingIds = (count: number) =>
  new Set(Array.from({ length: count }, (_, i) => `pending-${i}`));

function plan(
  ticked: BatchBook[],
  overrides: Partial<Parameters<typeof planBatchBorrow>[0]> = {},
) {
  return planBatchBorrow({
    books: ticked,
    viewerId: VIEWER,
    viewerCanLend: true,
    memberCanLend: new Map(),
    pendingBookIds: NONE,
    ...overrides,
  });
}

/** The skip reason of a single ticked book, or "sent". */
function outcome(
  ticked: BatchBook,
  overrides?: Parameters<typeof plan>[1],
): string {
  const { toSend, skipped } = plan([ticked], overrides);
  expect(toSend.length + skipped.length).toBe(1);
  return skipped[0]?.reason ?? "sent";
}

describe("planBatchBorrow", () => {
  it("splits the ticked books, keeping their order and naming the owner to ask", () => {
    const own = book("own", [mine]);
    const waiting = book("waiting");
    const shared = book("shared", [mine, alices]);
    const bobsOnly = book("bobs", [bobs]);

    const result = plan([shared, own, bobsOnly, waiting], {
      pendingBookIds: new Set(["waiting"]),
    });

    expect(result).toEqual({
      toSend: [
        { book: shared, owner: alices },
        { book: bobsOnly, owner: bobs },
      ],
      skipped: [
        { book: own, reason: "own" },
        { book: waiting, reason: "pending" },
      ],
      remaining: 19,
      overLimit: false,
    });
  });

  it("asks the next owner when the first one has lending off", () => {
    const { toSend } = plan([book("b", [alices, bobs])], {
      memberCanLend: new Map([[ALICE, false]]),
    });

    expect(toSend.map(({ owner }) => owner.ownerId)).toEqual([BOB]);
  });

  it.each([
    {
      name: "the viewer's own lending is off",
      overrides: { viewerCanLend: false },
    },
    {
      name: "no other owner lends",
      overrides: { memberCanLend: new Map([[ALICE, false]]) },
    },
  ])("skips a book as unavailable when $name", ({ overrides }) => {
    expect(outcome(book("b"))).toBe("sent");
    expect(outcome(book("b"), overrides)).toBe("unavailable");
  });

  it("gives the first reason that applies: own, then pending, then unavailable", () => {
    const overrides = {
      viewerCanLend: false,
      pendingBookIds: new Set(["b"]),
    };
    expect(outcome(book("b", [mine]), overrides)).toBe("own");
    expect(outcome(book("b"), overrides)).toBe("pending");
    expect(outcome(book("other"), overrides)).toBe("unavailable");
  });

  it.each([
    {
      field: "title",
      max: 200,
      make: (text: string) => book("b", [{ ...alices, title: text }]),
    },
    {
      field: "author",
      max: 500,
      make: (text: string) => book("b", [{ ...alices, author: text }]),
    },
    { field: "bookId", max: 200, make: (text: string) => book(text) },
  ])(
    "sends a book whose $field is exactly $max characters and skips one longer",
    ({ max, make }) => {
      expect(outcome(make("x".repeat(max)))).toBe("sent");
      expect(outcome(make("x".repeat(max + 1)))).toBe("unavailable");
    },
  );

  // Each owner's copy has its own title: only the one that would be sent counts.
  it("ignores an over-long title on the viewer's own copy", () => {
    const longMine = { ...mine, title: "x".repeat(201) };
    expect(outcome(book("b", [longMine, alices]))).toBe("sent");
  });

  // The Worker answers MISSING_FIELDS for an empty title and refuses the whole batch over it.
  describe("a copy without a title", () => {
    const untitled = { ...alices, title: "" };

    it("skips a book whose only lendable copy has none", () => {
      expect(outcome(book("b", [untitled]))).toBe("unavailable");
    });

    it("still sends the other ticked books", () => {
      const normal = book("normal");
      const bad = book("bad", [untitled]);

      const { toSend, skipped } = plan([bad, normal]);

      expect(toSend).toEqual([{ book: normal, owner: alices }]);
      expect(skipped).toEqual([{ book: bad, reason: "unavailable" }]);
    });

    it("skips the book even when the viewer's own copy has a title", () => {
      expect(outcome(book("b", [mine, untitled]))).toBe("unavailable");
    });
  });

  it("sends a book without an author", () => {
    expect(outcome(book("b", [{ ...alices, author: "" }]))).toBe("sent");
  });

  it.each([
    { waiting: 0, ticked: 20, remaining: 20, overLimit: false },
    { waiting: 0, ticked: 21, remaining: 20, overLimit: true },
    { waiting: 18, ticked: 2, remaining: 2, overLimit: false },
    { waiting: 18, ticked: 3, remaining: 2, overLimit: true },
    { waiting: 20, ticked: 1, remaining: 0, overLimit: true },
    { waiting: 25, ticked: 1, remaining: 0, overLimit: true },
    { waiting: 20, ticked: 0, remaining: 0, overLimit: false },
  ])(
    "with $waiting waiting and $ticked ticked: $remaining left, over the limit: $overLimit",
    ({ waiting, ticked, remaining, overLimit }) => {
      const result = plan(books(ticked), {
        pendingBookIds: pendingIds(waiting),
      });

      expect(result.toSend).toHaveLength(ticked);
      expect(result).toMatchObject({ remaining, overLimit });
    },
  );

  it("counts only the books that would be sent toward the limit", () => {
    const own = Array.from({ length: 5 }, (_, i) => book(`own-${i}`, [mine]));
    expect(plan([...books(20), ...own]).overLimit).toBe(false);
  });
});

/** Marks are stored per owner's copy, as the shelf's `ownerId:bookId` refs. */
function markedIn(...refs: string[]) {
  const set = new Set(refs);
  return (ownerId: string, bookId: string) => set.has(`${ownerId}:${bookId}`);
}

/** One copy, and a book two members share. */
const single = book("one");
const pair = book("two", [alices, bobs]);

describe("batchMarkState", () => {
  it.each([
    {
      name: "nothing is marked",
      hidden: markedIn(),
      favorite: markedIn(),
      expected: [true, false, true, false],
    },
    {
      name: "every book is hidden and a favorite",
      hidden: markedIn("alice:one", "alice:two", "bob:two"),
      favorite: markedIn("alice:one", "alice:two", "bob:two"),
      expected: [false, true, false, true],
    },
    {
      name: "one of the two is hidden and a favorite",
      hidden: markedIn("alice:one"),
      favorite: markedIn("alice:one"),
      expected: [true, true, true, true],
    },
    {
      // As the card shows it: still on screen, heart already filled.
      name: "only one copy of the shared book is marked, and the other book fully",
      hidden: markedIn("alice:one", "alice:two"),
      favorite: markedIn("alice:one", "alice:two"),
      expected: [true, true, false, true],
    },
  ])("$name", ({ hidden, favorite, expected }) => {
    const [canHide, canUnhide, canFavorite, canUnfavorite] = expected;
    expect(batchMarkState([single, pair], hidden, favorite)).toEqual({
      canHide,
      canUnhide,
      canFavorite,
      canUnfavorite,
    });
  });

  it("offers nothing when nothing is ticked", () => {
    expect(batchMarkState([], markedIn(), markedIn())).toEqual({
      canHide: false,
      canUnhide: false,
      canFavorite: false,
      canUnfavorite: false,
    });
  });
});

describe("batchPrefTargets", () => {
  const refsOf = (targets: ReturnType<typeof batchPrefTargets>) =>
    targets.map(({ ownerId, bookId }) => `${ownerId}:${bookId}`);

  it.each([
    {
      name: "hides every copy still showing",
      marks: markedIn("alice:two"),
      kind: "hidden",
      marked: true,
      expected: ["alice:one", "bob:two"],
    },
    {
      name: "unhides only the books hidden as a whole",
      marks: markedIn("alice:one", "alice:two"),
      kind: "hidden",
      marked: false,
      expected: ["alice:one"],
    },
    {
      name: "favorites every copy of a book that is not one yet",
      marks: markedIn("alice:one"),
      kind: "favorites",
      marked: true,
      expected: ["alice:two", "bob:two"],
    },
    {
      name: "leaves the other copy alone when the card already shows a favorite",
      marks: markedIn("alice:one", "alice:two"),
      kind: "favorites",
      marked: true,
      expected: [],
    },
    {
      name: "unfavorites only the marked copies",
      marks: markedIn("bob:two"),
      kind: "favorites",
      marked: false,
      expected: ["bob:two"],
    },
  ] as const)("$name", ({ marks, kind, marked, expected }) => {
    expect(
      refsOf(batchPrefTargets([single, pair], marks, kind, marked)),
    ).toEqual(expected);
  });
});

describe("exceedsPrefCap", () => {
  it.each([
    { hidden: 1500, favorites: 999, additions: 1, over: false },
    { hidden: 1500, favorites: 1000, additions: 1, over: true },
    { hidden: 0, favorites: 2499, additions: 2, over: true },
    { hidden: 2499, favorites: 0, additions: 2, over: true },
    { hidden: 0, favorites: 0, additions: 2500, over: false },
  ])(
    "$hidden hidden + $favorites favorites + $additions more → over: $over",
    ({ hidden, favorites, additions, over }) => {
      expect(exceedsPrefCap(hidden, favorites, additions)).toBe(over);
    },
  );
});
