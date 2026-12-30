import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import React from "react";
import { FamilyBookRow } from "@/dialog/FamilyBookRow";
import { BoolFlag } from "@/api/client";
import type { BookWithMember } from "@/dialog/BookCard";
import {
  BORROW_MARK_LABEL,
  type BorrowMark,
} from "moo-family-bookshelf-shared/borrow/marks";
import { bookOwner } from "../helpers/bookOwner";

/**
 * FamilyBookRow: the list-view row, its link attributes, and the two server-supplied URL gates
 * (cover and book link).
 *
 * rel="noopener noreferrer" is asserted as the full string: the two tokens do different jobs, so a
 * substring check stays green after the load-bearing half is deleted — `noopener` severs
 * `window.opener`, `noreferrer` suppresses the Referer header. Production documents the pair as
 * load-bearing (shared/src/config/readmoo.ts → isAllowedBookUrl), and it is the layer that still holds
 * when the URL whitelist is bypassed — which has happened: see the base-sensitivity rows in
 * tests/unit/readmooConfig.test.ts.
 *
 * Book link whitelist: `readmooUrl` on a family book arrives from the SERVER, so a member who bypasses
 * the UI and POSTs a book record can choose it freely. Here the whole ROW is the `<a>`, so a click
 * anywhere on the book follows it — an arbitrary-redirect / phishing lure under a legitimate book
 * title, and the destination learns the viewer's IP and User-Agent once the navigation lands. The
 * referer is NOT leaked only because the render site (extension/src/dialog/FamilyBookRow.tsx) pairs
 * the href with `rel="noopener noreferrer"` — load-bearing, not decoration. Firing takes a click,
 * unlike a cover that loads on render, which lowers the rate but not the severity. Nothing in the
 * browser constrains the destination: the dialog is injected into Readmoo pages, which send no CSP,
 * and `img-src` would say nothing about a navigation anyway (hence a separate defence from the
 * `safeCoverUrl` gate, not a second use of it). `safeBookUrl` (shared/src/safeUrl/safeBookUrl.ts) is
 * the only thing between the stored value and the click. The degradation contract is
 * `href={safeBookUrl(...) || undefined}`: the attribute is OMITTED rather than set to `""`, because an
 * empty `href` resolves to the current document and a click would reload the Readmoo page the dialog
 * lives in; with no `href` the `<a>` has no `link` role and is inert, while layout and content stay
 * untouched. The whitelisted counterpart is pinned by "links to readmooUrl".
 */

function makeBook(overrides: Partial<BookWithMember> = {}): BookWithMember {
  return {
    bookId: "book-1",
    title: "測試書名",
    author: "測試作者",
    isbn: "1234567890",
    coverUrl: "",
    readmooUrl: "https://readmoo.com/book/book-1",
    category: "",
    isShared: BoolFlag.TRUE,
    owners: [bookOwner("Alice")],
    isUpdated: BoolFlag.FALSE,
    ...overrides,
  };
}

