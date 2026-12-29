import { describe, it, expect } from "vitest";
import type { BookSeries } from "moo-family-bookshelf-shared/api/bookSeries";
import { applyBookSeries } from "@/sync/applyBookSeries";
import { BoolFlag, type BookEntry } from "@/api/client";

/**
 * `sync/applyBookSeries.ts`: gives saved books this sync did not scrape (an
 * archived one while 同步封存書籍 is off) the series Readmoo lists for them.
 * It may touch the three series fields only — above all, never `isShared`.
 */

function book(bookId: string, extra: Partial<BookEntry> = {}): BookEntry {
  return {
    bookId,
    title: `書${bookId}`,
    author: "作者",
    isbn: "",
    coverUrl: "",
    readmooUrl: "",
    category: "",
    isShared: BoolFlag.FALSE,
    ...extra,
  };
}

const SERIES: BookSeries = {
  seriesId: "s1",
  seriesTitle: "系列一",
  seriesOrder: 2,
};

describe("applyBookSeries", () => {
  it.each([
    { isShared: BoolFlag.TRUE, isArchived: BoolFlag.TRUE },
    { isShared: BoolFlag.FALSE, isArchived: BoolFlag.TRUE },
    { isShared: BoolFlag.TRUE, isArchived: BoolFlag.FALSE },
    { isShared: BoolFlag.FALSE, isArchived: undefined },
  ])(
    "adds the series and keeps isShared=$isShared, isArchived=$isArchived",
    (flags) => {
      const saved = book("b1", flags);
      expect(applyBookSeries([saved], new Map([["b1", SERIES]]))).toEqual([
        { ...saved, ...SERIES },
      ]);
    },
  );

  it("replaces an older series as a unit", () => {
    const saved = book("b1", {
      seriesId: "old",
      seriesTitle: "舊系列",
      seriesOrder: 9,
    });
    expect(applyBookSeries([saved], new Map([["b1", SERIES]]))[0]).toEqual({
      ...saved,
      ...SERIES,
    });
  });

  it("keeps a book that is not listed as it is, with the series it has", () => {
    const withSeries = book("b1", SERIES);
    const without = book("b2");
    const result = applyBookSeries(
      [withSeries, without],
      new Map([["other", { ...SERIES, seriesOrder: 5 }]]),
    );
    expect(result).toEqual([withSeries, without]);
    expect(result[1]).not.toHaveProperty("seriesId");
  });

  it("never adds a listed book that is not saved, nor reorders the list", () => {
    const books = [book("b3"), book("b1"), book("b2")];
    const series = new Map(
      ["b1", "b2", "b9"].map((id) => [id, SERIES] as const),
    );
    expect(applyBookSeries(books, series).map((b) => b.bookId)).toEqual([
      "b3",
      "b1",
      "b2",
    ]);
  });

  it("returns the same list when no series could be read", () => {
    const books = [book("b1", SERIES)];
    expect(applyBookSeries(books, undefined)).toBe(books);
  });

  it("does not modify the saved books", () => {
    const saved = Object.freeze(book("b1"));
    applyBookSeries([saved], new Map([["b1", SERIES]]));
    expect(saved).not.toHaveProperty("seriesId");
  });
});
