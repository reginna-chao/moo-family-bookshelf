import { describe, it, expect } from "vitest";
import {
  groupBooksBySeries,
  hasAnySeries,
  seriesCoverUrls,
  SERIES_CARD_COVERS,
} from "moo-family-bookshelf-shared/familyShelf/series";

/**
 * `shared/src/familyShelf/series.ts`: the grouping behind the family shelf's
 * series view. Members sync at different times, so two copies of one volume may
 * carry different orders and the series different names; the copies must stay
 * together and both be kept, because each has its own owner to borrow from.
 */

interface TestBook {
  bookId: string;
  owner: string;
  author: string;
  seriesId?: string;
  seriesTitle?: string;
  seriesOrder?: number;
}

function volume(
  bookId: string,
  seriesOrder: number,
  extra: Partial<TestBook> = {},
): TestBook {
  return {
    bookId,
    owner: "alice",
    author: `作者${bookId}`,
    seriesId: "s1",
    seriesTitle: "系列一",
    seriesOrder,
    ...extra,
  };
}

const copies = (books: TestBook[]) =>
  books.map((b) => `${b.bookId}/${b.owner}`);

describe("groupBooksBySeries", () => {
  it("merges members into one series in volume order, taking the first volume's author", () => {
    const [group, ...rest] = groupBooksBySeries([
      volume("v3", 3),
      volume("v1", 1, { owner: "bob" }),
      volume("v2", 2),
    ]);
    expect(rest).toEqual([]);
    expect(group).toMatchObject({
      seriesId: "s1",
      title: "系列一",
      author: "作者v1",
    });
    expect(copies(group.books)).toEqual(["v1/bob", "v2/alice", "v3/alice"]);
  });

  it("keeps both copies of a volume, in input order", () => {
    const [group] = groupBooksBySeries([
      volume("v2", 2),
      volume("v1", 1),
      volume("v1", 1, { owner: "bob" }),
    ]);
    expect(copies(group.books)).toEqual(["v1/alice", "v1/bob", "v2/alice"]);
  });

  it.each([
    { name: "the first copy is the older sync", alice: 1, bob: 3 },
    { name: "the second copy is the older sync", alice: 3, bob: 1 },
  ])(
    "keeps copies adjacent when their orders differ, at the highest order ($name)",
    ({ alice, bob }) => {
      const [group] = groupBooksBySeries([
        volume("v1", alice),
        volume("v2", 2),
        volume("v1", bob, { owner: "bob" }),
        volume("v4", 4),
      ]);
      expect(copies(group.books)).toEqual([
        "v2/alice",
        "v1/alice",
        "v1/bob",
        "v4/alice",
      ]);
    },
  );

  it("keeps copies adjacent when two different books share an order", () => {
    const [group] = groupBooksBySeries([
      volume("v1", 1),
      volume("v2", 1),
      volume("v1", 1, { owner: "bob" }),
      volume("v2", 1, { owner: "bob" }),
    ]);
    expect(copies(group.books)).toEqual([
      "v1/alice",
      "v1/bob",
      "v2/alice",
      "v2/bob",
    ]);
  });

  it("orders numerically past nine volumes", () => {
    const [group] = groupBooksBySeries([volume("v10", 10), volume("v9", 9)]);
    expect(group.books.map((b) => b.seriesOrder)).toEqual([9, 10]);
  });

  it("leaves out books without a complete, valid series", () => {
    const noSeries: TestBook = { bookId: "x", owner: "alice", author: "" };
    expect(
      groupBooksBySeries([
        noSeries,
        volume("a", 1, { seriesTitle: undefined }),
        volume("b", 0),
        volume("c", 1, { seriesId: " " }),
      ]),
    ).toEqual([]);
  });

  it("lists series in first-seen order and groups by id, not name", () => {
    const groups = groupBooksBySeries([
      volume("b1", 1, { seriesId: "s2", seriesTitle: "同名" }),
      volume("a1", 1, { seriesTitle: "同名" }),
      volume("b2", 2, { seriesId: "s2", seriesTitle: "改過的名字" }),
    ]);
    // The name comes from the first of its books in the list.
    expect(groups.map((g) => [g.seriesId, g.title, g.books.length])).toEqual([
      ["s2", "同名", 2],
      ["s1", "同名", 1],
    ]);
  });

  it("does not reorder its input", () => {
    const input = [volume("v2", 2), volume("v1", 1)];
    groupBooksBySeries(input);
    expect(input.map((b) => b.bookId)).toEqual(["v2", "v1"]);
  });
});

describe("hasAnySeries", () => {
  it.each([
    { name: "no members", members: [], expected: false },
    {
      name: "books without a series",
      members: [{ books: [{}] }],
      expected: false,
    },
    {
      name: "an incomplete series",
      members: [{ books: [{ seriesId: "s1", seriesTitle: "系列" }] }],
      expected: false,
    },
    {
      name: "one book of the last member",
      members: [{ books: [{}] }, { books: [{}, volume("v1", 1)] }],
      expected: true,
    },
  ])("is $expected for $name", ({ members, expected }) => {
    expect(hasAnySeries(members)).toBe(expected);
  });
});

describe("seriesCoverUrls", () => {
  const cover = (n: number) => `https://cdn.readmoo.com/cover/${n}.jpg`;
  const covers = (...urls: string[]) =>
    seriesCoverUrls(urls.map((coverUrl) => ({ coverUrl })));

  it("takes the first three different covers in volume order", () => {
    expect(SERIES_CARD_COVERS).toBe(3);
    expect(covers(cover(1), cover(1), cover(2), cover(3), cover(4))).toEqual([
      cover(1),
      cover(2),
      cover(3),
    ]);
  });

  it("skips empty and non-Readmoo covers without using up a place", () => {
    expect(
      covers("", "https://evil.example/x.jpg", cover(1), "", cover(2)),
    ).toEqual([cover(1), cover(2)]);
  });

  it("is empty when no cover is usable", () => {
    expect(covers("", "javascript:alert(1)")).toEqual([]);
  });
});
