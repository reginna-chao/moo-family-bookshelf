import { describe, it, expect } from "vitest";
import type { PublicShelf } from "moo-family-bookshelf-shared/api/types";
import {
  issuesOnReopen,
  NO_ISSUES,
  withDoubt,
  withoutRefusal,
  withReopenResult,
  type PublicShelfIssues,
} from "moo-family-bookshelf-shared/publicShelf/listState";

/** What the public-shelf list remembers about writes (`shared/src/publicShelf/listState.ts`). */

const refusal = (shelfId: string) => ({
  shelfId,
  title: `書單 ${shelfId}`,
  message: "重新開放失敗",
});

const issues: PublicShelfIssues = {
  inDoubt: ["s1", null],
  refusedReopens: [refusal("s1"), refusal("s2")],
  lostEditOf: "甲",
};

describe("withDoubt", () => {
  it.each([
    { name: "a shelf", id: "s2", doubted: true, expected: ["s1", null, "s2"] },
    {
      name: "a shelf again, once",
      id: "s1",
      doubted: true,
      expected: [null, "s1"],
    },
    {
      name: "a creation again, once",
      id: null,
      doubted: true,
      expected: ["s1", null],
    },
    { name: "a settled shelf", id: "s1", doubted: false, expected: [null] },
    { name: "a settled creation", id: null, doubted: false, expected: ["s1"] },
    {
      name: "a shelf that was not in doubt",
      id: "s9",
      doubted: false,
      expected: ["s1", null],
    },
  ])("holds $expected after $name", ({ id, doubted, expected }) => {
    expect(withDoubt(issues, id, doubted)).toEqual({
      ...issues,
      inDoubt: expected,
    });
  });

  it("changes a copy, never the shared empty state", () => {
    withDoubt(NO_ISSUES, "s1", true);

    expect(NO_ISSUES).toEqual({
      inDoubt: [],
      refusedReopens: [],
      lostEditOf: null,
    });
  });
});

describe("withoutRefusal", () => {
  it.each([
    { id: "s1", left: ["s2"] },
    { id: "s9", left: ["s1", "s2"] },
    { id: null, left: ["s1", "s2"] },
  ])("leaves the refusals of $left after forgetting $id", ({ id, left }) => {
    expect(withoutRefusal(issues, id)).toEqual({
      ...issues,
      refusedReopens: left.map(refusal),
    });
  });
});

describe("issuesOnReopen", () => {
  const listed = (...shelfIds: string[]): PublicShelf[] =>
    shelfIds.map((shelfId) => ({
      shelfId,
      shareToken: `tok-${shelfId}`,
      title: `書單 ${shelfId}`,
      expiresDays: 7,
      createdAt: 0,
      expiresAt: 1,
      selectionMode: "all-shared",
    }));

  it.each([
    {
      name: "the pressed card's own refusal",
      pressed: "s1",
      shelves: listed("s1", "s2"),
      left: ["s2"],
    },
    {
      name: "the refusal of a shelf that is not listed any more",
      pressed: "s3",
      shelves: listed("s1", "s3"),
      left: ["s1"],
    },
    {
      name: "no refusal of another listed card",
      pressed: "s3",
      shelves: listed("s1", "s2", "s3"),
      left: ["s1", "s2"],
    },
  ])(
    "drops $name, and every doubt and lost edit",
    ({ pressed, shelves, left }) => {
      expect(issuesOnReopen(issues, pressed, shelves)).toEqual({
        inDoubt: [],
        refusedReopens: left.map(refusal),
        lostEditOf: null,
      });
    },
  );
});

describe("withReopenResult", () => {
  const LATER = "請稍後再試";

  it.each([
    {
      name: "adds a first refusal",
      result: refusal("s3"),
      expected: [refusal("s1"), refusal("s2"), refusal("s3")],
    },
    {
      name: "replaces the earlier refusal of the same shelf",
      result: { ...refusal("s1"), message: LATER },
      expected: [refusal("s2"), { ...refusal("s1"), message: LATER }],
    },
    {
      name: "forgets it once a reopening was not refused",
      result: { ...refusal("s1"), message: "" },
      expected: [refusal("s2")],
    },
    {
      name: "adds nothing for a shelf that never was refused",
      result: { ...refusal("s3"), message: "" },
      expected: [refusal("s1"), refusal("s2")],
    },
  ])("$name, and keeps the rest", ({ result, expected }) => {
    expect(withReopenResult(issues, result)).toEqual({
      ...issues,
      refusedReopens: expected,
    });
  });
});
