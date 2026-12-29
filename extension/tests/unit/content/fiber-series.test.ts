import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  ATTR_BOOK_SERIES,
  publishBookSeries,
  readBookSeries,
} from "@/content/fiber-series";
import {
  SERIES_ID_MAX_LENGTH,
  SERIES_ORDER_MAX,
  SERIES_TITLE_MAX_LENGTH,
} from "moo-family-bookshelf-shared/api/bookSeries";

/**
 * Series hand-off between the main-world bridge and the content script
 * (`src/content/fiber-series.ts`). The empty attribute on `<html>` is the
 * request; the bridge answers in the same attribute and the reader removes it.
 *
 * Readmoo lists a series' books newest first and includes volumes the account
 * does not own, so a book's order is `length - index` and only owned ids are
 * published. The attribute sits on a page-writable node, so the reader treats
 * every value as hostile: a bad entry is skipped, never thrown on.
 */

const A = "210000000000001";
const B = "210000000000002";
const C = "210000000000003";

const root = document.documentElement;

/** One `installmentStack` item of a series; `bookIds` newest first, as Readmoo holds them. */
function seriesItem(id: unknown, title: unknown, bookIds: unknown[]) {
  return {
    installmentId: id,
    installment: {
      type: "installments",
      id,
      attributes: { title, description: "", is_finale: false, total: 9 },
      relationships: {
        books: { data: bookIds.map((b) => ({ type: "books", id: b })) },
      },
    },
  };
}

/** Ask, answer and read, as one library scrape does. */
function roundTrip(stack: unknown, owned: string[]) {
  root.setAttribute(ATTR_BOOK_SERIES, "");
  publishBookSeries({ installmentStack: stack }, owned);
  return Object.fromEntries(readBookSeries());
}

beforeEach(() => root.removeAttribute(ATTR_BOOK_SERIES));
afterEach(() => root.removeAttribute(ATTR_BOOK_SERIES));

describe("publishBookSeries → readBookSeries", () => {
  it("counts the order from the oldest volume and leaves out volumes the account does not own", () => {
    expect(roundTrip([seriesItem("s1", "系列一", [C, B, A])], [A, C])).toEqual({
      [A]: { seriesId: "s1", seriesTitle: "系列一", seriesOrder: 1 },
      [C]: { seriesId: "s1", seriesTitle: "系列一", seriesOrder: 3 },
    });
  });

  it("never writes an unowned volume's id onto the page", () => {
    root.setAttribute(ATTR_BOOK_SERIES, "");
    publishBookSeries(
      { installmentStack: [seriesItem("s1", "系列一", [C, B, A])] },
      [A, C],
    );
    const raw = root.getAttribute(ATTR_BOOK_SERIES);
    expect(raw).toContain(A);
    expect(raw).not.toContain(B);
  });

  it("accepts numeric series and book ids", () => {
    expect(roundTrip([seriesItem(77, "系列", [Number(A)])], [A])).toEqual({
      [A]: { seriesId: "77", seriesTitle: "系列", seriesOrder: 1 },
    });
  });

  it("skips items that are not a readable series and keeps the rest", () => {
    const stack = [
      null,
      undefined,
      "text",
      { book: { id: B } },
      { installmentId: "s2" },
      { installmentId: "s3", installment: { attributes: { title: "無書" } } },
      seriesItem("s4", undefined, [B]),
      seriesItem({ id: "s5" }, "物件編號", [B]),
      seriesItem("s1", "系列一", [null, { nested: 1 }, A]),
    ];
    expect(roundTrip(stack, [A, B])).toEqual({
      [A]: { seriesId: "s1", seriesTitle: "系列一", seriesOrder: 1 },
    });
  });

  it("takes the first item of a repeated series id, and the first series of a book listed twice", () => {
    const stack = [
      seriesItem("s1", "先", [A]),
      seriesItem("s1", "後", [B, A]),
      seriesItem("s2", "另一系列", [A, C]),
    ];
    expect(roundTrip(stack, [A, B, C])).toEqual({
      [A]: { seriesId: "s1", seriesTitle: "先", seriesOrder: 1 },
      [C]: { seriesId: "s2", seriesTitle: "另一系列", seriesOrder: 1 },
    });
  });

  it("publishes an empty list when no owned book is in a series", () => {
    root.setAttribute(ATTR_BOOK_SERIES, "");
    publishBookSeries({ installmentStack: [seriesItem("s1", "系列", [B])] }, [
      A,
    ]);
    expect(root.getAttribute(ATTR_BOOK_SERIES)).toBe("[]");
    expect(readBookSeries().size).toBe(0);
  });
});

