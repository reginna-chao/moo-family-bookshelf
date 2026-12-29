import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, renderHook } from "@testing-library/react";
import type { UpdatePublicShelfBody } from "moo-family-bookshelf-shared/api/types";
import { WriteTimeoutError } from "moo-family-bookshelf-shared/async/serialWriteQueue";
import { ApiError, type PublicShelf } from "@/api/client";
import { usePublicShelfEditor } from "@/dialog/usePublicShelfEditor";

/**
 * usePublicShelfEditor: its two failure messages, and `flush()`, which 返回 waits for
 * (`docs/architecture.md` → 公開書櫃設定的寫入).
 *
 * Messages: `actionError` (source switch, picks, reopening) stays until the next such press or
 * `discard`, whatever is saved meanwhile. `saveError` (title, expiry) says 變更尚未儲存, so it is there
 * only while something is unsaved. Neither replaces the other.
 *
 * Unknown outcome: a title or expiry save that was not clearly refused may have been stored, so the
 * stored value typed back is not known to be true. The field counts as unsaved, and is sent, until any
 * reply carries the shelf. Without this, 永久 with a lost reply followed by 30 天 leaves a link that is
 * public for ever behind a screen that says 30 天. The hook has no message for it: the list hook's
 * `inDoubt` does (`PublicShareDialog.recheck.test.tsx`).
 *
 * `flush()`: wait for EVERY write that has no answer yet; when one of them failed, resolve `false`,
 * send nothing more and show that failure. The one exception is a title or expiry save that failed
 * with nothing unsaved in the end. A failure answered before the press does not block: a title or
 * expiry is sent again, refused picks or a refused reopening have nothing left to save. A shelf that
 * is gone has nothing to save either; when only this press found out and an edit was lost with it, the
 * callback runs, because the screen that could have said so is left at once.
 *
 * `update` answers only when the test says so, and in any order, which the page's one-at-a-time write
 * queue would not allow: the rule must hold without relying on it.
 */

const SHELF: PublicShelf = {
  shelfId: "shelf-1",
  shareToken: "tok-abc",
  title: "舊名稱",
  expiresDays: 30,
  createdAt: 1,
  expiresAt: null,
  selectionMode: "explicit",
  bookIds: ["b1"],
};

const ALL_SHARED = { selectionMode: "all-shared" } as const;

const SAVE_FAILED = "儲存失敗（變更尚未儲存）";
const SHELF_NOT_FOUND = "找不到這個公開書櫃，請重新開啟視窗";
const BLANK_TITLE = "書單名稱不可留白（變更尚未儲存）";

type Editor = ReturnType<typeof usePublicShelfEditor>;

/** The button presses, each on a shelf that offers it, with the message of a refusal. */
const ACTIONS = [
  {
    name: "a source switch",
    shelf: SHELF,
    start: (editor: Editor) => editor.saveSelection(ALL_SHARED),
    message: "儲存失敗",
  },
  {
    name: "a reopening",
    shelf: { ...SHELF, expiresAt: 1 },
    start: (editor: Editor) => editor.reopen(),
    message: "重新開放失敗",
  },
];

/** The two fields that save themselves: a change, the way back to the stored value, and both bodies. */
const FIELDS = [
  {
    field: "title",
    edit: (editor: Editor) => editor.setTitle("新名稱"),
    putBack: (editor: Editor) => editor.setTitle("舊名稱"),
    changed: { title: "新名稱" },
    stored: { title: "舊名稱" },
  },
  {
    field: "expiry",
    edit: (editor: Editor) => editor.setExpiresDays(null),
    putBack: (editor: Editor) => editor.setExpiresDays(30),
    changed: { expiresDays: null },
    stored: { expiresDays: 30 },
  },
];

interface Write {
  body: UpdatePublicShelfBody;
  save: () => Promise<void>;
  /** Refuse it: nothing was stored. */
  fail: (reason?: ApiError) => Promise<void>;
  /** No reply came; `stored` = whether the server had stored it. */
  lose: (stored?: boolean) => Promise<void>;
  /** The shelf was deleted first, so nothing was sent. */
  gone: () => Promise<void>;
}

