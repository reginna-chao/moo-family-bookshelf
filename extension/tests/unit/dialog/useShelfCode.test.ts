import { describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { BoolFlag } from "@/api/client";
import { useShelfCode } from "@/dialog/useShelfCode";

/**
 * useShelfCode: whether one shelf lost an access code its owner did not switch off. `lost` is what tells
 * the owner that the link opens for anyone, so it must neither miss a loss nor accuse the owner's own
 * confirmed switch-off. After one of unknown outcome it may still warn, which is true at that moment.
 *
 * `saveAction` answers `false` for a refusal and for an unknown outcome alike: the server may have
 * carried the change out, and only a later reply (`shelfShows`) tells. The screen around the hook:
 * `PublicShareDialog.accessCode.test.tsx`. Same cases in both apps.
 */

const CODE = "K7MP3XQT";

function setup(accessCode: string | undefined) {
  const answers: ((saved: boolean) => void)[] = [];
  const saveAction = vi.fn(
    () => new Promise<boolean>((resolve) => answers.push(resolve)),
  );
  const { result, rerender } = renderHook(
    ({ code }: { code: string | undefined }) => useShelfCode(code, saveAction),
    { initialProps: { code: accessCode } },
  );
  return {
    saveAction,
    lost: () => result.current.lost,
    /** A reply carried the shelf with this code, or without one. */
    shelfShows: (code: string | undefined) => rerender({ code }),
    press: (enabled: BoolFlag) =>
      act(async () => void result.current.change(enabled)),
    answer: (saved: boolean) =>
      act(async () => answers[answers.length - 1](saved)),
  };
}

describe("useShelfCode", () => {
  it.each([
    { name: "a usable code", code: CODE },
    { name: "an unreadable one", code: "" },
  ])("reports a shelf that had $name as soon as it has none", ({ code }) => {
    const { lost, shelfShows } = setup(code);
    expect(lost()).toBe(false);

    shelfShows(undefined);
    expect(lost()).toBe(true);

    shelfShows(CODE);
    expect(lost()).toBe(false);
  });

  it("reports nothing for a shelf that never had a code", () => {
    const { lost, shelfShows } = setup(undefined);
    shelfShows(undefined);

    expect(lost()).toBe(false);
  });

  it.each([
    { name: "was confirmed", saved: true },
    { name: "had an unknown outcome", saved: false },
  ])(
    "remembers a code once it shows up after a switch-on that $name",
    async ({ saved }) => {
      const { lost, shelfShows, press, answer, saveAction } = setup(undefined);
      await press(BoolFlag.TRUE);
      expect(saveAction).toHaveBeenCalledWith({ accessCodeEnabled: 1 });
      // A confirmed reply carries the code before the answer resolves.
      if (saved) shelfShows(CODE);
      await answer(saved);
      expect(lost()).toBe(false);
      if (!saved) shelfShows(CODE);
      expect(lost()).toBe(false);

      shelfShows(undefined);

      expect(lost()).toBe(true);
    },
  );

  it("reports nothing for a switch-on that never took effect", async () => {
    const { lost, shelfShows, press, answer } = setup(undefined);
    await press(BoolFlag.TRUE);
    await answer(false);
    shelfShows(undefined);

    expect(lost()).toBe(false);
  });

  it("never reports the owner's own confirmed switch-off", async () => {
    const { lost, shelfShows, press, answer, saveAction } = setup(CODE);
    await press(BoolFlag.FALSE);
    expect(saveAction).toHaveBeenCalledWith({ accessCodeEnabled: 0 });
    expect(lost()).toBe(false);
    // The reply takes the code away before the answer resolves.
    shelfShows(undefined);
    expect(lost()).toBe(false);

    await answer(true);

    expect(lost()).toBe(false);
  });
});
