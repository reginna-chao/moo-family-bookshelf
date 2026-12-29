/** Who can lend, as both family shelves need it to decide whether to show the borrow button. */

import { BoolFlag } from "../api/types";

/** Map each member's userId to whether they can lend; a missing `canLend` counts as TRUE (backward-compat). */
export function buildMemberCanLendMap(
  members: readonly { userId: string; canLend?: BoolFlag }[],
): Map<string, boolean> {
  return new Map(members.map((m) => [m.userId, m.canLend !== BoolFlag.FALSE]));
}
