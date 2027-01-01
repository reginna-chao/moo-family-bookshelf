import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";
import React from "react";
import {
  BATCH_SKIP_REASON_TEXT,
  BORROW_BATCH_UNSUPPORTED_TEXT,
} from "moo-family-bookshelf-shared/borrow/batchMessages";
import { buildBorrowFailureText } from "moo-family-bookshelf-shared/borrow/messages";
import type { BatchSkipReason } from "moo-family-bookshelf-shared/familyShelf/batchActions";
import {
  BatchBorrowDialog,
  type BatchBorrowDialogProps,
} from "@/dialog/BatchBorrowDialog";
import type { FamilyShelfBook } from "@/dialog/useFamilyShelfBooks";
import { BoolFlag } from "@/api/client";
import { bookOwner } from "../helpers/bookOwner";

/**
 * The confirm window of a batch borrow: what it lists, what it lets the user press while sending and
 * after a failure, and where the focus waits. It only draws its props; the flow around it is covered in
 * FamilyShelf.multiselect.test.tsx.
 *
 * The two-line title clamp is CSS and cannot be seen here, so only the `title` attribute that carries the
 * full text is asserted.
 *
 * Mirrored by pwa/tests/component/BatchBorrowDialog.test.tsx.
 */

const TO_SEND_HEADING = "將送出申請";
const SEND = "送出申請";
const SENDING = "送出中...";
const COVER = "https://cdn.readmoo.com/cover/1.jpg";

const LOST = {
  text: buildBorrowFailureText("NETWORK_ERROR"),
  unsupported: false,
};
const UNSUPPORTED = { text: BORROW_BATCH_UNSUPPORTED_TEXT, unsupported: true };

function book(
  title: string,
  overrides: Partial<FamilyShelfBook> = {},
): FamilyShelfBook {
  return {
    bookId: `id-${title}`,
    title,
    author: `${title}的作者`,
    isbn: "",
    coverUrl: "",
    readmooUrl: "",
    category: "",
    isShared: BoolFlag.TRUE,
    isUpdated: BoolFlag.FALSE,
    owners: [bookOwner("Alice")],
    ...overrides,
  };
}

const send = (title: string, ownerName: string, coverUrl = "") => ({
  book: book(title, { coverUrl }),
  owner: bookOwner(ownerName),
});
const skip = (title: string, reason: BatchSkipReason) => ({
  book: book(title),
  reason,
});

function renderDialog(overrides: Partial<BatchBorrowDialogProps> = {}) {
  const onConfirm = vi.fn();
  const onClose = vi.fn();
  const element = (extra: Partial<BatchBorrowDialogProps> = {}) => (
    <BatchBorrowDialog
      toSend={[send("書一", "Alice"), send("書二", "Bob")]}
      skipped={[]}
      sending={false}
      error={null}
      onConfirm={onConfirm}
      onClose={onClose}
      {...overrides}
      {...extra}
    />
  );
  const view = render(element());
  const update = (extra: Partial<BatchBorrowDialogProps>) =>
    view.rerender(element(extra));
  return { onConfirm, onClose, update };
}

const dialog = () => screen.getByRole("dialog");
const button = (name: string) => screen.getByRole("button", { name });

