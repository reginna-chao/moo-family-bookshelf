import { describe, expect, it } from "vitest";
import {
  ACCESS_CODE_ALPHABET,
  formatAccessCode,
  normalizeAccessCode,
  shelfShareText,
} from "moo-family-bookshelf-shared/publicShelf/accessCode";

/**
 * The access code of a public shelf (`shared/src/publicShelf/accessCode.ts`): what a visitor may type
 * for `K7MP3XQT`, and how the code is written out.
 *
 * A code is passed on by hand or in a chat message, so spacing, case, full-width letters and the label
 * in front of it are tidied away. What is left must be a whole code: a wrong one costs the visitor one
 * of a few tries per minute on the server, so anything else is refused on the page.
 */

describe("normalizeAccessCode", () => {
  it.each([
    { name: "the stored form", input: "K7MP3XQT" },
    { name: "the displayed form", input: "K7MP-3XQT" },
    { name: "lower case", input: "k7mp-3xqt" },
    { name: "spaces around and inside", input: "  K7MP 3XQT\n" },
    {
      name: "full-width letters, digits and hyphen",
      input: "Ｋ７ＭＰ－３ＸＱＴ",
    },
    { name: "the label it is copied with", input: "密碼：K7MP-3XQT" },
    { name: "Chinese words around it", input: "請輸入「K7MP-3XQT」喔" },
  ])("reads $name", ({ input }) => {
    expect(normalizeAccessCode(input)).toBe("K7MP3XQT");
  });

  it.each([
    { name: "nothing", input: "" },
    { name: "only the label", input: "密碼：" },
    { name: "seven characters", input: "K7MP3XQ" },
    { name: "nine characters", input: "K7MP3XQTA" },
    { name: "a link", input: "https://pwa.example/public/K7MP3XQT" },
    ...["0", "1", "I", "L", "O"].map((letter) => ({
      name: `the letter ${letter}, which no code uses`,
      input: `K7MP3XQ${letter}`,
    })),
    { name: "undefined", input: undefined },
    { name: "null", input: null },
    { name: "a number", input: 23456789 },
    { name: "a list", input: ["K7MP3XQT"] },
  ])("refuses $name", ({ input }) => {
    expect(normalizeAccessCode(input)).toBeNull();
  });

  it("accepts every character a code can hold", () => {
    for (const character of ACCESS_CODE_ALPHABET) {
      const code = character.repeat(8);
      expect(normalizeAccessCode(code)).toBe(code);
    }
  });
});

describe("formatAccessCode", () => {
  it("splits the code in the middle, and reads back as the same code", () => {
    expect(formatAccessCode("K7MP3XQT")).toBe("K7MP-3XQT");
    expect(normalizeAccessCode(formatAccessCode("K7MP3XQT"))).toBe("K7MP3XQT");
  });
});

describe("shelfShareText", () => {
  const link = "https://pwa.example/public/tok-abc";

  it("writes a message with the title, the link and the code on lines of their own", () => {
    expect(
      shelfShareText({ title: "想推薦的書", link, accessCode: "K7MP3XQT" }),
    ).toBe(
      "用「墨家書櫃」分享我的書單給你！\n\n書單：想推薦的書\nhttps://pwa.example/public/tok-abc\n密碼：K7MP-3XQT\n\n點開連結，輸入密碼就能看到書單。",
    );
  });

  // An unreadable code opens for nobody, so the message must not promise one.
  it.each([
    { name: "no code", accessCode: undefined },
    { name: "an unreadable one", accessCode: "" },
  ])("writes the bare link of a shelf with $name", ({ accessCode }) => {
    expect(shelfShareText({ title: "想推薦的書", link, accessCode })).toBe(
      link,
    );
  });
});
