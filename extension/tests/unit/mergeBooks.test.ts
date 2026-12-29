import { describe, it, expect } from "vitest";
import { mergeBooks } from "@/sync/mergeBooks";
import { BoolFlag, type BookEntry } from "@/api/client";
import type { ScrapedBook } from "@/content/scraper";

function makeScraped(overrides: Partial<ScrapedBook> = {}): ScrapedBook {
  return {
    bookId: "book-1",
    title: "Test Book",
    author: "Author",
    coverUrl: "https://example.com/cover.jpg",
    readmooUrl: "https://readmoo.com/book/book-1",
    category: "",
    ...overrides,
  };
}

function makeSaved(overrides: Partial<BookEntry> = {}): BookEntry {
  return {
    bookId: "book-1",
    title: "Test Book",
    author: "Author",
    isbn: "978-0000000000",
    coverUrl: "https://example.com/cover.jpg",
    readmooUrl: "https://readmoo.com/book/book-1",
    category: "",
    isShared: BoolFlag.FALSE,
    ...overrides,
  };
}

describe("mergeBooks — isArchived", () => {
  it("scraped book with isArchived=0 merged with no saved → isArchived=0", () => {
    const scraped = [makeScraped({ bookId: "b1", isArchived: BoolFlag.FALSE })];
    const saved: BookEntry[] = [];

    const result = mergeBooks(scraped, saved);

    expect(result).toHaveLength(1);
    expect(result[0].isArchived).toBe(BoolFlag.FALSE);
  });

  it("scraped book with isArchived=1 merged with no saved → isArchived=1", () => {
    const scraped = [makeScraped({ bookId: "b1", isArchived: BoolFlag.TRUE })];
    const saved: BookEntry[] = [];

    const result = mergeBooks(scraped, saved);

    expect(result).toHaveLength(1);
    expect(result[0].isArchived).toBe(BoolFlag.TRUE);
  });

  it("scraped book (isArchived=1) merged with saved (isArchived=0) → uses scraped value (1)", () => {
    const scraped = [makeScraped({ bookId: "b1", isArchived: BoolFlag.TRUE })];
    const saved = [makeSaved({ bookId: "b1", isArchived: BoolFlag.FALSE })];

    const result = mergeBooks(scraped, saved);

    expect(result).toHaveLength(1);
    expect(result[0].isArchived).toBe(BoolFlag.TRUE);
  });

  it("scraped book (no isArchived) merged with saved (isArchived=1) → preserves saved value (1)", () => {
    const scraped = [makeScraped({ bookId: "b1", isArchived: undefined })];
    const saved = [makeSaved({ bookId: "b1", isArchived: BoolFlag.TRUE })];

    const result = mergeBooks(scraped, saved);

    expect(result).toHaveLength(1);
    expect(result[0].isArchived).toBe(BoolFlag.TRUE);
  });

  it("saved-only book with isArchived=1 stays as-is", () => {
    const scraped: ScrapedBook[] = [];
    const saved = [
      makeSaved({ bookId: "b1", isArchived: 1, isShared: BoolFlag.TRUE }),
    ];

    const result = mergeBooks(scraped, saved);

    expect(result).toHaveLength(1);
    expect(result[0].bookId).toBe("b1");
    expect(result[0].isArchived).toBe(BoolFlag.TRUE);
    expect(result[0].isShared).toBe(BoolFlag.TRUE);
  });
});

describe("mergeBooks — category", () => {
  it("scraped category takes priority over saved", () => {
    const scraped = [makeScraped({ bookId: "b1", category: "奇幻冒險" })];
    const saved = [makeSaved({ bookId: "b1", category: "文學小說" })];

    const result = mergeBooks(scraped, saved);

    expect(result[0].category).toBe("奇幻冒險");
  });

  it("falls back to saved category when scraped is empty", () => {
    const scraped = [makeScraped({ bookId: "b1", category: "" })];
    const saved = [makeSaved({ bookId: "b1", category: "韓國耽美" })];

    const result = mergeBooks(scraped, saved);

    expect(result[0].category).toBe("韓國耽美");
  });

  it("scraped-only book keeps its category", () => {
    const scraped = [makeScraped({ bookId: "b1", category: "軍事\\戰略" })];
    const saved: BookEntry[] = [];

    const result = mergeBooks(scraped, saved);

    expect(result[0].category).toBe("軍事\\戰略");
  });

  it("saved-only book keeps its category", () => {
    const scraped: ScrapedBook[] = [];
    const saved = [makeSaved({ bookId: "b1", category: "西洋羅曼史" })];

    const result = mergeBooks(scraped, saved);

    expect(result[0].category).toBe("西洋羅曼史");
  });
});

