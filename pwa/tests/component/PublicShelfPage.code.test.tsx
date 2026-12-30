import { beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { PublicShelfPage } from "@/pages/PublicShelfPage";
import { BoolFlag, type PublicShelfData } from "@/api/client";

/**
 * The public page of a shelf that needs an access code, with the client replaced by a mock
 * (the request itself: `pwa/tests/unit/api/publicShelfClient.test.ts`).
 *
 * The reader holds only the link and a code somebody told them. A wrong code must leave the form as it
 * was, input and focus included, because retyping eight characters is what they came to fix. Input that
 * cannot be a code is refused here: the server allows only a few tries per minute.
 *
 * A code is never kept: 重試 after a failed load reads the page like a first visit.
 *
 * Readiness: `act` around every render, click and answer (not `findBy*`) flushes the promise callbacks
 * and the effects that follow.
 */

const { mockGetPublicShelf } = vi.hoisted(() => ({
  mockGetPublicShelf: vi.fn(),
}));

vi.mock("@/api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/api/client")>()),
  ApiClient: vi.fn().mockImplementation(() => ({
    getPublicShelf: mockGetPublicShelf,
  })),
}));

const SHARE_TOKEN = "a".repeat(32);
const OPEN_NOTE = "此為對外公開書櫃，無須登入即可瀏覽";
const PROTECTED_NOTE = "這份書單要輸入密碼才看得到";
const FORM_TITLE = "這份書單需要密碼";
const WRONG_CODE = "密碼不對，請再確認一次。";
const BAD_FORMAT = "密碼是 8 個英文字母或數字，請再確認一次。";

const SHELF: PublicShelfData = {
  title: "想推薦的書",
  books: [
    {
      bookId: "b1",
      title: "測試書名",
      author: "測試作者",
      isbn: "",
      coverUrl: "",
      readmooUrl: "",
      category: "",
      isShared: BoolFlag.TRUE,
    },
  ],
  createdAt: 1_700_000_000_000,
  expiresAt: null,
};

/** A refusal as `fetchPublicShelf` throws it. */
const refusal = (status: number, code: string) =>
  Object.assign(new Error(`${code}: refused`), { status, code });
const needsCode = () => refusal(403, "ACCESS_CODE_REQUIRED");

/** Hold the next read until the test answers it. */
function holdRead() {
  let pass: (shelf: PublicShelfData) => void = () => undefined;
  let fail: (reason: unknown) => void = () => undefined;
  mockGetPublicShelf.mockReturnValueOnce(
    new Promise<PublicShelfData>((resolve, reject) => {
      pass = resolve;
      fail = reject;
    }),
  );
  return {
    pass: () => act(async () => pass(SHELF)),
    fail: (reason: unknown) => act(async () => fail(reason)),
  };
}

async function open() {
  let view!: ReturnType<typeof render>;
  await act(async () => {
    view = render(<PublicShelfPage shareToken={SHARE_TOKEN} />);
  });
  return view;
}

/** Open the page of a shelf that needs a code. */
async function openForm() {
  mockGetPublicShelf.mockRejectedValueOnce(needsCode());
  return open();
}

const input = () => screen.getByLabelText("密碼");
const submitButton = () => screen.getByRole("button", { name: "看書單" });

async function submit(value: string) {
  fireEvent.change(input(), { target: { value } });
  await act(async () => fireEvent.click(submitButton()));
}

/** The code each read carried, `undefined` for none; every one is for this shelf. */
function codesSent() {
  return mockGetPublicShelf.mock.calls.map(([token, code]) => {
    expect(token).toBe(SHARE_TOKEN);
    return code as string | undefined;
  });
}

