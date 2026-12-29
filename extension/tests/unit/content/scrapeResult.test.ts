import { describe, it, expect } from "vitest";
import {
  combineScrapeResults,
  failedScrape,
  isLibraryScrapeComplete,
} from "@/content/scrapeResult";
import { BoolFlag } from "@/api/client";
import type { ScrapedBook } from "@/content/scraper";

function makeScraped(bookId: string, isArchived = BoolFlag.FALSE): ScrapedBook {
  return {
    bookId,
    title: `書 ${bookId}`,
    author: "",
    coverUrl: "",
    readmooUrl: `https://readmoo.com/book/${bookId}`,
    category: "",
    isArchived,
  };
}

/**
 * Completeness needs POSITIVE confirmation (#236 F1): Readmoo's own item count
 * must be known and equal the cards read. "Scrolling stopped growing" alone is
 * what a slow next page looks like, so it never confirms the end of the list.
 */
describe("isLibraryScrapeComplete", () => {
  it.each([
    {
      name: "the total is known and matches, nothing skipped, below the cap",
      stats: {
        skippedCount: 0,
        belowPageCap: true,
        listTotal: 5,
        itemCount: 5,
      },
      expected: true,
    },
    {
      name: "an empty list confirmed by a published total of 0",
      stats: {
        skippedCount: 0,
        belowPageCap: true,
        listTotal: 0,
        itemCount: 0,
      },
      expected: true,
    },
    {
      name: "the total is unknown (bridge silent / legacy host / redesign)",
      stats: {
        skippedCount: 0,
        belowPageCap: true,
        listTotal: null,
        itemCount: 5,
      },
      expected: false,
    },
    {
      name: "an empty DOM with an unknown total",
      stats: {
        skippedCount: 0,
        belowPageCap: true,
        listTotal: null,
        itemCount: 0,
      },
      expected: false,
    },
    {
      name: "fewer cards than the total (next page not rendered yet)",
      stats: {
        skippedCount: 0,
        belowPageCap: true,
        listTotal: 6,
        itemCount: 5,
      },
      expected: false,
    },
    {
      name: "more cards than the total",
      stats: {
        skippedCount: 0,
        belowPageCap: true,
        listTotal: 4,
        itemCount: 5,
      },
      expected: false,
    },
    {
      name: "an own card was skipped",
      stats: {
        skippedCount: 1,
        belowPageCap: true,
        listTotal: 5,
        itemCount: 5,
      },
      expected: false,
    },
    {
      name: "pagination stopped at its hard cap",
      stats: {
        skippedCount: 0,
        belowPageCap: false,
        listTotal: 5,
        itemCount: 5,
      },
      expected: false,
    },
    {
      name: "a skip AND the hard cap",
      stats: {
        skippedCount: 3,
        belowPageCap: false,
        listTotal: 5,
        itemCount: 5,
      },
      expected: false,
    },
  ])("$name → $expected", ({ stats, expected }) => {
    expect(isLibraryScrapeComplete(stats)).toBe(expected);
  });
});

describe("failedScrape", () => {
  it("is empty, incomplete and has no library ids", () => {
    expect(failedScrape()).toEqual({
      books: [],
      complete: false,
      libraryIds: null,
    });
  });

  it("returns a fresh object each call", () => {
    const a = failedScrape();
    a.books.push(makeScraped("210000000000001"));
    expect(failedScrape().books).toEqual([]);
  });
});

describe("combineScrapeResults", () => {
  const libraryIds = new Set(["210000000000001", "210000000000002"]);
  const library = {
    books: [makeScraped("210000000000001")],
    complete: true,
    libraryIds,
  };

  it("returns the library unchanged when the archive is not synced", () => {
    expect(combineScrapeResults(library, null)).toBe(library);
  });

  it.each([
    { libraryComplete: true, archiveComplete: true, expected: true },
    { libraryComplete: true, archiveComplete: false, expected: false },
    { libraryComplete: false, archiveComplete: true, expected: false },
    { libraryComplete: false, archiveComplete: false, expected: false },
  ])(
    "library=$libraryComplete archive=$archiveComplete → complete=$expected",
    ({ libraryComplete, archiveComplete, expected }) => {
      const archivedBook = makeScraped("210000000000002", BoolFlag.TRUE);
      const result = combineScrapeResults(
        { books: library.books, complete: libraryComplete, libraryIds },
        {
          books: [archivedBook],
          complete: archiveComplete,
          libraryIds: new Set(["210000000000002"]),
        },
      );
      expect(result).toEqual({
        books: [...library.books, archivedBook],
        complete: expected,
        libraryIds,
      });
    },
  );

  it("makes the combined result incomplete when the archive scrape failed", () => {
    expect(combineScrapeResults(library, failedScrape())).toEqual({
      books: library.books,
      complete: false,
      libraryIds,
    });
  });

  // The main-view pass reads the whole account; the archive pass's ids are ignored.
  it.each([
    { name: "a set", archiveIds: new Set(["210000000000009"]) },
    { name: "null", archiveIds: null },
  ])(
    "keeps the library pass's ids whatever the archive pass read ($name)",
    ({ archiveIds }) => {
      const archive = { books: [], complete: true, libraryIds: archiveIds };
      expect(combineScrapeResults(library, archive).libraryIds).toBe(
        libraryIds,
      );
    },
  );

  it("stays unknown when only the archive pass read ids", () => {
    const result = combineScrapeResults(
      { ...library, libraryIds: null },
      { books: [], complete: true, libraryIds: new Set(["210000000000009"]) },
    );
    expect(result.libraryIds).toBeNull();
  });
});

describe("combineScrapeResults — series", () => {
  const seriesOf = (seriesTitle: string) =>
    new Map([
      ["210000000000001", { seriesId: "s1", seriesTitle, seriesOrder: 1 }],
    ]);
  const pass = { books: [], complete: true, libraryIds: null };

  it("keeps the library pass's series and ignores the archive pass's", () => {
    const series = seriesOf("書櫃");
    const archive = { ...pass, series: seriesOf("封存") };
    expect(combineScrapeResults({ ...pass, series }, archive).series).toBe(
      series,
    );
  });

  it("has no series key when only the archive pass read some", () => {
    expect(
      combineScrapeResults(pass, { ...pass, series: seriesOf("封存") }),
    ).not.toHaveProperty("series");
  });
});
