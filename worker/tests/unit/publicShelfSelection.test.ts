/**
 * `services/publicShelfSelection.ts` — the pure rules behind `selectionMode` +
 * `bookIds` on POST / PUT public-shelf. One row per line of the contract table
 * (docs/architecture.md → 個人公開書櫃 API); what the routes answer for each row,
 * and in which order, is in `worker/tests/integration/publicShelfSelection.test.ts`.
 *
 * A refused body must be refused outright: dropping a stray `bookIds` or reading
 * an unknown mode as `all-shared` would publish books the owner never picked.
 */
import { describe, it, expect } from "vitest";
import {
  applyShelfSelection,
  parseShelfSelection,
} from "../../src/services/publicShelfSelection";
import type { PublicShelf, PublicShelfSelection } from "../../src/kv/schema";
import { MAX_BOOK_ID_LENGTH } from "moo-family-bookshelf-shared/api/bookId";
import { MAX_SHELF_BOOK_IDS } from "moo-family-bookshelf-shared/publicShelf/shelfList";

const ids = (count: number) => Array.from({ length: count }, (_, i) => `b${i}`);
const LONGEST_ID = "9".repeat(MAX_BOOK_ID_LENGTH);

describe("parseShelfSelection", () => {
  it("works with the limits the contract states", () => {
    expect([MAX_SHELF_BOOK_IDS, MAX_BOOK_ID_LENGTH]).toEqual([1000, 32]);
  });

  const ACCEPTED: {
    label: string;
    body: Record<string, unknown>;
    selection: PublicShelfSelection | null;
  }[] = [
    { label: "neither field", body: {}, selection: null },
    {
      label: "both fields undefined, beside other fields",
      body: { title: "書單", selectionMode: undefined, bookIds: undefined },
      selection: null,
    },
    {
      label: "all-shared alone",
      body: { selectionMode: "all-shared" },
      selection: { selectionMode: "all-shared" },
    },
    {
      label: "explicit with one id",
      body: { selectionMode: "explicit", bookIds: ["b1"] },
      selection: { selectionMode: "explicit", bookIds: ["b1"] },
    },
    {
      label: "explicit with repeated ids, deduplicated in first-seen order",
      body: { selectionMode: "explicit", bookIds: ["b2", "b1", "b2", "b1"] },
      selection: { selectionMode: "explicit", bookIds: ["b2", "b1"] },
    },
    {
      label: "explicit with exactly 1000 ids",
      body: { selectionMode: "explicit", bookIds: ids(1000) },
      selection: { selectionMode: "explicit", bookIds: ids(1000) },
    },
    {
      label: "explicit with a 32-character id",
      body: { selectionMode: "explicit", bookIds: [LONGEST_ID] },
      selection: { selectionMode: "explicit", bookIds: [LONGEST_ID] },
    },
  ];

  it.each(ACCEPTED)("accepts $label", ({ body, selection }) => {
    expect(parseShelfSelection(body)).toEqual({ ok: true, selection });
  });

  const REFUSED: { label: string; body: Record<string, unknown> }[] = [
    { label: "bookIds without a mode", body: { bookIds: ["b1"] } },
    { label: "null bookIds without a mode", body: { bookIds: null } },
    {
      label: "all-shared with bookIds",
      body: { selectionMode: "all-shared", bookIds: ["b1"] },
    },
    {
      label: "all-shared with an empty bookIds",
      body: { selectionMode: "all-shared", bookIds: [] },
    },
    {
      label: "all-shared with null bookIds",
      body: { selectionMode: "all-shared", bookIds: null },
    },
    {
      label: "explicit without bookIds",
      body: { selectionMode: "explicit" },
    },
    {
      label: "explicit with null bookIds",
      body: { selectionMode: "explicit", bookIds: null },
    },
    {
      label: "explicit with an empty list",
      body: { selectionMode: "explicit", bookIds: [] },
    },
    {
      label: "explicit with 1001 ids",
      body: { selectionMode: "explicit", bookIds: ids(1001) },
    },
    {
      label: "explicit with 1001 entries that dedupe to one (counted first)",
      body: {
        selectionMode: "explicit",
        bookIds: Array.from({ length: 1001 }, () => "b1"),
      },
    },
    {
      label: "explicit with a string",
      body: { selectionMode: "explicit", bookIds: "b1" },
    },
    {
      label: "explicit with an array-like object",
      body: { selectionMode: "explicit", bookIds: { 0: "b1", length: 1 } },
    },
    {
      label: "explicit with an empty id",
      body: { selectionMode: "explicit", bookIds: ["b1", ""] },
    },
    {
      label: "explicit with a 33-character id",
      body: { selectionMode: "explicit", bookIds: [`${LONGEST_ID}9`] },
    },
    {
      label: "explicit with a numeric id",
      body: { selectionMode: "explicit", bookIds: ["b1", 2] },
    },
    { label: "an unknown mode", body: { selectionMode: "by-category" } },
    {
      label: "an unknown mode with bookIds",
      body: { selectionMode: "by-category", bookIds: ["b1"] },
    },
    { label: "a null mode", body: { selectionMode: null } },
    { label: "a numeric mode", body: { selectionMode: 1 } },
    { label: "a differently cased mode", body: { selectionMode: "Explicit" } },
  ];

  it.each(REFUSED)("refuses $label", ({ body }) => {
    expect(parseShelfSelection(body)).toEqual({ ok: false });
  });
});

describe("applyShelfSelection", () => {
  const SHELF: PublicShelf = {
    shelfId: "shelf-1",
    shareToken: "a".repeat(32),
    title: "書單",
    expiresDays: 30,
    createdAt: 1,
    expiresAt: 2,
    selectionMode: "all-shared",
  };
  const PICKED: PublicShelf = {
    ...SHELF,
    selectionMode: "explicit",
    bookIds: ["b1"],
  };

  it("turns an all-shared shelf into an explicit one, other fields kept", () => {
    expect(
      applyShelfSelection(SHELF, {
        selectionMode: "explicit",
        bookIds: ["b1"],
      }),
    ).toStrictEqual(PICKED);
  });

  it("replaces the picks of an explicit shelf", () => {
    const next = applyShelfSelection(PICKED, {
      selectionMode: "explicit",
      bookIds: ["b2", "b3"],
    });

    expect(next.bookIds).toEqual(["b2", "b3"]);
  });

  it("removes the bookIds field when switching to all-shared", () => {
    const next = applyShelfSelection(PICKED, { selectionMode: "all-shared" });

    // toStrictEqual: a leftover `bookIds: undefined` would fail too.
    expect(next).toStrictEqual(SHELF);
  });

  it("leaves the stored shelf untouched", () => {
    applyShelfSelection(PICKED, { selectionMode: "all-shared" });

    expect(PICKED.bookIds).toEqual(["b1"]);
    expect(PICKED.selectionMode).toBe("explicit");
  });
});
