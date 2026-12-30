import { describe, it, expect, afterEach, vi } from "vitest";
import {
  applyAccessCode,
  checkAccessCode,
  generateAccessCode,
  renewAccessCode,
} from "../../src/services/publicShelfAccess";
import { BoolFlag, type PublicShelf } from "../../src/kv/schema";

/**
 * Unit tests for `services/publicShelfAccess.ts`: making, changing and checking
 * the optional access code of a public shelf. End to end, over HTTP and KV:
 * `worker/tests/integration/publicShelfAccessCode.test.ts`.
 *
 * Independent alphabet: `CODE_PATTERN` and `ALPHABET` are written out here
 * instead of imported, so a change to the production constant (a confusable
 * character let back in, a shorter code) fails instead of being followed.
 *
 * Rejection sampling: 256 is not a multiple of 31, so a plain remainder would
 * favour the first 8 characters. The byte source is replaced by a fixed queue,
 * which makes the cut-off (247 kept, 248 drawn again) observable. The queue
 * throws when it runs dry, so a generator that never stops drawing fails too.
 *
 * `UNUSABLE`: the stored list is an unvalidated KV cast. Each value is present
 * but could never be typed, and must close the shelf rather than open it.
 */

const CODE_PATTERN = /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{8}$/;
const ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
const CODE = "K7MP3XQT";

const UNUSABLE: { label: string; stored: unknown }[] = [
  { label: "null", stored: null },
  { label: "an empty string", stored: "" },
  { label: "a number", stored: 23456789 },
  { label: "a boolean", stored: true },
  { label: "an object", stored: {} },
  { label: "an array holding a code", stored: [CODE] },
  { label: "a lower-case code", stored: "k7mp3xqt" },
  { label: "a hyphenated code", stored: "K7MP-3XQT" },
  { label: "a code that is too short", stored: "K7MP3XQ" },
  { label: "a code that is too long", stored: "K7MP3XQTA" },
  { label: "a character outside the alphabet", stored: "K7MP3XQ0" },
];

function makeShelf(extra: Record<string, unknown> = {}): PublicShelf {
  return {
    shelfId: "11111111-1111-4111-8111-111111111111",
    shareToken: "a1".repeat(16),
    title: "書單",
    expiresDays: null,
    createdAt: 1,
    expiresAt: null,
    selectionMode: "all-shared",
    ...extra,
  } as PublicShelf;
}

