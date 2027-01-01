import { describe, it, expect, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { render, screen, fireEvent, within } from "@testing-library/react";
import React from "react";
import {
  BATCH_SKIP_REASON_TEXT,
  BORROW_BATCH_UNSUPPORTED_TEXT,
} from "moo-family-bookshelf-shared/borrow/batchMessages";
import { buildBorrowFailureText } from "moo-family-bookshelf-shared/borrow/messages";
import {
  BatchBorrowDialog,
  type BatchBorrowDialogProps,
} from "@/components/BatchBorrowDialog";
import { BoolFlag } from "@/api/client";
import type { BookWithMember } from "@/hooks/useFamilyShelfBooks";
import { bookOwner } from "../helpers/bookOwner";

/**
 * The confirm window of a batch borrow, driven by props: what it lists, what can be pressed while
 * sending or after a failure, and where the focus waits.
 *
 * Cover URL: a cover in the list is another member's server data, so it goes through the same
 * Readmoo-host filter as the shelf's own covers (FamilyBookCard.test.tsx → cover URL whitelist).
 *
 * Mirrors extension/tests/component/BatchBorrowDialog.test.tsx.
 */

const READMOO_COVER = "https://cdn.readmoo.com/cover/x.jpg";

function book(title: string, coverUrl = ""): BookWithMember {
  return {
    bookId: `id-${title}`,
    title,
    author: `${title}的作者`,
    coverUrl,
    readmooUrl: "",
    category: "",
    isUpdated: BoolFlag.FALSE,
    isbn: "",
    isShared: BoolFlag.TRUE,
    owners: [bookOwner("Alice")],
  };
}

const sendTo = (title: string, member: string, coverUrl?: string) => ({
  book: book(title, coverUrl),
  owner: bookOwner(member),
});

const FAILED = {
  text: buildBorrowFailureText("RATE_LIMITED"),
  unsupported: false,
};
const UNSUPPORTED = { text: BORROW_BATCH_UNSUPPORTED_TEXT, unsupported: true };

function renderDialog(overrides: Partial<BatchBorrowDialogProps> = {}) {
  let props: BatchBorrowDialogProps = {
    toSend: [sendTo("書一", "Alice"), sendTo("書二", "Bob")],
    skipped: [],
    sending: false,
    error: null,
    onConfirm: vi.fn(),
    onClose: vi.fn(),
    ...overrides,
  };
  const view = render(<BatchBorrowDialog {...props} />);
  const update = (next: Partial<BatchBorrowDialogProps>) => {
    props = { ...props, ...next };
    view.rerender(<BatchBorrowDialog {...props} />);
  };
  return { ...view, props, update };
}

const dialog = () => screen.getByRole("dialog");
const button = (name: string) => screen.getByRole("button", { name });
const rowOf = (title: string) => {
  const row = screen.getByText(title).closest("li");
  if (!row) throw new Error(`no list row for ${title}`);
  return row;
};
/** Where a real Escape goes: the focused element, bubbling to the window listener. */
const pressEscape = () =>
  fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
const pressBackdrop = () => {
  const backdrop = dialog().parentElement;
  if (!backdrop) throw new Error("no backdrop");
  fireEvent.click(backdrop);
};

describe("BatchBorrowDialog", () => {
  it("lists each book to request with its author and the owner asked", () => {
    renderDialog();

    expect(dialog()).toHaveAccessibleName("申請借閱 2 本");
    expect(
      screen.getByRole("heading", { name: "申請借閱 2 本" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "將送出申請" }),
    ).toBeInTheDocument();
    expect(within(rowOf("書一")).getByText("書一的作者")).toBeInTheDocument();
    expect(within(rowOf("書一")).getByText("Alice")).toBeInTheDocument();
    expect(within(rowOf("書二")).getByText("Bob")).toBeInTheDocument();
    expect(screen.queryByText(/不會送出/)).not.toBeInTheDocument();
  });

  it("lists the books left out, each with its reason", () => {
    renderDialog({
      toSend: [sendTo("書一", "Alice")],
      skipped: [
        { book: book("自己那本"), reason: "own" },
        { book: book("申請過的"), reason: "pending" },
        { book: book("不外借的"), reason: "unavailable" },
      ],
    });

    expect(dialog()).toHaveAccessibleName("申請借閱 1 本");
    expect(
      screen.getByRole("heading", { name: "將送出申請" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "不會送出（3 本）" }),
    ).toBeInTheDocument();
    const reasons = ["自己那本", "申請過的", "不外借的"].map(
      (title) => rowOf(title).textContent,
    );
    expect(reasons).toEqual([
      `自己那本${BATCH_SKIP_REASON_TEXT.get("own")}`,
      `申請過的${BATCH_SKIP_REASON_TEXT.get("pending")}`,
      `不外借的${BATCH_SKIP_REASON_TEXT.get("unavailable")}`,
    ]);
  });

  it("has no list heading when one book is requested and none is left out", () => {
    renderDialog({ toSend: [sendTo("書一", "Alice")] });

    expect(screen.getByText("書一")).toBeInTheDocument();
    expect(
      screen.getAllByRole("heading").map((heading) => heading.textContent),
    ).toEqual(["申請借閱 1 本"]);
  });

  it("keeps the full text of a shortened title reachable in both lists", () => {
    const sent = "很長的書名".repeat(20);
    const left = "另一個很長的書名".repeat(20);
    renderDialog({
      toSend: [sendTo(sent, "Alice")],
      skipped: [{ book: book(left), reason: "own" }],
    });

    expect(screen.getByText(sent)).toHaveAttribute("title", sent);
    expect(screen.getByText(left)).toHaveAttribute("title", left);
  });

  it("loads a cover only from a Readmoo host", () => {
    const { container } = renderDialog({
      toSend: [
        sendTo("書一", "Alice", READMOO_COVER),
        sendTo("書二", "Bob", "https://evil.example/beacon.gif"),
      ],
    });

    const sources = [...container.querySelectorAll("img")].map((i) => i.src);
    expect(sources).toEqual([READMOO_COVER]);
  });

  describe("before sending", () => {
    it("takes the focus, and sends on 送出申請", () => {
      const { props } = renderDialog();
      expect(dialog()).toHaveFocus();

      fireEvent.click(button("送出申請"));

      expect(props.onConfirm).toHaveBeenCalledTimes(1);
      expect(props.onClose).not.toHaveBeenCalled();
    });

    it.each([
      { name: "取消", close: () => fireEvent.click(button("取消")) },
      { name: "關閉", close: () => fireEvent.click(button("關閉")) },
      { name: "Escape", close: pressEscape },
      { name: "a press on the backdrop", close: pressBackdrop },
    ])("closes on $name", ({ close }) => {
      const { props } = renderDialog();

      close();

      expect(props.onClose).toHaveBeenCalledTimes(1);
      expect(props.onConfirm).not.toHaveBeenCalled();
    });

    it("does not close on a press inside the window", () => {
      const { props } = renderDialog();
      fireEvent.click(screen.getByText("書一"));
      expect(props.onClose).not.toHaveBeenCalled();
    });
  });

  describe("while sending", () => {
    it("disables every button and says it is sending", () => {
      renderDialog({ sending: true });

      expect(button("送出中...")).toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: "送出申請" }),
      ).not.toBeInTheDocument();
      const buttons = screen.getAllByRole("button");
      expect(buttons).toHaveLength(3);
      for (const el of buttons) expect(el).toBeDisabled();
    });

    it("cannot be closed by Escape or the backdrop until it is over", () => {
      const { props, update } = renderDialog({ sending: true });

      pressEscape();
      pressBackdrop();
      expect(props.onClose).not.toHaveBeenCalled();

      update({ sending: false });
      pressEscape();
      expect(props.onClose).toHaveBeenCalledTimes(1);
    });

    it("keeps the focus on the window, Tab included", () => {
      const { update } = renderDialog();
      button("送出申請").focus();

      fireEvent.click(button("送出申請"));
      update({ sending: true });
      expect(dialog()).toHaveFocus();

      // jsdom moves nothing on Tab: a cancelled event is what stops a browser.
      const notCancelled = fireEvent.keyDown(dialog(), { key: "Tab" });
      expect(notCancelled).toBe(false);
      expect(dialog()).toHaveFocus();
    });
  });

  describe("after a failure", () => {
    it("shows the error and hands the focus to 送出申請 for another try", () => {
      const { props, update } = renderDialog();
      update({ sending: true });
      update({ sending: false, error: FAILED });

      expect(screen.getByRole("alert")).toHaveTextContent(FAILED.text);
      expect(button("送出申請")).toBeEnabled();
      expect(button("送出申請")).toHaveFocus();
      fireEvent.click(button("送出申請"));
      expect(props.onConfirm).toHaveBeenCalledTimes(1);
    });

    // `sending` ends first and the error arrives a render later, as useBatchBorrowDialog delivers them.
    it.each([
      { name: "together with the end of sending", split: false },
      { name: "a render after the end of sending", split: true },
    ])(
      "offers only a way out when the server takes no batch, the error arriving $name",
      ({ split }) => {
        const { update } = renderDialog();
        update({ sending: true });
        if (split) update({ sending: false });
        update({ sending: false, error: UNSUPPORTED });

        expect(screen.getByRole("alert")).toHaveTextContent(
          BORROW_BATCH_UNSUPPORTED_TEXT,
        );
        expect(button("送出申請")).toBeDisabled();
        expect(button("取消")).toBeEnabled();
        expect(button("取消")).toHaveFocus();
      },
    );
  });

  it("gives the focus back to the element that opened it", () => {
    const opener = document.createElement("button");
    document.body.append(opener);
    try {
      opener.focus();
      const { unmount } = renderDialog();
      expect(opener).not.toHaveFocus();

      unmount();
      expect(opener).toHaveFocus();
    } finally {
      opener.remove();
    }
  });
});
