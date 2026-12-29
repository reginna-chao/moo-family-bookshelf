import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { BOOKS_PUT_MAX_BYTES } from "moo-family-bookshelf-shared/api/bookFieldLimits";
import { dropSeriesIfTooLarge } from "moo-family-bookshelf-shared/personal/seriesBodyFit";
import { BoolFlag, type BookEntry } from "@/api/client";
import { jsonBytes, SERIES_KEYS } from "../helpers/largeSeriesList";

/**
 * `shared/src/personal/seriesBodyFit.ts`: optional series fields must never
 * fail a save that fits without them. The measure is UTF-8 bytes of the JSON,
 * as the Worker's body limit counts, so the boundary cases use Chinese text.
 */

const SERIES = { seriesId: "s1", seriesTitle: "秘密系列名", seriesOrder: 1 };

function book(bookId: string, extra: Partial<BookEntry> = {}): BookEntry {
  return {
    bookId,
    title: "不該出現在紀錄裡的書名",
    author: "作者",
    isbn: "",
    coverUrl: "",
    readmooUrl: "",
    category: "",
    isShared: BoolFlag.FALSE,
    ...extra,
  };
}

/** A record of exactly `bytes` JSON bytes; books alternate shared / unshared, archived / not. */
function recordOf(bytes: number) {
  const record = {
    schemaVersion: 1,
    futureField: { keep: "me" },
    expectedLastUpdated: "stamp",
    books: [
      book("b1", { isShared: BoolFlag.TRUE, ...SERIES }),
      book("b2", { isArchived: BoolFlag.TRUE }),
      book("b3", { ...SERIES, seriesOrder: 2 }),
    ],
    padding: "",
  };
  record.padding = "x".repeat(bytes - jsonBytes(record));
  expect(jsonBytes(record)).toBe(bytes);
  return record;
}

describe("dropSeriesIfTooLarge", () => {
  let warn: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("returns the record itself, silently, at exactly the cap", () => {
    const record = recordOf(BOOKS_PUT_MAX_BYTES);
    expect(dropSeriesIfTooLarge(record)).toBe(record);
    expect(warn).not.toHaveBeenCalled();
  });

  it("removes only the series fields, from every book, one byte over the cap", () => {
    const record = recordOf(BOOKS_PUT_MAX_BYTES + 1);
    const before = structuredClone(record);

    const sent = dropSeriesIfTooLarge(record);

    for (const sentBook of sent.books) {
      for (const key of SERIES_KEYS) expect(sentBook).not.toHaveProperty(key);
    }
    expect(sent).toEqual({
      ...before,
      books: [
        book("b1", { isShared: BoolFlag.TRUE }),
        book("b2", { isArchived: BoolFlag.TRUE }),
        book("b3"),
      ],
    });
    expect(jsonBytes(sent)).toBeLessThanOrEqual(BOOKS_PUT_MAX_BYTES);
    // The caller's record is left alone.
    expect(record).toEqual(before);
  });

  it("counts UTF-8 bytes, not characters", () => {
    const record = {
      books: [book("b1", SERIES)],
      padding: "書".repeat(Math.ceil(BOOKS_PUT_MAX_BYTES / 3)),
    };
    expect(JSON.stringify(record).length).toBeLessThan(BOOKS_PUT_MAX_BYTES);
    expect(dropSeriesIfTooLarge(record).books).toEqual([book("b1")]);
  });

  it("logs one line that names no book or series", () => {
    dropSeriesIfTooLarge(recordOf(BOOKS_PUT_MAX_BYTES + 1));
    expect(warn).toHaveBeenCalledTimes(1);
    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).toContain("series fields left out");
    expect(logged).not.toContain("書名");
    expect(logged).not.toContain(SERIES.seriesTitle);
  });
});