describe("PublicShelfPage · access code", () => {
  beforeEach(() => {
    mockGetPublicShelf.mockReset();
  });

  it("shows an open shelf at once, without a word about a code", async () => {
    mockGetPublicShelf.mockResolvedValueOnce(SHELF);
    await open();

    expect(screen.getByText(OPEN_NOTE)).toBeInTheDocument();
    expect(screen.getByText(SHELF.books[0].author)).toBeInTheDocument();
    expect(screen.queryByText(/密碼/)).not.toBeInTheDocument();
    expect(codesSent()).toEqual([undefined]);
  });

  it("asks for the code, then shows the books and says they are protected", async () => {
    await openForm();
    expect(screen.getByRole("heading")).toHaveTextContent(FORM_TITLE);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    mockGetPublicShelf.mockResolvedValueOnce(SHELF);

    await submit(" 密碼：k7mp-3xqt ");

    expect(codesSent()).toEqual([undefined, "K7MP3XQT"]);
    expect(screen.getByText(PROTECTED_NOTE)).toBeInTheDocument();
    expect(screen.queryByText(OPEN_NOTE)).not.toBeInTheDocument();
    expect(screen.getByText(SHELF.books[0].author)).toBeInTheDocument();
  });

  it.each([
    { name: "nothing", value: "" },
    { name: "too few characters", value: "K7MP" },
    { name: "a letter no code uses", value: "K7MP-3XQO" },
  ])("sends nothing for $name, and says what a code is", async ({ value }) => {
    await openForm();

    await submit(value);

    expect(screen.getByRole("alert")).toHaveTextContent(BAD_FORMAT);
    expect(codesSent()).toEqual([undefined]);
  });

  it("keeps the form, its input and the focus while a code is checked and after it was wrong", async () => {
    await openForm();
    const field = input();
    field.focus();
    const answer = holdRead();
    await submit("K7MP-3XQT");

    expect(submitButton()).toBeDisabled();
    expect(submitButton()).toHaveAttribute("aria-busy", "true");
    // Enter in the field submits the form without the button.
    await act(async () => fireEvent.submit(field));
    expect(codesSent()).toEqual([undefined, "K7MP3XQT"]);

    await answer.fail(refusal(403, "ACCESS_CODE_INVALID"));

    expect(screen.getByRole("alert")).toHaveTextContent(WRONG_CODE);
    expect(input()).toBe(field);
    expect(field).toHaveValue("K7MP-3XQT");
    expect(field).toHaveFocus();
    expect(submitButton()).toBeEnabled();
  });

  it.each([
    {
      name: "too many tries",
      reason: refusal(429, "RATE_LIMITED"),
      message: "試太多次了，請等一分鐘再試。",
    },
    {
      name: "a server error",
      reason: refusal(500, "INTERNAL_ERROR"),
      message: "載入失敗，請稍後再試。",
    },
    {
      name: "a lost connection",
      reason: new TypeError("Failed to fetch"),
      message: "載入失敗，請稍後再試。",
    },
  ])(
    "stays on the form after $name, and the next try can work",
    async ({ reason, message }) => {
      await openForm();
      mockGetPublicShelf.mockRejectedValueOnce(reason);
      await submit("K7MP-3XQT");
      expect(screen.getByRole("alert").textContent).toBe(message);

      const answer = holdRead();
      await submit("K7MP-3XQT");
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      await answer.pass();

      expect(screen.getByText(PROTECTED_NOTE)).toBeInTheDocument();
    },
  );

  it("says the shelf is gone when it was closed while the code was typed", async () => {
    await openForm();
    mockGetPublicShelf.mockRejectedValueOnce(refusal(404, "SHELF_NOT_FOUND"));

    await submit("K7MP-3XQT");

    expect(screen.getByText("此公開書櫃不存在或已過期")).toBeInTheDocument();
    expect(screen.queryByLabelText("密碼")).not.toBeInTheDocument();
  });

  it("sends no code on 重試 after a failed load", async () => {
    mockGetPublicShelf.mockRejectedValueOnce(refusal(500, "INTERNAL_ERROR"));
    await open();
    expect(screen.getByText("載入失敗，請稍後再試")).toBeInTheDocument();
    mockGetPublicShelf.mockRejectedValueOnce(needsCode());

    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "重試" })),
    );

    expect(codesSent()).toEqual([undefined, undefined]);
    expect(screen.getByRole("heading")).toHaveTextContent(FORM_TITLE);
  });

  it("asks again, and drops the late answer, once another shelf is opened", async () => {
    const view = await openForm();
    const late = holdRead();
    await submit("K7MP-3XQT");
    mockGetPublicShelf.mockRejectedValueOnce(needsCode());
    await act(async () => {
      view.rerender(<PublicShelfPage shareToken={"b".repeat(32)} />);
    });
    expect(mockGetPublicShelf.mock.calls.at(-1)).toEqual(["b".repeat(32)]);

    await late.pass();

    expect(screen.getByRole("heading")).toHaveTextContent(FORM_TITLE);
    expect(screen.queryByText(SHELF.title)).not.toBeInTheDocument();
    expect(submitButton()).toBeEnabled();
  });
});
