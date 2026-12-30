import { describe, it, expect } from "vitest";
import {
  borrowTarget,
  copiesToToggle,
  mergeBookCopies,
  ownerNames,
  type BookCopy,
  type BookOwner,
} from "moo-family-bookshelf-shared/familyShelf/mergeCopies";
import { BoolFlag } from "moo-family-bookshelf-shared/api/types";

/**
 * `shared/src/familyShelf/mergeCopies.ts`: members' copies of one book become one card, and the card
 * acts on its owners. Both apps import the module, so its rules are tested once, here; the wiring is in
 * each app's `useFamilyShelfBooks` and family-shelf suites.
 *
 * A family holds at most two members, so the cases are the viewer (「我」) and Alice, the viewer's copy
 * first unless the order is the subject. A third owner appears only where the rule is about several
 * others.
 *
 * `toStrictEqual` is on purpose where an optional field must be absent: `toEqual` treats a key holding
 * `undefined` as missing.
 */

const VIEWER = "viewer";
const ALICE = "alice";
const BOB = "bob";
const DUP = "210000000000001";

const cover = (n: number) => `https://cdn.readmoo.com/cover/${n}.jpg`;
const link = (n: number) => `https://readmoo.com/book/${n}`;

interface TestCopy extends BookCopy {
  isbn: string;
}

function copy(ownerId: string, overrides: Partial<TestCopy> = {}): TestCopy {
  return {
    bookId: DUP,
    ownerId,
    memberName: ownerId,
    title: "小王子",
    author: "作者",
    coverUrl: cover(1),
    readmooUrl: link(1),
    category: "文學",
    isbn: "9789571234567",
    isUpdated: BoolFlag.FALSE,
    ...overrides,
  };
}

/** Merge the viewer's and Alice's copies of one book, each with its own differences. */
function mergePair(mine: Partial<TestCopy>, hers: Partial<TestCopy>) {
  const merged = mergeBookCopies([copy(VIEWER, mine), copy(ALICE, hers)]);
  expect(merged).toHaveLength(1);
  return merged[0];
}

function owner(ownerId: string, memberName = ownerId): BookOwner {
  return { ownerId, memberName, title: "", author: "", coverUrl: "" };
}

const series = (seriesOrder: number, seriesId = "s1") => ({
  seriesId,
  seriesTitle: `系列${seriesId}`,
  seriesOrder,
});

