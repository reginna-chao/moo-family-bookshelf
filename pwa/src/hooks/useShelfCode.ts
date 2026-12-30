import { useEffect, useState } from "react";
import type { PublicShelfEditor } from "moo-family-bookshelf-shared/publicShelf/editor";
import { BoolFlag } from "@/api/client";
// Twin: extension/src/dialog/useShelfCode.ts — keep identical; parity-tested (.claude/rules/frontend.md → Extension ↔ PWA twins).

export interface ShelfCode {
  /** The shelf should have an access code and no longer has one, so its link opens for anyone. */
  lost: boolean;
  /** Switch the code on or off. */
  change: (enabled: BoolFlag) => Promise<void>;
}

/**
 * Remembers whether one shelf should have an access code. Another device saving
 * from an old list can remove it, and then the reply to any write here (a title,
 * the picks, a reset) brings the shelf back without it. Kept by the edit screen,
 * not by the switch, so that opening the book picker forgets nothing.
 */
export function useShelfCode(
  accessCode: string | undefined,
  saveAction: PublicShelfEditor["saveAction"],
): ShelfCode {
  const [expected, setExpected] = useState(accessCode !== undefined);

  // Also when the reply that set the code was lost. Not run by switching off: the code only goes away.
  useEffect(() => {
    if (accessCode !== undefined) setExpected(true);
  }, [accessCode]);

  const change = async (enabled: BoolFlag) => {
    const switchingOn = enabled === BoolFlag.TRUE;
    // Before sending: the reply removes the code, and that must not look like a loss in any render.
    if (!switchingOn) setExpected(false);
    const saved = await saveAction({ accessCodeEnabled: enabled });
    if (switchingOn && saved) setExpected(true);
    if (!switchingOn && !saved) setExpected(expected);
  };

  return { lost: expected && accessCode === undefined, change };
}