describe("publishBookSeries", () => {
  it("writes nothing when the content script did not ask", () => {
    const host = { installmentStack: [seriesItem("s1", "系列一", [A])] };

    publishBookSeries(host, [A]);
    expect(root.hasAttribute(ATTR_BOOK_SERIES)).toBe(false);

    // Positive companion: the same host does publish once asked.
    root.setAttribute(ATTR_BOOK_SERIES, "");
    publishBookSeries(host, [A]);
    expect(root.getAttribute(ATTR_BOOK_SERIES)).toContain(A);
  });

  const throwingHost = {
    get installmentStack(): never {
      throw new Error("hostile host");
    },
  };
  const throwingItem = {
    get installmentId(): never {
      throw new Error("hostile item");
    },
  };
  const stack = [seriesItem("s1", "系列一", [A])];
  it.each<{
    name: string;
    host: Record<string, unknown> | null;
    owned: string[] | null;
  }>([
    { name: "there is no host", host: null, owned: [A] },
    {
      name: "the library ids are unknown",
      host: { installmentStack: stack },
      owned: null,
    },
    { name: "the host has no installmentStack", host: {}, owned: [A] },
    {
      name: "installmentStack is array-like only",
      host: { installmentStack: { length: 1, 0: stack[0] } },
      owned: [A],
    },
    { name: "reading the host throws", host: throwingHost, owned: [A] },
    {
      name: "reading an item throws",
      host: { installmentStack: [stack[0], throwingItem] },
      owned: [A],
    },
  ])("removes the attribute without throwing when $name", ({ host, owned }) => {
    root.setAttribute(ATTR_BOOK_SERIES, "");
    expect(() => publishBookSeries(host, owned)).not.toThrow();
    expect(root.hasAttribute(ATTR_BOOK_SERIES)).toBe(false);
  });
});

describe("readBookSeries", () => {
  const GOOD = ["s1", "系列一", [[A, 1]]];
  const GOOD_SERIES = {
    [A]: { seriesId: "s1", seriesTitle: "系列一", seriesOrder: 1 },
  };

  it("removes the attribute, so a value is read once", () => {
    root.setAttribute(ATTR_BOOK_SERIES, JSON.stringify([GOOD]));

    expect(Object.fromEntries(readBookSeries())).toEqual(GOOD_SERIES);
    expect(root.hasAttribute(ATTR_BOOK_SERIES)).toBe(false);
    expect(readBookSeries().size).toBe(0);
  });

  it.each([
    { name: "an unanswered request", raw: "" },
    { name: "broken JSON", raw: '[["s1","系列一",[["' },
    { name: "null", raw: "null" },
    { name: "a number", raw: "5" },
    { name: "an object", raw: '{"length":1,"0":[]}' },
    { name: "a string", raw: '"[]"' },
  ])("is empty for $name, and still removes the attribute", ({ raw }) => {
    root.setAttribute(ATTR_BOOK_SERIES, raw);
    expect(readBookSeries().size).toBe(0);
    expect(root.hasAttribute(ATTR_BOOK_SERIES)).toBe(false);
  });

  it.each<{ name: string; row: unknown }>([
    { name: "a null row", row: null },
    { name: "an object row", row: { 0: "s", 1: "t", 2: [[B, 1]] } },
    { name: "a row without books", row: ["s", "t"] },
    { name: "books that are not an array", row: ["s", "t", B] },
    { name: "a null book entry", row: ["s", "t", [null]] },
    { name: "a book entry that is not a pair", row: ["s", "t", [B]] },
    { name: "a short internal book id", row: ["s", "t", [["18548672", 1]]] },
    { name: "a numeric book id", row: ["s", "t", [[Number(B), 1]]] },
    { name: "an id with markup", row: ["s", "t", [[`${B}<img>`, 1]]] },
    { name: "a __proto__ book id", row: ["s", "t", [["__proto__", 1]]] },
    { name: "a non-string series id", row: [7, "t", [[B, 1]]] },
    { name: "a blank series id", row: [" ", "t", [[B, 1]]] },
    {
      name: "an over-long series id",
      row: ["s".repeat(SERIES_ID_MAX_LENGTH + 1), "t", [[B, 1]]],
    },
    { name: "an object title", row: ["s", { toString: "x" }, [[B, 1]]] },
    {
      name: "an over-long title",
      row: ["s", "t".repeat(SERIES_TITLE_MAX_LENGTH + 1), [[B, 1]]],
    },
    { name: "a string order", row: ["s", "t", [[B, "1"]]] },
    { name: "order 0", row: ["s", "t", [[B, 0]]] },
    { name: "a fractional order", row: ["s", "t", [[B, 1.5]]] },
    {
      name: "an order over the cap",
      row: ["s", "t", [[B, SERIES_ORDER_MAX + 1]]],
    },
  ])("skips $name and keeps the valid row after it", ({ row }) => {
    root.setAttribute(ATTR_BOOK_SERIES, JSON.stringify([row, GOOD]));
    expect(Object.fromEntries(readBookSeries())).toEqual(GOOD_SERIES);
  });
});