function setup(shelf: PublicShelf = SHELF) {
  const writes: Write[] = [];
  let stored = shelf;
  const answer = (settle: () => void) => act(async () => settle());
  const store = (change: Partial<PublicShelf>) => {
    stored = { ...stored, ...change };
    return stored;
  };
  const update = (_shelfId: string, body: UpdatePublicShelfBody) =>
    new Promise<PublicShelf | null>((resolve, reject) => {
      writes.push({
        body,
        save: () => answer(() => resolve(store(body))),
        fail: (reason = new ApiError("INVALID_PAYLOAD", "refused")) =>
          answer(() => reject(reason)),
        lose: (wasStored = false) =>
          answer(() => {
            if (wasStored) store(body);
            reject(new WriteTimeoutError());
          }),
        gone: () => answer(() => resolve(null)),
      });
    });
  // The `shelf` prop changes only through `resetLink`, so an answered write is seen without its help.
  const { result, rerender, unmount } = renderHook(
    (current: PublicShelf) => usePublicShelfEditor({ shelf: current, update }),
    { initialProps: shelf },
  );

  /** Start a flush; `outcome.value` stays undefined while it is still waiting. */
  async function flush() {
    const outcome: { value?: boolean; lostEdit: boolean } = { lostEdit: false };
    const noteLostEdit = () => {
      outcome.lostEdit = true;
    };
    await act(async () => {
      void result.current.flush(noteLostEdit).then((value) => {
        outcome.value = value;
      });
    });
    return outcome;
  }
  /** Make an edit and let the title's debounce window pass. */
  function submit(edit: (editor: Editor) => void) {
    act(() => edit(result.current));
    act(() => void vi.advanceTimersByTime(1000));
  }
  const submitTitle = (value: string) =>
    submit((editor) => editor.setTitle(value));
  /** 重設網址 was answered: the list hands down the server's shelf. */
  const resetLink = () => rerender(store({ shareToken: "tok-new" }));
  return {
    writes,
    flush,
    submit,
    submitTitle,
    resetLink,
    unmount,
    editor: () => result.current,
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("usePublicShelfEditor · failure messages", () => {
  it.each(ACTIONS)(
    "shows $name that failed beside an unsaved title, and keeps it once the title is saved",
    async ({ shelf, start, message }) => {
      const { writes, submitTitle, editor } = setup(shelf);
      act(() => void start(editor()));
      await writes[0].fail();
      expect(editor().actionError).toBe(message);
      expect(editor().saveError).toBe("");

      submitTitle("新名稱");
      await writes[1].fail();
      expect(editor().actionError).toBe(message);
      expect(editor().saveError).toBe(SAVE_FAILED);

      act(() => void editor().retrySave());
      await writes[2].save();
      expect(editor().actionError).toBe(message);
      expect(editor().saveError).toBe("");
    },
  );

  it.each([
    {
      way: "the next press",
      clear: (editor: Editor) => void editor.saveSelection(ALL_SHARED),
    },
    { way: "discard", clear: (editor: Editor) => editor.discard() },
  ])("clears a refused action's message on $way", async ({ clear }) => {
    const { writes, editor } = setup();
    act(() => void editor().saveSelection(ALL_SHARED));
    await writes[0].fail();
    expect(editor().actionError).toBe("儲存失敗");

    act(() => clear(editor()));

    expect(editor().actionError).toBe("");
  });

  it.each([
    {
      name: "a refused title",
      sent: 1,
      edit: (editor: Editor) => editor.setTitle("新名稱"),
      putBack: (editor: Editor) => editor.setTitle("舊名稱"),
      message: SAVE_FAILED,
    },
    {
      name: "a blank title",
      sent: 0,
      edit: (editor: Editor) => editor.setTitle(" "),
      putBack: (editor: Editor) => editor.setTitle("舊名稱"),
      message: BLANK_TITLE,
    },
    {
      name: "a refused expiry",
      sent: 1,
      edit: (editor: Editor) => editor.setExpiresDays(7),
      putBack: (editor: Editor) => editor.setExpiresDays(30),
      message: SAVE_FAILED,
    },
  ])(
    "drops the message of $name once the stored value is back, sending nothing",
    async ({ sent, edit, putBack, message }) => {
      const { writes, editor } = setup();
      act(() => edit(editor()));
      act(() => void vi.advanceTimersByTime(1000));
      await writes[0]?.fail();
      expect(editor().saveError).toBe(message);
      expect(editor().hasUnsavedChanges).toBe(true);

      act(() => putBack(editor()));
      expect(editor().saveError).toBe("");
      act(() => void vi.advanceTimersByTime(1000));

      expect(editor().hasUnsavedChanges).toBe(false);
      expect(writes).toHaveLength(sent);
    },
  );

  // Counter-case: something else is still unsaved.
  it("keeps the message while the other field is unsaved, until a save succeeds", async () => {
    const { writes, submitTitle, editor } = setup();
    submitTitle("新名稱");
    await writes[0].fail();
    act(() => editor().setExpiresDays(7));
    await writes[1].fail();

    act(() => editor().setTitle("舊名稱"));
    expect(editor().saveError).toBe(SAVE_FAILED);

    act(() => void editor().retrySave());
    expect(writes[2].body).toEqual({ expiresDays: 7 });
    await writes[2].save();
    expect(editor().saveError).toBe("");
  });

  it("drops the blank-title message once the title is not blank, though the expiry is still unsaved", async () => {
    const { writes, submitTitle, editor } = setup();
    act(() => editor().setExpiresDays(7));
    await writes[0].fail();
    submitTitle(" ");
    expect(editor().saveError).toBe(BLANK_TITLE);
    act(() => editor().setTitle("  "));
    expect(editor().saveError).toBe(BLANK_TITLE);

    submitTitle("舊名稱");

    expect(editor().saveError).toBe("");
    expect(editor().hasUnsavedChanges).toBe(true);
    expect(writes).toHaveLength(1);
  });

  it.each(FIELDS)(
    "says nothing about a $field save that fails after the stored value is back",
    async ({ edit, putBack }) => {
      const { writes, editor } = setup();
      act(() => edit(editor()));
      act(() => void vi.advanceTimersByTime(1000));
      act(() => putBack(editor()));

      await writes[0].fail();

      expect(editor().saveError).toBe("");
      expect(editor().actionError).toBe("");
    },
  );
});

// See the header → "Unknown outcome".
describe("usePublicShelfEditor · a save whose outcome is unknown", () => {
  it.each(FIELDS)(
    "sends the stored $field once it is back, and counts it as unsaved until a reply confirms it",
    async ({ edit, putBack, changed, stored }) => {
      const { writes, submit, flush, editor } = setup();
      submit(edit);
      expect(writes[0].body).toEqual(changed);
      await writes[0].lose();
      expect(editor().hasUnsavedChanges).toBe(true);
      expect(editor().saveError).toBe("");

      submit(putBack);
      expect(writes).toHaveLength(2);
      expect(writes[1].body).toEqual(stored);
      await writes[1].lose();
      expect(editor().hasUnsavedChanges).toBe(true);
      expect(editor().saveError).toBe("");

      act(() => void editor().retrySave());
      expect(writes[2].body).toEqual(stored);
      await writes[2].save();
      expect(editor().hasUnsavedChanges).toBe(false);
      expect((await flush()).value).toBe(true);
      expect(writes).toHaveLength(3);
    },
  );

  it.each(FIELDS)(
    "does not leave when a $field change and the way back are both lost, and sends it on the next press",
    async ({ edit, putBack, stored }) => {
      const { writes, submit, flush, editor } = setup();
      submit(edit);
      submit(putBack);
      const first = await flush();
      await writes[0].lose();
      expect(first.value).toBeUndefined();
      await writes[1].lose();
      expect(first.value).toBe(false);
      expect(editor().hasUnsavedChanges).toBe(true);
      expect(writes).toHaveLength(2);

      const second = await flush();
      expect(writes[2].body).toEqual(stored);
      await writes[2].save();
      expect(second.value).toBe(true);
    },
  );

  it.each(FIELDS)(
    "does not send a $field again while it is on its way",
    async ({ edit, putBack }) => {
      const { writes, submit } = setup();
      submit(edit);
      await writes[0].lose();
      submit(putBack);
      submit(putBack);

      expect(writes).toHaveLength(2);
    },
  );

  it("sends only the unconfirmed field's stored value on discard, and stays unsaved while that fails", async () => {
    const { writes, submitTitle, editor } = setup();
    submitTitle("新名稱");
    await writes[0].fail();
    act(() => editor().setExpiresDays(null));
    await writes[1].lose();

    act(() => editor().discard());
    expect(editor().title).toBe("舊名稱");
    expect(editor().expiresDays).toBe(30);
    expect(writes[2].body).toEqual({ expiresDays: 30 });
    await writes[2].lose();
    expect(editor().hasUnsavedChanges).toBe(true);

    act(() => editor().discard());
    expect(writes[3].body).toEqual({ expiresDays: 30 });
    await writes[3].save();
    expect(editor().hasUnsavedChanges).toBe(false);
  });

  describe.each([
    {
      way: "the reply to a button press",
      reply: async ({ writes, editor }: ReturnType<typeof setup>) => {
        act(() => void editor().saveSelection(ALL_SHARED));
        await writes[1].save();
      },
      sent: 2,
    },
    {
      way: "a reset link's shelf",
      reply: ({ resetLink }: ReturnType<typeof setup>) => resetLink(),
      sent: 1,
    },
  ])("answered by $way", ({ reply, sent }) => {
    it("has nothing left to save when the server had stored the change", async () => {
      const view = setup();
      act(() => view.editor().setExpiresDays(null));
      await view.writes[0].lose(true);
      expect(view.editor().hasUnsavedChanges).toBe(true);

      await reply(view);

      // Asked through `flush`: `hasUnsavedChanges` reads the `shelf` prop, which `setup` holds still.
      expect(view.editor().expiresDays).toBeNull();
      expect((await view.flush()).value).toBe(true);
      expect(view.writes).toHaveLength(sent);
    });

    it("keeps the change unsaved when the server had not, and sends nothing once it is undone", async () => {
      const view = setup();
      act(() => view.editor().setExpiresDays(null));
      await view.writes[0].lose();

      await reply(view);
      expect(view.editor().expiresDays).toBeNull();
      expect(view.editor().hasUnsavedChanges).toBe(true);

      act(() => view.editor().setExpiresDays(30));
      expect(view.editor().hasUnsavedChanges).toBe(false);
      expect((await view.flush()).value).toBe(true);
      expect(view.writes).toHaveLength(sent);
    });
  });

  it("sends no expiry, and lets 返回 leave, once the shelf has expired meanwhile", async () => {
    const { writes, flush, editor } = setup({
      ...SHELF,
      expiresAt: Date.now() + 5000,
    });
    act(() => editor().setExpiresDays(null));
    await writes[0].lose();
    expect(editor().hasUnsavedChanges).toBe(true);

    act(() => void vi.advanceTimersByTime(5000));
    act(() => editor().setExpiresDays(30));

    expect(editor().hasUnsavedChanges).toBe(false);
    expect((await flush()).value).toBe(true);
    expect(writes).toHaveLength(1);
  });

  it("does not doubt a save refused by the rate limit", async () => {
    const { writes, flush, editor } = setup();
    act(() => editor().setExpiresDays(null));
    await writes[0].fail(new ApiError("RATE_LIMITED", "too many requests", 45));
    expect(editor().hasUnsavedChanges).toBe(true);

    act(() => editor().setExpiresDays(30));

    expect(editor().saveError).toBe("");
    expect((await flush()).value).toBe(true);
    expect(writes).toHaveLength(1);
  });

  // On a live shelf: an expired shelf's expiry is never unsaved, which would hide a mark left by 重新開放.
  it.each(ACTIONS)(
    "neither reports $name that was lost as refused nor counts a field as unsaved",
    async ({ start }) => {
      const { writes, flush, editor } = setup();
      act(() => void start(editor()));
      await writes[0].lose();

      expect(editor().actionError).toBe("");
      expect(editor().saveError).toBe("");
      expect(editor().hasUnsavedChanges).toBe(false);
      expect((await flush()).value).toBe(true);
      expect(writes).toHaveLength(1);
    },
  );
});

describe("usePublicShelfEditor · flush", () => {
  it("resolves true at once, sending nothing, when nothing changed", async () => {
    const { writes, flush } = setup();

    expect((await flush()).value).toBe(true);
    expect(writes).toHaveLength(0);
  });

  it.each(ACTIONS)(
    "waits for $name, resolves false when it fails, and lets the next press go",
    async ({ shelf, start, message }) => {
      const { writes, flush, editor } = setup(shelf);
      act(() => void start(editor()));
      const outcome = await flush();
      expect(outcome.value).toBeUndefined();

      await writes[0].fail();
      expect(outcome.value).toBe(false);
      expect(editor().actionError).toBe(message);

      // Settled before this press, and nothing is left to save.
      expect((await flush()).value).toBe(true);
      expect(writes).toHaveLength(1);
    },
  );

  it("still shows the failed source switch after a later expiry write succeeded", async () => {
    const { writes, flush, editor } = setup();
    act(() => void editor().saveSelection(ALL_SHARED));
    act(() => editor().setExpiresDays(7));
    const outcome = await flush();

    await writes[0].fail();
    expect(outcome.value).toBeUndefined();
    await writes[1].save();

    expect(outcome.value).toBe(false);
    expect(editor().actionError).toBe("儲存失敗");
    expect(writes).toHaveLength(2);
  });

  it("does not end the wait when a later write is answered first", async () => {
    const { writes, flush, editor } = setup();
    act(() => void editor().saveSelection(ALL_SHARED));
    act(() => editor().setExpiresDays(7));
    const outcome = await flush();

    await writes[1].save();
    expect(outcome.value).toBeUndefined();
    await writes[0].fail();

    expect(outcome.value).toBe(false);
  });

  it("sends nothing more after a failure, not even a title still in its debounce window", async () => {
    const { writes, flush, editor } = setup();
    act(() => editor().setExpiresDays(7));
    act(() => editor().setTitle("新名稱"));
    const outcome = await flush();

    await writes[0].fail();
    await act(async () => void vi.advanceTimersByTime(5000));

    expect(outcome.value).toBe(false);
    expect(writes).toHaveLength(1);
    expect(editor().title).toBe("新名稱");
    expect(editor().hasUnsavedChanges).toBe(true);
  });

  it("sends a title refused while it waited again on the next press", async () => {
    const { writes, flush, editor } = setup();
    act(() => editor().setTitle("新名稱"));
    act(() => void vi.advanceTimersByTime(1000));
    const first = await flush();
    await writes[0].fail();
    expect(first.value).toBe(false);
    expect(editor().saveError).toBe(SAVE_FAILED);

    const second = await flush();
    expect(writes[1].body).toEqual({ title: "新名稱" });
    await writes[1].save();

    expect(second.value).toBe(true);
  });

  it("resolves true when a newer title was saved after an older one failed", async () => {
    const { writes, flush, submitTitle, editor } = setup();
    submitTitle("新名稱");
    submitTitle("更新的名稱");
    const outcome = await flush();

    await writes[0].fail();
    expect(outcome.value).toBeUndefined();
    await writes[1].save();

    expect(outcome.value).toBe(true);
    expect(editor().saveError).toBe("");
    expect(writes).toHaveLength(2);
  });

  it("resolves true when the title that failed was typed back meanwhile", async () => {
    const { writes, flush, submitTitle, editor } = setup();
    submitTitle("新名稱");
    act(() => editor().setTitle("舊名稱"));
    const outcome = await flush();

    await writes[0].fail();

    expect(outcome.value).toBe(true);
    expect(writes).toHaveLength(1);
  });

  it("is not blocked by a failure answered before the press", async () => {
    const { writes, flush, editor } = setup();
    act(() => void editor().saveSelection(ALL_SHARED));
    act(() => editor().setExpiresDays(7));
    await writes[0].fail();

    const outcome = await flush();
    await writes[1].save();

    expect(outcome.value).toBe(true);
  });

  it("sends a waiting title only after the pending write was saved", async () => {
    const { writes, flush, editor } = setup();
    act(() => void editor().saveSelection(ALL_SHARED));
    act(() => editor().setTitle("新名稱"));
    const outcome = await flush();
    expect(writes).toHaveLength(1);

    await writes[0].save();
    expect(outcome.value).toBeUndefined();
    expect(writes[1].body).toEqual({ title: "新名稱" });
    await writes[1].save();

    expect(outcome.value).toBe(true);
  });

  it("resolves true when the shelf turned out to be deleted", async () => {
    const { writes, flush, editor } = setup();
    act(() => editor().setTitle("新名稱"));
    const outcome = await flush();
    await writes[0].gone();

    expect(outcome.value).toBe(true);
    expect(editor().saveError).toBe("");
    expect(editor().actionError).toBe(SHELF_NOT_FOUND);
  });

  it("resolves false once unmounted, sending nothing more", async () => {
    const { writes, flush, editor, unmount } = setup();
    act(() => void editor().saveSelection(ALL_SHARED));
    act(() => editor().setTitle("新名稱"));
    const outcome = await flush();

    unmount();
    await writes[0].save();

    expect(outcome.value).toBe(false);
    expect(writes).toHaveLength(1);
  });
});

/** The two ways an edit learns that the shelf is gone. */
const GONE = [
  {
    way: "deleted in this window before the write's turn",
    answer: (write: Write) => write.gone(),
  },
  {
    way: "a 404 from the server",
    answer: (write: Write) =>
      write.fail(new ApiError("SHELF_NOT_FOUND", "shelf not found")),
  },
];

describe("usePublicShelfEditor · a shelf that is gone", () => {
  describe.each(GONE)("$way", ({ answer }) => {
    it("says so, has nothing left to save, sends nothing more and leaves", async () => {
      const { writes, submit, submitTitle, flush, editor } = setup();
      submitTitle("新名稱");
      await answer(writes[0]);
      expect(editor().actionError).toBe(SHELF_NOT_FOUND);
      expect(editor().saveError).toBe("");
      expect(editor().hasUnsavedChanges).toBe(false);

      submitTitle("更新的名稱");
      submit((current) => current.setExpiresDays(7));

      expect(editor().title).toBe("更新的名稱");
      expect(editor().hasUnsavedChanges).toBe(false);
      expect((await flush()).value).toBe(true);
      expect(writes).toHaveLength(1);
    });

    it("saves again once a reset hands the shelf back", async () => {
      const { writes, submitTitle, resetLink, flush, editor } = setup();
      submitTitle("新名稱");
      await answer(writes[0]);

      resetLink();
      expect(editor().actionError).toBe("");
      expect(editor().hasUnsavedChanges).toBe(true);
      act(() => void editor().retrySave());
      expect(writes[1].body).toEqual({ title: "新名稱" });
      await writes[1].save();

      expect((await flush()).value).toBe(true);
      expect(writes).toHaveLength(2);
    });

    it.each([
      {
        edit: "a title still in its debounce window",
        start: ({ editor }: ReturnType<typeof setup>) =>
          act(() => editor().setTitle("新名稱")),
      },
      {
        edit: "a title on its way",
        start: ({ submitTitle }: ReturnType<typeof setup>) =>
          submitTitle("新名稱"),
      },
      {
        edit: "a source switch on its way",
        start: ({ editor }: ReturnType<typeof setup>) =>
          act(() => void editor().saveSelection(ALL_SHARED)),
      },
    ])("reports $edit as lost when only flush found out", async ({ start }) => {
      const view = setup();
      start(view);
      const outcome = await view.flush();
      await answer(view.writes[0]);

      expect(outcome).toEqual({ value: true, lostEdit: true });
    });

    it("reports nothing lost when it was known before the press", async () => {
      const { writes, submitTitle, flush } = setup();
      submitTitle("新名稱");
      await answer(writes[0]);

      expect(await flush()).toEqual({ value: true, lostEdit: false });
    });

    it("reports nothing lost after 放棄修改, whose own write found out", async () => {
      const { writes, submitTitle, flush, editor } = setup();
      submitTitle("新名稱");
      await writes[0].lose();
      act(() => editor().discard());
      const outcome = await flush();
      await answer(writes[1]);

      expect(outcome).toEqual({ value: true, lostEdit: false });
    });
  });
});