describe("BatchBorrowDialog", () => {
  describe("what it lists", () => {
    it("names the count, each book to send with its owner, and each skipped one with its reason", () => {
      renderDialog({
        skipped: [
          skip("我的書", "own"),
          skip("等待中", "pending"),
          skip("不外借", "unavailable"),
        ],
      });

      expect(dialog()).toHaveAccessibleName("申請借閱 2 本");
      expect(dialog()).toHaveAttribute("aria-modal", "true");
      expect(
        screen.getAllByRole("heading").map((el) => el.textContent),
      ).toEqual(["申請借閱 2 本", TO_SEND_HEADING, "不會送出（3 本）"]);

      const [toSend, skipped] = screen.getAllByRole("list").map((list) =>
        within(list)
          .getAllByRole("listitem")
          .map((li) => li.textContent),
      );
      expect(toSend).toEqual(["書一書一的作者Alice", "書二書二的作者Bob"]);
      expect(skipped).toEqual([
        `我的書${BATCH_SKIP_REASON_TEXT.get("own")}`,
        `等待中${BATCH_SKIP_REASON_TEXT.get("pending")}`,
        `不外借${BATCH_SKIP_REASON_TEXT.get("unavailable")}`,
      ]);
    });

    it("leaves the skipped block out when every ticked book is sent", () => {
      renderDialog();
      expect(screen.getByText(TO_SEND_HEADING)).toBeInTheDocument();
      expect(screen.queryByText(/^不會送出/)).not.toBeInTheDocument();
      expect(screen.getAllByRole("list")).toHaveLength(1);
    });

    it.each([
      { name: "one book, nothing skipped", skipped: [], shown: false },
      {
        name: "one book and a skipped one",
        skipped: [skip("我的書", "own")],
        shown: true,
      },
    ])("$name → list heading shown: $shown", ({ skipped, shown }) => {
      renderDialog({ toSend: [send("書一", "Alice")], skipped });

      expect(screen.getByText("書一")).toBeInTheDocument();
      expect(screen.queryAllByText(TO_SEND_HEADING)).toHaveLength(
        shown ? 1 : 0,
      );
    });

    it("keeps the full title of a long book readable in both lists", () => {
      const long = "很長的書名".repeat(30);
      renderDialog({
        toSend: [send(long, "Alice")],
        skipped: [skip(`${long}二`, "own")],
      });

      expect(screen.getByTitle(long)).toHaveTextContent(long);
      expect(screen.getByTitle(`${long}二`)).toHaveTextContent(`${long}二`);
    });

    it("loads a Readmoo cover and never one from another host", () => {
      renderDialog({
        toSend: [
          send("書一", "Alice", COVER),
          send("書二", "Bob", "https://evil.example/x.jpg"),
        ],
      });

      const sources = [...dialog().querySelectorAll("img")].map(
        (img) => img.src,
      );
      expect(sources).toEqual([COVER]);
    });
  });

  describe("closing and confirming", () => {
    it.each([
      { name: "取消", close: () => fireEvent.click(button("取消")) },
      { name: "關閉", close: () => fireEvent.click(button("關閉")) },
      {
        name: "Escape",
        close: () => fireEvent.keyDown(dialog(), { key: "Escape" }),
      },
      {
        name: "a press on the backdrop",
        close: () => fireEvent.click(dialog().parentElement as HTMLElement),
      },
    ])("closes on $name", ({ close }) => {
      const { onClose, onConfirm } = renderDialog();
      close();
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(onConfirm).not.toHaveBeenCalled();
    });

    it("stays open on a press inside it", () => {
      const { onClose } = renderDialog();
      fireEvent.click(screen.getByText("書一"));
      expect(onClose).not.toHaveBeenCalled();
    });

    it("confirms once, with the focus already on the window", () => {
      const { onConfirm } = renderDialog();
      let focused: Element | null = null;
      onConfirm.mockImplementation(() => {
        focused = document.activeElement;
      });
      button(SEND).focus();

      fireEvent.click(button(SEND));

      expect(onConfirm).toHaveBeenCalledTimes(1);
      expect(focused).toBe(dialog());
    });
  });

  describe("while sending", () => {
    it("disables every button and says so on the main one", () => {
      renderDialog({ sending: true });

      expect(
        screen
          .getAllByRole<HTMLButtonElement>("button")
          .map((el) => [
            el.getAttribute("aria-label") ?? el.textContent,
            el.disabled,
          ]),
      ).toEqual([
        ["關閉", true],
        ["取消", true],
        [SENDING, true],
      ]);
    });

    it("ignores Escape and the backdrop, and listens again afterwards", () => {
      const { onClose, update } = renderDialog({ sending: true });

      fireEvent.keyDown(dialog(), { key: "Escape" });
      fireEvent.click(dialog().parentElement as HTMLElement);
      expect(onClose).not.toHaveBeenCalled();

      update({ sending: false });
      fireEvent.keyDown(dialog(), { key: "Escape" });
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it("keeps Tab on the window", () => {
      renderDialog({ sending: true });
      expect(dialog()).toHaveFocus();

      // `false` = default prevented, so the browser would not move the focus.
      expect(fireEvent.keyDown(dialog(), { key: "Tab" })).toBe(false);
      expect(dialog()).toHaveFocus();
    });
  });

  describe("after a failure", () => {
    it("reports it and lets the user try again", () => {
      const { onConfirm } = renderDialog({ error: LOST });

      expect(screen.getByRole("alert")).toHaveTextContent(LOST.text);
      expect(button(SEND)).toBeEnabled();
      fireEvent.click(button(SEND));
      expect(onConfirm).toHaveBeenCalledTimes(1);
    });

    it("lets the user only leave when the server has no batch route", () => {
      renderDialog({ error: UNSUPPORTED });

      expect(screen.getByRole("alert")).toHaveTextContent(UNSUPPORTED.text);
      expect(button(SEND)).toBeDisabled();
      expect(button("取消")).toBeEnabled();
      expect(button("關閉")).toBeEnabled();
    });

    it("shows no alert without an error", () => {
      renderDialog();
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    });

    // The error can reach the window in the render that ends `sending`, or in the one after it.
    it.each([
      { error: LOST, target: SEND, late: false },
      { error: LOST, target: SEND, late: true },
      { error: UNSUPPORTED, target: "取消", late: false },
      { error: UNSUPPORTED, target: "取消", late: true },
    ])(
      "moves the focus to $target ($error.text, error one render late: $late)",
      ({ error, target, late }) => {
        const { update } = renderDialog({ sending: true });
        expect(dialog()).toHaveFocus();

        if (late) update({ sending: false });
        update({ sending: false, error });

        expect(button(target)).toHaveFocus();
      },
    );
  });
});
