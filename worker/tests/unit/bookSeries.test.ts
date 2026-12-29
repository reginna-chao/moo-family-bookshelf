/**
 * Unit tests for `shared/src/api/bookSeries.ts`, the rule both the Worker's
 * `PUT /api/user/:id/books` and the clients' response sanitizer apply to a
 * book's `seriesId` / `seriesTitle` / `seriesOrder`: a complete valid set, or
 * none of the three.
 *
 * The caps are written as literals (64 / 200 / 100000), not imported: they are
 * the documented API contract, so changing a constant must turn a case red.
 *
 * What the HTTP routes do with the result is in
 * `worker/tests/integration/bookSeries.test.ts`.
 */
import { describe, it, expect } from "vitest";
import {
  parseBookSeries,
  withoutSeries,
  withValidSeries,
} from "moo-family-bookshelf-shared/api/bookSeries";

const VALID = {
  seriesId: "210439468000900",
  seriesTitle: "測試系列",
  seriesOrder: 3,
};

/** A book's non-series fields, which every helper must leave alone. */
const BOOK = { bookId: "210439468000101", title: "Title", isShared: 1 };

/** `VALID` with one field removed (the key is absent, not `undefined`). */
function without(key: keyof typeof VALID): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(VALID).filter(([name]) => name !== key),
  );
}

/** Every way one field makes the set invalid; each row is otherwise valid. */
const INVALID_SETS: [string, Record<string, unknown>][] = [
  ["an empty seriesId", { ...VALID, seriesId: "" }],
  ["a whitespace-only seriesId", { ...VALID, seriesId: " \t\n" }],
  ["a 65-character seriesId", { ...VALID, seriesId: "1".repeat(65) }],
  ["a numeric seriesId", { ...VALID, seriesId: 210439468000900 }],
  ["a null seriesId", { ...VALID, seriesId: null }],
  ["a missing seriesId", without("seriesId")],
  ["an empty seriesTitle", { ...VALID, seriesTitle: "" }],
  ["a whitespace-only seriesTitle", { ...VALID, seriesTitle: "　 " }],
  ["a 201-character seriesTitle", { ...VALID, seriesTitle: "書".repeat(201) }],
  ["an array seriesTitle", { ...VALID, seriesTitle: ["測試系列"] }],
  ["an object seriesTitle", { ...VALID, seriesTitle: { zh: "測試系列" } }],
  ["a missing seriesTitle", without("seriesTitle")],
  ['the string "1" as seriesOrder', { ...VALID, seriesOrder: "1" }],
  ["a seriesOrder of 0", { ...VALID, seriesOrder: 0 }],
  ["a negative seriesOrder", { ...VALID, seriesOrder: -1 }],
  ["a fractional seriesOrder", { ...VALID, seriesOrder: 1.5 }],
  ["a seriesOrder of 100001", { ...VALID, seriesOrder: 100_001 }],
  ["a NaN seriesOrder", { ...VALID, seriesOrder: NaN }],
  ["an infinite seriesOrder", { ...VALID, seriesOrder: Infinity }],
  ["a boolean seriesOrder", { ...VALID, seriesOrder: true }],
  ["a null seriesOrder", { ...VALID, seriesOrder: null }],
  ["a missing seriesOrder", without("seriesOrder")],
];

describe("parseBookSeries", () => {
  it.each<[string, Record<string, unknown>, Record<string, unknown>]>([
    ["an ordinary set", VALID, VALID],
    [
      "strings with surrounding whitespace, trimmed",
      { ...VALID, seriesId: "  42\n", seriesTitle: "\t測試 系列　" },
      { ...VALID, seriesId: "42", seriesTitle: "測試 系列" },
    ],
    [
      "one-character strings and the lowest order",
      { seriesId: "1", seriesTitle: "書", seriesOrder: 1 },
      { seriesId: "1", seriesTitle: "書", seriesOrder: 1 },
    ],
    [
      "a 64-character seriesId",
      { ...VALID, seriesId: "1".repeat(64) },
      { ...VALID, seriesId: "1".repeat(64) },
    ],
    [
      "a 200-character seriesTitle",
      { ...VALID, seriesTitle: "書".repeat(200) },
      { ...VALID, seriesTitle: "書".repeat(200) },
    ],
    [
      "strings over their caps only because of surrounding whitespace",
      {
        ...VALID,
        seriesId: ` ${"1".repeat(64)} `,
        seriesTitle: ` ${"書".repeat(200)} `,
      },
      { ...VALID, seriesId: "1".repeat(64), seriesTitle: "書".repeat(200) },
    ],
    [
      "a seriesOrder of 100000",
      { ...VALID, seriesOrder: 100_000 },
      { ...VALID, seriesOrder: 100_000 },
    ],
  ])("accepts %s", (_label, input, expected) => {
    expect(parseBookSeries(input)).toEqual(expected);
  });

  it("returns only the three series fields of a whole book", () => {
    expect(parseBookSeries({ ...BOOK, ...VALID })).toEqual(VALID);
  });

  it.each(INVALID_SETS)("returns null for %s", (_label, input) => {
    expect(parseBookSeries(input)).toBeNull();
  });

  it.each<[string, unknown]>([
    ["null", null],
    ["undefined", undefined],
    ["a string", "210439468000900"],
    ["a number", 1],
    ["a boolean", true],
    ["an array", [VALID]],
    ["an empty object", {}],
  ])("returns null for %s instead of throwing", (_label, input) => {
    expect(parseBookSeries(input)).toBeNull();
  });
});

describe("withoutSeries", () => {
  it.each<[string, Record<string, unknown>]>([
    ["a complete set", { ...BOOK, ...VALID }],
    ["a partial set", { ...BOOK, seriesTitle: "測試系列" }],
    ["no series at all", { ...BOOK }],
  ])("returns the other fields only, given %s", (_label, input) => {
    // toStrictEqual: a key left behind as `undefined` must fail too.
    expect(withoutSeries(input)).toStrictEqual(BOOK);
  });

  it("returns a copy and leaves the input untouched", () => {
    const input = { ...BOOK, ...VALID };

    expect(withoutSeries(input)).not.toBe(input);
    expect(input).toStrictEqual({ ...BOOK, ...VALID });
  });
});

describe("withValidSeries", () => {
  it("keeps a complete set, trimmed, next to the other fields", () => {
    expect(
      withValidSeries({ ...BOOK, ...VALID, seriesTitle: " 測試系列 " }),
    ).toStrictEqual({ ...BOOK, ...VALID });
  });

  it.each(INVALID_SETS)("removes all three keys for %s", (_label, series) => {
    expect(withValidSeries({ ...BOOK, ...series })).toStrictEqual(BOOK);
  });

  it("adds no series keys to a book that has none", () => {
    expect(withValidSeries(BOOK)).toStrictEqual(BOOK);
  });

  it.each<[string, Record<string, unknown>]>([
    ["a set it trims", { ...VALID, seriesTitle: " 測試系列 " }],
    ["a set it drops", { ...VALID, seriesOrder: 0 }],
  ])("returns a copy and leaves the input untouched for %s", (_label, s) => {
    const input = { ...BOOK, ...s };

    expect(withValidSeries(input)).not.toBe(input);
    expect(input).toStrictEqual({ ...BOOK, ...s });
  });
});
