import { createContext, useContext, type RefObject } from "react";
// Twin: extension/src/dialog/ShelfSelectContext.ts — keep identical; parity-tested (.claude/rules/frontend.md → Extension ↔ PWA twins).

/** The 「多選」 switch, handed to the toolbar without passing through the shelf page. */
export interface ShelfSelectControl {
  /** False in the series-card view: nothing there can be ticked. */
  canSelect: boolean;
  /** Already false whenever canSelect is false. */
  selecting: boolean;
  onSelectingToggle: () => void;
  toggleRef: RefObject<HTMLButtonElement | null>;
}

export const ShelfSelectContext = createContext<ShelfSelectControl | null>(
  null,
);

/** null outside FamilyShelfContent: render no toggle. */
export function useShelfSelectControl(): ShelfSelectControl | null {
  return useContext(ShelfSelectContext);
}