// #234: early versions keyed saved entries by a short internal id (7–8 digits); the
// saved-only rule kept them forever beside the real 15-digit entry scraped now.
describe("mergeBooks — legacy short-id entries", () => {
  const REAL_ID = "210180801000101";
  const LEGACY_ID = "14563038";

  it("collapses a shared legacy entry into its scraped real-id twin, keeping the share", () => {
    const saved = [
      makeSaved({ bookId: LEGACY_ID, title: "三體", isShared: BoolFlag.TRUE }),
    ];
    const scraped = [makeScraped({ bookId: REAL_ID, title: "三體" })];

    const result = mergeBooks(scraped, saved);

    expect(result).toHaveLength(1);
    expect(result[0].bookId).toBe(REAL_ID);
    expect(result[0].title).toBe("三體");
    expect(result[0].isShared).toBe(BoolFlag.TRUE);
  });

  it("collapses a legacy entry into a saved real-id twin even when nothing is scraped", () => {
    const saved = [
      makeSaved({ bookId: LEGACY_ID, title: "三體", isShared: BoolFlag.TRUE }),
      makeSaved({ bookId: REAL_ID, title: "三體", isShared: BoolFlag.FALSE }),
    ];

    const result = mergeBooks([], saved);

    expect(result).toHaveLength(1);
    expect(result[0].bookId).toBe(REAL_ID);
    expect(result[0].isShared).toBe(BoolFlag.TRUE);
  });

  it("keeps a saved legacy entry that has no real-id twin", () => {
    const saved = [
      makeSaved({ bookId: LEGACY_ID, title: "三體", isShared: BoolFlag.TRUE }),
    ];
    const scraped = [makeScraped({ bookId: REAL_ID, title: "別本書" })];

    const result = mergeBooks(scraped, saved);

    expect(result).toHaveLength(2);
    const legacy = result.find((b) => b.bookId === LEGACY_ID);
    expect(legacy?.title).toBe("三體");
    expect(legacy?.isShared).toBe(BoolFlag.TRUE);
    expect(result.find((b) => b.bookId === REAL_ID)?.isShared).toBe(
      BoolFlag.FALSE,
    );
  });
});

// One unit: all three fields come from the scrape, else all three from the saved book.
describe("mergeBooks — series", () => {
  const SCRAPED = { seriesId: "new", seriesTitle: "新系列", seriesOrder: 2 };
  const SAVED = { seriesId: "old", seriesTitle: "舊系列", seriesOrder: 7 };

  function seriesOf(book: BookEntry): Record<string, unknown> {
    return Object.fromEntries(
      Object.entries(book).filter(([key]) => key.startsWith("series")),
    );
  }

  it.each<{
    name: string;
    scraped: Partial<ScrapedBook>;
    saved: Partial<BookEntry>;
    expected: Record<string, unknown>;
  }>([
    { name: "both", scraped: SCRAPED, saved: SAVED, expected: SCRAPED },
    { name: "scrape only", scraped: SCRAPED, saved: {}, expected: SCRAPED },
    { name: "saved only", scraped: {}, saved: SAVED, expected: SAVED },
    { name: "neither", scraped: {}, saved: {}, expected: {} },
    {
      name: "an incomplete scraped series over a saved one",
      scraped: { seriesId: "new", seriesTitle: "新系列" },
      saved: SAVED,
      expected: SAVED,
    },
    {
      name: "two saved fields only",
      scraped: {},
      saved: { seriesId: "old", seriesOrder: 7 },
      expected: {},
    },
    {
      name: "two halves that would be complete together",
      scraped: { seriesId: "new", seriesTitle: "新系列" },
      saved: { seriesOrder: 7 },
      expected: {},
    },
  ])("resolves $name", ({ scraped, saved, expected }) => {
    const [merged] = mergeBooks([makeScraped(scraped)], [makeSaved(saved)]);
    expect(seriesOf(merged)).toEqual(expected);
  });

  it("keeps the series of a new book and of a saved book not scraped", () => {
    const merged = mergeBooks(
      [makeScraped({ bookId: "b1", title: "甲", ...SCRAPED })],
      [makeSaved({ bookId: "b2", title: "乙", ...SAVED })],
    );
    expect(merged.map((b) => [b.bookId, seriesOf(b)])).toEqual([
      ["b1", SCRAPED],
      ["b2", SAVED],
    ]);
  });

  it.each([
    { saved: BoolFlag.TRUE, expected: BoolFlag.TRUE },
    { saved: BoolFlag.FALSE, expected: BoolFlag.FALSE },
    { saved: undefined, expected: BoolFlag.FALSE },
  ])(
    "leaves isShared at $expected whatever series the book gains (saved $saved)",
    ({ saved, expected }) => {
      const savedBooks =
        saved === undefined ? [] : [makeSaved({ isShared: saved })];
      const [withSeries] = mergeBooks([makeScraped(SCRAPED)], savedBooks);
      const [without] = mergeBooks([makeScraped()], savedBooks);
      expect(withSeries.isShared).toBe(expected);
      expect(withSeries).toEqual({ ...without, ...SCRAPED });
    },
  );
});