/** Make `crypto.getRandomValues` hand out exactly these bytes, in order. */
function feedRandomBytes(bytes: number[]): void {
  const queue = [...bytes];
  vi.spyOn(crypto, "getRandomValues").mockImplementation(((
    target: Uint8Array,
  ) => {
    for (let i = 0; i < target.length; i++) {
      const next = queue.shift();
      if (next === undefined) throw new Error("random byte queue is empty");
      target[i] = next;
    }
    return target;
  }) as never);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("generateAccessCode", () => {
  it("makes 8 characters without 0, 1, I, L and O, different each time", () => {
    const codes = Array.from({ length: 300 }, () => generateAccessCode());

    for (const code of codes) expect(code).toMatch(CODE_PATTERN);
    expect(new Set(codes).size).toBe(codes.length);
  });

  it("can produce every character of the alphabet", () => {
    // 31 values and one more, so the queue fills exactly four codes.
    feedRandomBytes([...Array.from({ length: 31 }, (_, i) => i), 0]);

    const made = Array.from({ length: 4 }, () => generateAccessCode()).join("");

    expect(made).toBe(`${ALPHABET}2`);
  });

  it("draws again for every byte from 248 up and keeps 247", () => {
    feedRandomBytes([
      ...[248, 249, 250, 251, 252, 253, 254, 255],
      ...[247, 248, 0, 255, 30, 31, 216, 217],
      ...[1, 2, 3, 4, 5, 6, 7, 8],
    ]);

    // 247, 0, 30, 31, 216, 217, then 1 and 2 of the third draw.
    expect(generateAccessCode()).toBe("Z2Z2Z234");
  });
});

describe("applyAccessCode", () => {
  it("switching on gives a shelf without a code a new one", () => {
    const shelf = makeShelf();

    const next = applyAccessCode(shelf, BoolFlag.TRUE);

    expect(next.accessCode).toMatch(CODE_PATTERN);
    expect(next).toStrictEqual({ ...shelf, accessCode: next.accessCode });
  });

  it("switching on again keeps a usable code", () => {
    const shelf = makeShelf({ accessCode: CODE });

    expect(applyAccessCode(shelf, BoolFlag.TRUE)).toStrictEqual(shelf);
  });

  it.each([
    { label: "with a code", extra: { accessCode: CODE } },
    { label: "without a code", extra: {} },
  ])("switching off a shelf $label leaves no field", ({ extra }) => {
    const next = applyAccessCode(makeShelf(extra), BoolFlag.FALSE);

    expect(next).toStrictEqual(makeShelf());
    expect("accessCode" in next).toBe(false);
  });

  it.each(UNUSABLE)("switching on replaces $label", ({ stored }) => {
    const next = applyAccessCode(
      makeShelf({ accessCode: stored }),
      BoolFlag.TRUE,
    );

    expect(next.accessCode).toMatch(CODE_PATTERN);
  });

  it.each(UNUSABLE)("switching off removes $label", ({ stored }) => {
    const next = applyAccessCode(
      makeShelf({ accessCode: stored }),
      BoolFlag.FALSE,
    );

    expect("accessCode" in next).toBe(false);
  });

  it.each([BoolFlag.TRUE, BoolFlag.FALSE])(
    "does not change the shelf it was given (enabled = %s)",
    (enabled) => {
      const shelf = makeShelf({ accessCode: null });

      applyAccessCode(shelf, enabled);

      expect(shelf).toStrictEqual(makeShelf({ accessCode: null }));
    },
  );
});

describe("renewAccessCode", () => {
  it("gives a shelf with a code another one and changes nothing else", () => {
    const shelf = makeShelf({ accessCode: CODE });

    const next = renewAccessCode(shelf);

    expect(next.accessCode).toMatch(CODE_PATTERN);
    expect(next.accessCode).not.toBe(CODE);
    expect(next).toStrictEqual({ ...shelf, accessCode: next.accessCode });
    expect(shelf.accessCode).toBe(CODE);
  });

  it("returns a shelf without a code as it is", () => {
    const shelf = makeShelf();

    expect(renewAccessCode(shelf)).toBe(shelf);
    expect("accessCode" in shelf).toBe(false);
  });

  it.each(UNUSABLE)("replaces $label with a usable code", ({ stored }) => {
    const next = renewAccessCode(makeShelf({ accessCode: stored }));

    expect(next.accessCode).toMatch(CODE_PATTERN);
  });
});

describe("checkAccessCode", () => {
  it.each([undefined, "", CODE, "anything"])(
    "lets everyone see a shelf without a code (sent: %s)",
    (presented) => {
      expect(checkAccessCode(makeShelf(), presented)).toBe("ok");
      expect(checkAccessCode({ accessCode: undefined }, presented)).toBe("ok");
    },
  );

  it.each([
    { label: "nothing", presented: undefined, verdict: "required" },
    { label: "an empty string", presented: "", verdict: "required" },
    { label: "the code", presented: CODE, verdict: "ok" },
    { label: "lower case", presented: "k7mp3xqt", verdict: "ok" },
    { label: "the shown form", presented: "K7MP-3XQT", verdict: "ok" },
    { label: "lower case, hyphen", presented: "k7mp-3xqt", verdict: "ok" },
    { label: "spaces around it", presented: "  K7MP 3XQT ", verdict: "ok" },
    { label: "full-width text", presented: "Ｋ７ＭＰ３ＸＱＴ", verdict: "ok" },
    { label: "another code", presented: "K7MP3XQU", verdict: "invalid" },
    { label: "the first half", presented: "K7MP", verdict: "invalid" },
    { label: "extra characters", presented: "K7MP3XQTT", verdict: "invalid" },
    { label: "only separators", presented: "----", verdict: "invalid" },
    { label: "Chinese text", presented: "密碼", verdict: "invalid" },
  ])("answers $verdict for $label", ({ presented, verdict }) => {
    expect(checkAccessCode({ accessCode: CODE }, presented)).toBe(verdict);
  });

  it.each(UNUSABLE)("a shelf storing $label opens for nobody", ({ stored }) => {
    const shelf = makeShelf({ accessCode: stored });

    expect(checkAccessCode(shelf, undefined)).toBe("required");
    expect(checkAccessCode(shelf, "")).toBe("required");
    expect(checkAccessCode(shelf, CODE)).toBe("invalid");
    expect(checkAccessCode(shelf, String(stored) || " ")).toBe("invalid");
  });
});
