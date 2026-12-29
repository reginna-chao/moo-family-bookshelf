import { render, screen } from "@testing-library/react";
import { describe, it, expect } from "vitest";
import React from "react";
import { BorrowFailedNotice } from "@/dialog/BorrowFailedNotice";

/**
 * The failed-borrow banner on its own. A screen reader speaks a role="alert" node when it is inserted,
 * so an identical failure on a new attempt has to arrive as a new DOM node.
 *
 * The same guarantee through the real shelf and a real click is pinned in FamilyShelf.borrow.test.tsx.
 */

const TEXT = "借閱失敗";

describe("BorrowFailedNotice", () => {
  it("renders nothing while there is no failure text", () => {
    const { container } = render(<BorrowFailedNotice text="" attempt={1} />);

    expect(container).toBeEmptyDOMElement();
  });

  it("shows the failure text in an alert", () => {
    render(<BorrowFailedNotice text={TEXT} attempt={1} />);

    expect(screen.getByRole("alert").textContent).toBe(TEXT);
  });

  it("re-mounts the alert when the same text comes from a new attempt", () => {
    const { rerender } = render(<BorrowFailedNotice text={TEXT} attempt={1} />);
    const first = screen.getByRole("alert");

    rerender(<BorrowFailedNotice text={TEXT} attempt={2} />);

    const second = screen.getByRole("alert");
    expect(second).not.toBe(first);
    expect(first).not.toBeInTheDocument();
    expect(second.textContent).toBe(TEXT);
  });

  it("keeps the same alert node when a re-render belongs to the same attempt", () => {
    const { rerender } = render(<BorrowFailedNotice text={TEXT} attempt={1} />);
    const first = screen.getByRole("alert");

    rerender(<BorrowFailedNotice text={TEXT} attempt={1} />);

    expect(screen.getByRole("alert")).toBe(first);
  });

  it("removes the alert once the failure text is cleared", () => {
    const { container, rerender } = render(
      <BorrowFailedNotice text={TEXT} attempt={1} />,
    );
    expect(screen.getByRole("alert")).toBeInTheDocument();

    rerender(<BorrowFailedNotice text="" attempt={1} />);

    expect(container).toBeEmptyDOMElement();
  });
});