describe("mergeBookCopies", () => {
  it("keeps the first copy's fields and lists both owners with their own title, author and cover", () => {
    const mine = copy(VIEWER, { memberName: "我" });
    const hers = copy(ALICE, {
      memberName: "Alice",
      title: "小王子（新版）",
      author: "聖修伯里",
      coverUrl: cover(2),
      readmooUrl: link(2),
      category: "童書",
      isbn: "9789579999999",
    });

    expect(mergeBookCopies([mine, hers])).toStrictEqual([
      {
        bookId: DUP,
        title: "小王子",
        author: "作者",
        coverUrl: cover(1),
        readmooUrl: link(1),
        category: "文學",
        isbn: "9789571234567",
        isUpdated: BoolFlag.FALSE,
        searchAlias: "小王子（新版）",
        owners: [
          {
            ownerId: VIEWER,
            memberName: "我",
            title: "小王子",
            author: "作者",
            coverUrl: cover(1),
          },
          {
            ownerId: ALICE,
            memberName: "Alice",
            title: "小王子（新版）",
            author: "聖修伯里",
            coverUrl: cover(2),
          },
        ],
      },
    ]);
  });

  it("gives a book only one member shares that single owner, and no optional key", () => {
    const { ownerId, memberName, ...fields } = copy(ALICE);
    const { title, author, coverUrl } = fields;
    expect(mergeBookCopies([copy(ALICE)])).toStrictEqual([
      { ...fields, owners: [{ ownerId, memberName, title, author, coverUrl }] },
    ]);
  });

  it("orders books by where each id first appears, and never merges by title", () => {
    const merged = mergeBookCopies([
      copy(VIEWER, { bookId: "b2" }),
      copy(VIEWER, { bookId: "b1" }),
      copy(ALICE, { bookId: "b3" }),
      copy(ALICE, { bookId: "b2" }),
    ]);
    expect(
      merged.map((b) => [b.bookId, b.owners.map((o) => o.ownerId)]),
    ).toEqual([
      ["b2", [VIEWER, ALICE]],
      ["b1", [VIEWER]],
      ["b3", [ALICE]],
    ]);
  });

  it("is empty for no copies", () => {
    expect(mergeBookCopies([])).toEqual([]);
  });

  it("does not modify its input", () => {
    const input = [
      copy(VIEWER, { borrowMark: undefined, ...series(1) }),
      copy(ALICE, { title: "別的書名", borrowMark: "borrowed", ...series(3) }),
    ];
    const before = structuredClone(input);
    mergeBookCopies(input);
    expect(input).toStrictEqual(before);
  });

  it("lists an owner once, by the first copy, and keeps two owners who share a name", () => {
    const [book] = mergeBookCopies([
      copy(ALICE, { memberName: "小明", title: "第一次" }),
      copy(BOB, { memberName: "小明" }),
      copy(ALICE, { memberName: "小明", title: "第二次" }),
    ]);
    expect(book.owners.map((o) => [o.ownerId, o.memberName, o.title])).toEqual([
      [ALICE, "小明", "第一次"],
      [BOB, "小明", "小王子"],
    ]);
  });

  it.each([
    {
      name: "the first copy's cover is empty",
      field: "coverUrl",
      mine: "",
      hers: cover(2),
      expected: cover(2),
    },
    {
      name: "the first copy's cover is on a foreign host",
      field: "coverUrl",
      mine: "https://evil.example/x.jpg",
      hers: cover(2),
      expected: cover(2),
    },
    {
      name: "no cover is usable",
      field: "coverUrl",
      mine: "https://evil.example/x.jpg",
      hers: "",
      expected: "https://evil.example/x.jpg",
    },
    {
      name: "the first copy's link is on a foreign host",
      field: "readmooUrl",
      mine: "https://evil.example/book",
      hers: link(2),
      expected: link(2),
    },
    {
      name: "no link is usable",
      field: "readmooUrl",
      mine: "",
      hers: "https://evil.example/book",
      expected: "",
    },
    {
      name: "the first copy has no category",
      field: "category",
      mine: "",
      hers: "童書",
      expected: "童書",
    },
  ] as const)(
    "takes $field $expected when $name",
    ({ field, mine, hers, expected }) => {
      const book = mergePair({ [field]: mine }, { [field]: hers });
      expect(book[field]).toBe(expected);
    },
  );

  it("keeps each owner's own unusable cover, whatever the card shows", () => {
    const book = mergePair({ coverUrl: "" }, { coverUrl: cover(2) });
    expect(book.owners.map((o) => o.coverUrl)).toEqual(["", cover(2)]);
  });

  it.each([
    { mine: BoolFlag.FALSE, hers: BoolFlag.FALSE, expected: BoolFlag.FALSE },
    { mine: BoolFlag.TRUE, hers: BoolFlag.FALSE, expected: BoolFlag.TRUE },
    { mine: BoolFlag.FALSE, hers: BoolFlag.TRUE, expected: BoolFlag.TRUE },
  ])("is updated ($expected) for $mine and $hers", (row) => {
    const book = mergePair({ isUpdated: row.mine }, { isUpdated: row.hers });
    expect(book.isUpdated).toBe(row.expected);
  });

  it("takes the mark of the copy that has one, and has no such key when none does", () => {
    // The shelf hook sets the key on every copy, `undefined` on the viewer's own.
    const unmarked = { borrowMark: undefined };
    expect(mergePair(unmarked, { borrowMark: "borrowing" }).borrowMark).toBe(
      "borrowing",
    );
    expect(mergePair(unmarked, unmarked)).not.toHaveProperty("borrowMark");
  });

  describe("series", () => {
    it.each([
      { name: "the first copy has none", mine: {}, hers: series(2), order: 2 },
      { name: "the second copy has none", mine: series(2), hers: {}, order: 2 },
      {
        name: "the first copy's is incomplete",
        mine: { seriesId: "s9", seriesTitle: "缺集數" },
        hers: series(2),
        order: 2,
      },
      {
        name: "the first copy is the older sync",
        mine: series(1),
        hers: series(3),
        order: 3,
      },
      {
        name: "the second copy is the older sync",
        mine: series(3),
        hers: series(1),
        order: 3,
      },
      {
        name: "the second copy names another series with a higher order",
        mine: series(1),
        hers: series(9, "s2"),
        order: 1,
      },
    ])("is s1 at order $order when $name", ({ mine, hers, order }) => {
      expect(mergePair(mine, hers)).toMatchObject(series(order));
    });

    it("has none of the three keys when no copy has a valid series", () => {
      const book = mergePair({ seriesId: "s1", seriesOrder: 2 }, series(0));
      for (const key of ["seriesId", "seriesTitle", "seriesOrder"]) {
        expect(book).not.toHaveProperty(key);
      }
    });

    it("takes the highest order of a list too long to spread into one call", () => {
      // Low orders on purpose: one over the order limit is dropped before the comparison.
      const copies: TestCopy[] = [];
      for (let i = 0; i < 200_000; i++) {
        copies.push(copy(ALICE, series(i === 100_000 ? 7 : 1)));
      }
      const merged = mergeBookCopies(copies);
      expect(merged).toHaveLength(1);
      expect(merged[0].seriesOrder).toBe(7);
    });
  });

  describe("search alias", () => {
    it.each([
      {
        name: "both series names and the other title, each once",
        mine: { searchAlias: "系列甲" },
        hers: { searchAlias: "系列乙", title: "新版" },
        expected: "系列甲\n系列乙\n新版",
      },
      {
        name: "one name when both copies carry the same",
        mine: { searchAlias: "系列甲" },
        hers: { searchAlias: "系列甲" },
        expected: "系列甲",
      },
      {
        name: "only the other title when no copy has an alias",
        mine: {},
        hers: { title: "新版" },
        expected: "新版",
      },
    ])("holds $name", ({ mine, hers, expected }) => {
      expect(mergePair(mine, hers).searchAlias).toBe(expected);
    });

    it("has no such key when there is nothing to add", () => {
      const nothing = mergePair({}, { title: "", searchAlias: "" });
      expect(nothing).not.toHaveProperty("searchAlias");
    });
  });
});

