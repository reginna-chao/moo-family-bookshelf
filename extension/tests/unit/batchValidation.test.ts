import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { sanitizeBorrowBatchResult } from "moo-family-bookshelf-shared/borrow/batchValidation";
import { BorrowStatus } from "moo-family-bookshelf-shared/borrow/types";

/**
 * Structure check of a batch-borrow reply. The server is user-configurable, so the reply may be anything:
 * it must never throw, and only the declared fields may come through. The elements of `created` are checked
 * by `sanitizeBorrowRequests`, whose own rules are pinned in `api/borrow-client.test.ts`.
 *
 * Only `JSON.parse` can give an object an OWN "__proto__" key, so the hostile fixtures are parsed.
 */

const PREFIX = "[borrowBatchValidation]";

const REQUEST = {
  requestId: "req-1",
  familyId: "fam-1",
  borrowerId: "user-1",
  borrowerName: "我",
  ownerId: "user-2",
  bookId: "b1",
  bookTitle: "書一",
  bookAuthor: "作者",
  bookCoverUrl: "",
  status: BorrowStatus.PENDING,
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
};
const REJECTION = {
  bookId: "b2",
  ownerId: "user-2",
  code: "DUPLICATE_REQUEST",
};
const EMPTY = { created: [], rejected: [] };

describe("sanitizeBorrowBatchResult", () => {
  let warn: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });

  afterEach(() => {
    warn.mockRestore();
  });

  const ownWarnings = (): string[] =>
    warn.mock.calls
      .map((call: unknown[]) => String(call[0]))
      .filter((line: string) => line.startsWith(PREFIX));

  it("passes a well-formed reply through without a warning", () => {
    const reply = { created: [REQUEST], rejected: [REJECTION] };

    expect(sanitizeBorrowBatchResult(reply)).toEqual(reply);
    expect(warn).not.toHaveBeenCalled();
  });

  it.each([
    { name: "null", reply: null },
    { name: "undefined", reply: undefined },
    { name: "a string", reply: "ok" },
    { name: "an array", reply: [REQUEST] },
  ])("treats $name as nothing created and nothing rejected", ({ reply }) => {
    expect(sanitizeBorrowBatchResult(reply)).toEqual(EMPTY);
    expect(ownWarnings()).toHaveLength(1);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it.each([
    { name: "missing", rejected: undefined },
    { name: "an object", rejected: { 0: REJECTION } },
  ])("keeps the created requests when rejected is $name", ({ rejected }) => {
    expect(sanitizeBorrowBatchResult({ created: [REQUEST], rejected })).toEqual(
      { created: [REQUEST], rejected: [] },
    );
    expect(ownWarnings()).toHaveLength(1);
  });

  it("keeps the rejections when created is not a list", () => {
    expect(
      sanitizeBorrowBatchResult({ created: "x", rejected: [REJECTION] }),
    ).toEqual({ created: [], rejected: [REJECTION] });
  });

  it("drops the rejections without a usable code, warning once for all of them", () => {
    const rejected = [
      null,
      "DUPLICATE_REQUEST",
      [REJECTION],
      { bookId: "b3", ownerId: "user-2" },
      { ...REJECTION, code: "" },
      { ...REJECTION, code: 409 },
      REJECTION,
    ];

    expect(
      sanitizeBorrowBatchResult({ created: [], rejected }).rejected,
    ).toEqual([REJECTION]);
    expect(ownWarnings()).toEqual([
      `${PREFIX} dropped 6 malformed rejection(s)`,
    ]);
  });

  it("blanks an id of the wrong type instead of dropping the rejection", () => {
    const rejected = [{ bookId: 1, ownerId: null, code: "INVALID_OWNER" }];

    expect(
      sanitizeBorrowBatchResult({ created: [], rejected }).rejected,
    ).toEqual([{ bookId: "", ownerId: "", code: "INVALID_OWNER" }]);
    expect(warn).not.toHaveBeenCalled();
  });

  it("lets no undeclared field through, own __proto__ included", () => {
    const reply: unknown = JSON.parse(
      `{"created":[],"rejected":[{"bookId":"b2","ownerId":"user-2","code":"DUPLICATE_REQUEST",` +
        `"message":"<img src=x>","__proto__":{"polluted":true}}],"extra":1,"__proto__":{"polluted":true}}`,
    );

    const result = sanitizeBorrowBatchResult(reply);

    expect(Object.keys(result)).toEqual(["created", "rejected"]);
    expect(Object.keys(result.rejected[0])).toEqual([
      "bookId",
      "ownerId",
      "code",
    ]);
    expect(result).not.toHaveProperty("polluted");
    expect(result.rejected[0]).not.toHaveProperty("polluted");
  });
});
