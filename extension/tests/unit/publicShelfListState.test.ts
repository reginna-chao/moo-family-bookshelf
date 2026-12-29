import { describe, it, expect } from "vitest";
import {
  NO_ISSUES,
  withDoubt,
  withoutRefusal,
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