describe("FamilyBookRow", () => {
  it("renders title, author, and member name", () => {
    render(<FamilyBookRow book={makeBook()} />);

    expect(screen.getByText("測試書名")).toBeInTheDocument();
    expect(screen.getByText("測試作者")).toBeInTheDocument();
    expect(screen.getByText("Alice")).toBeInTheDocument();
  });

  it.each([{ isMobile: false }, { isMobile: true }])(
    "lists every owner in one badge (isMobile: $isMobile)",
    ({ isMobile }) => {
      render(
        <FamilyBookRow
          book={makeBook({ owners: [bookOwner("小明"), bookOwner("大明")] })}
          isMobile={isMobile}
        />,
      );

      expect(
        screen.getAllByText(/小明|大明/).map((el) => el.textContent),
      ).toEqual(["小明、大明"]);
    },
  );

  it("shows update badge when isUpdated is TRUE", () => {
    render(<FamilyBookRow book={makeBook({ isUpdated: BoolFlag.TRUE })} />);

    expect(screen.getByLabelText("新分享書籍")).toBeInTheDocument();
  });

  it("does not show update badge when isUpdated is FALSE", () => {
    render(<FamilyBookRow book={makeBook({ isUpdated: BoolFlag.FALSE })} />);

    expect(screen.queryByLabelText("新分享書籍")).not.toBeInTheDocument();
  });

  it("shows borrow button when showBorrowButton is true", () => {
    render(<FamilyBookRow book={makeBook()} showBorrowButton />);

    expect(
      screen.getByRole("button", { name: "申請借閱" }),
    ).toBeInTheDocument();
  });

  it("hides borrow button when showBorrowButton is false", () => {
    render(<FamilyBookRow book={makeBook()} showBorrowButton={false} />);

    expect(
      screen.queryByRole("button", { name: "申請借閱" }),
    ).not.toBeInTheDocument();
  });

  it("calls onBorrowClick when borrow button is clicked", () => {
    const onBorrowClick = vi.fn();
    render(
      <FamilyBookRow
        book={makeBook()}
        showBorrowButton
        onBorrowClick={onBorrowClick}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "申請借閱" }));
    expect(onBorrowClick).toHaveBeenCalledTimes(1);
  });

  it("prevents default on borrow button click", () => {
    const onBorrowClick = vi.fn();
    render(
      <FamilyBookRow
        book={makeBook()}
        showBorrowButton
        onBorrowClick={onBorrowClick}
      />,
    );

    const event = new MouseEvent("click", { bubbles: true, cancelable: true });
    const preventDefaultSpy = vi.spyOn(event, "preventDefault");
    screen.getByRole("button", { name: "申請借閱" }).dispatchEvent(event);
    expect(preventDefaultSpy).toHaveBeenCalled();
  });

  it("shows disabled state when borrowRequestPending is true", () => {
    render(
      <FamilyBookRow book={makeBook()} showBorrowButton borrowRequestPending />,
    );

    const button = screen.getByRole("button", { name: "申請中" });
    expect(button).toBeDisabled();
  });

  it("does not call onBorrowClick when borrowRequestPending is true", () => {
    const onBorrowClick = vi.fn();
    render(
      <FamilyBookRow
        book={makeBook()}
        showBorrowButton
        borrowRequestPending
        onBorrowClick={onBorrowClick}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "申請中" }));
    expect(onBorrowClick).not.toHaveBeenCalled();
  });

  it("links to readmooUrl", () => {
    render(<FamilyBookRow book={makeBook()} />);

    const link = screen.getByRole("link");
    expect(link).toHaveAttribute("href", "https://readmoo.com/book/book-1");
    expect(link).toHaveAttribute("target", "_blank");
    // Full string, not `toContain("noopener")`: the two tokens do different jobs and `noreferrer` is
    // load-bearing. See the file header, `rel="noopener noreferrer"` paragraph.
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
  });

  /** Server-supplied cover URLs on a no-CSP Readmoo page: `safeCoverUrl` (shared/src/safeUrl/safeCoverUrl.ts) is all
   *  that stands between a stored tracking beacon and every viewer's IP / UA. */
  describe("cover URL whitelist", () => {
    it("renders the cover image when the URL is on a Readmoo cover host", () => {
      render(
        <FamilyBookRow
          book={makeBook({ coverUrl: "https://cdn.readmoo.com/cover/x.jpg" })}
        />,
      );

      const img = screen.getByAltText("測試書名") as HTMLImageElement;
      expect(img.src).toBe("https://cdn.readmoo.com/cover/x.jpg");
    });

    it("drops a non-Readmoo cover URL and renders the fallback instead", () => {
      const { container } = render(
        <FamilyBookRow
          book={makeBook({ coverUrl: "https://evil.example/beacon.gif" })}
        />,
      );

      expect(container.querySelector("img")).toBeNull();
      expect(screen.queryByAltText("測試書名")).not.toBeInTheDocument();
      expect(container.innerHTML).not.toContain("evil.example");
      expect(
        container.querySelector(".moo-book-row__cover-fallback"),
      ).not.toBeNull();
    });
  });

  /** A server-chosen `readmooUrl` makes the whole row a phishing lure behind a click; `safeBookUrl` is the
   *  only gate, and a rejected URL OMITS `href`. See the file header, "Book link whitelist". */
  describe("book link whitelist", () => {
    const PHISHING_URL = "https://evil.example.com/phish";

    const rejected: Array<{ name: string; readmooUrl: string }> = [
      { name: "a phishing link on a foreign host", readmooUrl: PHISHING_URL },
      {
        name: "a plain-HTTP link on the Readmoo apex",
        readmooUrl: "http://readmoo.com/book/book-1",
      },
      // Already a legitimate stored value before this filter existed; it must
      // degrade the same way rather than emit `href=""`.
      { name: "an empty stored URL", readmooUrl: "" },
    ];

    for (const { name, readmooUrl } of rejected) {
      it(`renders an inert anchor with no href for ${name}`, () => {
        const { container } = render(
          <FamilyBookRow book={makeBook({ readmooUrl })} />,
        );

        const anchors = container.querySelectorAll("a");
        expect(anchors).toHaveLength(1);
        // Load-bearing, NOT interchangeable with the role query: RTL reports no `link` role for `href=""`
        // either, so only this line fails if `|| undefined` is dropped from the render site.
        expect(anchors[0].getAttribute("href")).toBeNull();
        // The role query is what proves the hostile URL never made it in: with
        // the filter removed this anchor would be a real, followable link.
        expect(screen.queryByRole("link")).not.toBeInTheDocument();
      });
    }

    it("degrades the link only — cover, title and owner still render", () => {
      const { container } = render(
        <FamilyBookRow
          book={makeBook({
            readmooUrl: PHISHING_URL,
            coverUrl: "https://cdn.readmoo.com/cover/x.jpg",
          })}
        />,
      );

      // The hostile host must not survive anywhere in the markup.
      expect(container.innerHTML).not.toContain("evil.example.com");
      expect(screen.getByAltText("測試書名")).toBeInTheDocument();
      expect(screen.getByText("測試書名")).toBeInTheDocument();
      expect(screen.getByText("測試作者")).toBeInTheDocument();
      expect(screen.getByText("Alice")).toBeInTheDocument();
    });

    it("keeps the borrow button usable inside an inert anchor", () => {
      // The row's own controls must not be collateral damage: the borrow button
      // lives inside the <a>, and dropping the href must not disable it.
      const onBorrowClick = vi.fn();
      render(
        <FamilyBookRow
          book={makeBook({ readmooUrl: PHISHING_URL })}
          showBorrowButton
          onBorrowClick={onBorrowClick}
        />,
      );

      fireEvent.click(screen.getByRole("button", { name: "申請借閱" }));
      expect(onBorrowClick).toHaveBeenCalledTimes(1);
    });
  });

  describe("owner badge placement (isMobile)", () => {
    it("renders the owner badge as a trailing sibling on desktop (isMobile omitted)", () => {
      const { container } = render(<FamilyBookRow book={makeBook()} />);

      const badge = screen.getByText("Alice");
      // Desktop badge is the trailing `.moo-book-row__member` sibling of __info,
      // NOT a descendant of __info, and NOT stacked.
      expect(badge).toHaveClass("moo-book-row__member");
      expect(badge).not.toHaveClass("moo-book-row__member--stacked");
      const info = container.querySelector(".moo-book-row__info");
      expect(info).not.toBeNull();
      expect(info?.contains(badge)).toBe(false);
    });

    it("renders the owner badge stacked inside __info on mobile (isMobile true)", () => {
      const { container } = render(
        <FamilyBookRow book={makeBook()} isMobile />,
      );

      const badge = screen.getByText("Alice");
      expect(badge).toHaveClass("moo-book-row__member");
      expect(badge).toHaveClass("moo-book-row__member--stacked");
      const info = container.querySelector(".moo-book-row__info");
      expect(info).not.toBeNull();
      expect(info?.contains(badge)).toBe(true);
      // Exactly one owner badge exists — no trailing desktop sibling as well.
      expect(container.querySelectorAll(".moo-book-row__member")).toHaveLength(
        1,
      );
    });

    it("appends the --mobile title modifier only when isMobile is true", () => {
      const { container: desktop } = render(
        <FamilyBookRow book={makeBook()} />,
      );
      expect(desktop.querySelector(".moo-book-row__title--mobile")).toBeNull();

      const { container: mobile } = render(
        <FamilyBookRow book={makeBook()} isMobile />,
      );
      expect(
        mobile.querySelector(".moo-book-row__title--mobile"),
      ).not.toBeNull();
    });
  });

  describe("borrow mark", () => {
    it.each<{ mark: BorrowMark; other: BorrowMark }>([
      { mark: "borrowing", other: "borrowed" },
      { mark: "borrowed", other: "borrowing" },
    ])(
      "labels a $mark book with its own label only and still offers the borrow button",
      ({ mark, other }) => {
        render(
          <FamilyBookRow
            book={makeBook({ borrowMark: mark })}
            showBorrowButton
          />,
        );

        // String queries match the element's whole text, so neither label can pass for the other.
        expect(screen.getByText(BORROW_MARK_LABEL[mark])).toBeInTheDocument();
        expect(screen.queryByText(BORROW_MARK_LABEL[other])).toBeNull();
        expect(screen.getByRole("button", { name: "申請借閱" })).toBeEnabled();
      },
    );

    it("renders neither label on a book the viewer never borrowed", () => {
      render(<FamilyBookRow book={makeBook()} showBorrowButton />);

      expect(screen.getByText("測試書名")).toBeInTheDocument();
      for (const label of Object.values(BORROW_MARK_LABEL)) {
        expect(screen.queryByText(label)).toBeNull();
      }
    });
  });

  describe("hide action overflow menu (v1.5.0)", () => {
    it("renders the overflow trigger when onHideToggle and label are provided", () => {
      render(
        <FamilyBookRow
          book={makeBook()}
          onHideToggle={() => {}}
          hideActionLabel="隱藏書籍"
        />,
      );
      expect(
        screen.getByRole("button", { name: "更多選項" }),
      ).toBeInTheDocument();
    });

    it("shows the hide label as a menuitem after opening the menu", () => {
      render(
        <FamilyBookRow
          book={makeBook()}
          onHideToggle={() => {}}
          hideActionLabel="隱藏書籍"
        />,
      );
      fireEvent.click(screen.getByRole("button", { name: "更多選項" }));
      expect(
        screen.getByRole("menuitem", { name: "隱藏書籍" }),
      ).toBeInTheDocument();
    });

    it("shows the unhide label as a menuitem in showHidden mode", () => {
      render(
        <FamilyBookRow
          book={makeBook()}
          onHideToggle={() => {}}
          hideActionLabel="取消隱藏"
        />,
      );
      fireEvent.click(screen.getByRole("button", { name: "更多選項" }));
      expect(
        screen.getByRole("menuitem", { name: "取消隱藏" }),
      ).toBeInTheDocument();
    });

    it("does not render the overflow trigger when onHideToggle is missing", () => {
      render(<FamilyBookRow book={makeBook()} hideActionLabel="隱藏書籍" />);
      expect(
        screen.queryByRole("button", { name: "更多選項" }),
      ).not.toBeInTheDocument();
    });

    it("calls onHideToggle when the menuitem is clicked", () => {
      const onHideToggle = vi.fn();
      render(
        <FamilyBookRow
          book={makeBook()}
          onHideToggle={onHideToggle}
          hideActionLabel="隱藏書籍"
        />,
      );
      fireEvent.click(screen.getByRole("button", { name: "更多選項" }));
      fireEvent.click(screen.getByRole("menuitem", { name: "隱藏書籍" }));
      expect(onHideToggle).toHaveBeenCalledTimes(1);
    });
  });
});
