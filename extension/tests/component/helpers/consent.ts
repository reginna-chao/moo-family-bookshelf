import { fireEvent, screen } from "@testing-library/react";

/** The consent checkbox on the welcome screen. */
export function consentCheckbox(): HTMLElement {
  return screen.getByRole("checkbox", {
    name: "我同意讀取以上資料，並讓家庭成員看到我開放的書",
  });
}

/**
 * Agree on the welcome screen, then press its start button. The button stays
 * disabled until the box is ticked, and its label is 繼續使用 for someone who
 * used the extension before, so both are matched.
 */
export function consentAndStart(): void {
  fireEvent.click(consentCheckbox());
  fireEvent.click(screen.getByRole("button", { name: /^(開始|繼續)使用$/ }));
}