describe("ownerNames", () => {
  it.each([
    { owners: [owner(ALICE, "Alice")], expected: "Alice" },
    {
      owners: [owner(VIEWER, "我"), owner(ALICE, "Alice")],
      expected: "我、Alice",
    },
    {
      owners: [owner(ALICE, "小明"), owner(BOB, "小明")],
      expected: "小明、小明",
    },
  ])("reads $expected", ({ owners, expected }) => {
    expect(ownerNames(owners)).toBe(expected);
  });
});

describe("copiesToToggle", () => {
  const OWNERS = [owner(VIEWER), owner(ALICE)];

  it.each([
    { marked: [], target: true, expected: [VIEWER, ALICE] },
    { marked: [ALICE], target: true, expected: [VIEWER] },
    { marked: [VIEWER, ALICE], target: true, expected: [] },
    { marked: [VIEWER, ALICE], target: false, expected: [VIEWER, ALICE] },
    { marked: [ALICE], target: false, expected: [ALICE] },
    { marked: [], target: false, expected: [] },
  ])(
    "toggles $expected to reach $target when $marked are marked",
    ({ marked, target, expected }) => {
      const isMarked = (ownerId: string) => marked.some((id) => id === ownerId);
      expect(copiesToToggle(OWNERS, isMarked, target)).toEqual(expected);
    },
  );
});

describe("borrowTarget", () => {
  const cases: Array<{
    name: string;
    owners: string[];
    viewerCanLend?: boolean;
    canLend?: Array<[string, boolean]>;
    expected: string | undefined;
  }> = [
    {
      name: "the other owner of a book the viewer owns too",
      owners: [VIEWER, ALICE],
      canLend: [[ALICE, true]],
      expected: ALICE,
    },
    {
      name: "an owner the lending map does not list",
      owners: [ALICE],
      expected: ALICE,
    },
    {
      name: "nobody when the only other owner turned lending off",
      owners: [VIEWER, ALICE],
      canLend: [[ALICE, false]],
      expected: undefined,
    },
    {
      name: "nobody for a book only the viewer owns",
      owners: [VIEWER],
      expected: undefined,
    },
    {
      name: "nobody when the viewer's own lending is off",
      owners: [VIEWER, ALICE],
      viewerCanLend: false,
      canLend: [[ALICE, true]],
      expected: undefined,
    },
    {
      name: "the first other owner who lends",
      owners: [ALICE, VIEWER, BOB],
      canLend: [
        [ALICE, false],
        [BOB, true],
      ],
      expected: BOB,
    },
  ];

  it.each(cases)("is $name", (row) => {
    const owners = row.owners.map((id) => owner(id));
    const target = borrowTarget(
      owners,
      VIEWER,
      row.viewerCanLend ?? true,
      new Map(row.canLend ?? []),
    );
    // The very owner of the card, so a request can use that copy's own fields.
    expect(target).toBe(owners.find((o) => o.ownerId === row.expected));
    expect(target?.ownerId).toBe(row.expected);
  });
});
