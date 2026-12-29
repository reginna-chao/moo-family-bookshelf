import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  KV_WRITE_GAP_MS,
  SerialWriteQueue,
  WriteTimeoutError,
} from "moo-family-bookshelf-shared/async/serialWriteQueue";
import { publicShelfWriteQueue } from "moo-family-bookshelf-shared/publicShelf/writeQueue";

/**
 * `SerialWriteQueue`: one write at a time, the next at least `gapMs` after the previous reply; a write
 * with no reply within `timeoutMs` is given up on (not aborted, so its outcome is unknown) and lets the
 * next one go. `idle()` is how a reopened window waits for the writes an earlier one left.
 *
 * Every queue here is built by its own case; only the last block touches the page's shared instance,
 * and leaves nothing queued in it.
 */

/** A write the test answers by hand, recording when it was sent. */
function createWrite(name: string, log: string[]) {
  let settle: { resolve: (v: string) => void; reject: (e: unknown) => void };
  const reply = new Promise<string>((resolve, reject) => {
    settle = { resolve, reject };
  });
  return {
    send: () => {
      log.push(name);
      return reply;
    },
    reply: () => settle.resolve(`${name} saved`),
    refuse: () => settle.reject(new Error(`${name} refused`)),
  };
}

/** Whether a promise has settled, and with what, without waiting for it. */
function watch<T>(promise: Promise<T>) {
  const seen: { value?: T; error?: unknown; settled: boolean } = {
    settled: false,
  };
  promise.then(
    (value) => Object.assign(seen, { value, settled: true }),
    (error: unknown) => Object.assign(seen, { error, settled: true }),
  );
  return seen;
}

const pass = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

describe("SerialWriteQueue", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /** Two queued writes on a queue with a 30 s timeout unless told otherwise. */
  function queueTwo(options = { gapMs: 1100, timeoutMs: 30_000 }) {
    const log: string[] = [];
    const queue = new SerialWriteQueue(options);
    const a = createWrite("a", log);
    const b = createWrite("b", log);
    const resultA = watch(queue.enqueue(a.send));
    const resultB = watch(queue.enqueue(b.send));
    return { queue, log, a, b, resultA, resultB };
  }

  it("sends the first write at once and hands its reply to the caller", async () => {
    const { log, a, resultA } = queueTwo();
    await pass();
    expect(log).toEqual(["a"]);

    a.reply();
    await pass();
    expect(resultA.value).toBe("a saved");
  });

  it("holds the second write until the gap after the first one's reply", async () => {
    const { log, a } = queueTwo();
    await pass(20_000);
    expect(log).toEqual(["a"]);

    a.reply();
    await pass(1099);
    expect(log).toEqual(["a"]);
    await pass(1);
    expect(log).toEqual(["a", "b"]);
  });

  it("does not wait again when the gap passed while the queue was empty", async () => {
    const log: string[] = [];
    const queue = new SerialWriteQueue({ gapMs: 1100 });
    const a = createWrite("a", log);
    const first = queue.enqueue(a.send);
    a.reply();
    await first;
    await pass(1100);

    void queue.enqueue(createWrite("b", log).send);
    await pass();
    expect(log).toEqual(["a", "b"]);
  });

  it("rejects a refused write to its own caller and still sends the next after the gap", async () => {
    const { log, a, b, resultA, resultB } = queueTwo();
    a.refuse();
    await pass(1099);
    expect(resultA.error).toEqual(new Error("a refused"));
    expect(log).toEqual(["a"]);
    await pass(1);
    b.reply();
    await pass();

    expect(log).toEqual(["a", "b"]);
    expect(resultB.value).toBe("b saved");
  });

  it("treats a send that throws synchronously like a refusal", async () => {
    const queue = new SerialWriteQueue({ gapMs: 0, timeoutMs: 100 });
    const broken = watch(
      queue.enqueue(() => {
        throw new Error("sync");
      }),
    );
    const next = watch(queue.enqueue(async () => "next"));
    await pass();

    expect(broken.error).toEqual(new Error("sync"));
    expect(next.value).toBe("next");
  });

  it("gives up on a silent write at timeoutMs, ignores its late reply and sends the next", async () => {
    const { log, a, resultA } = queueTwo();
    await pass(29_999);
    expect(resultA.settled).toBe(false);
    await pass(1);
    expect(resultA.error).toBeInstanceOf(WriteTimeoutError);
    expect(log).toEqual(["a"]);

    await pass(1100);
    expect(log).toEqual(["a", "b"]);
    // Late replies must change nothing, and a late refusal must not surface as an unhandled rejection.
    a.refuse();
    await pass();
    expect(resultA.error).toBeInstanceOf(WriteTimeoutError);
  });

  it("clears the timeout timer of an answered write", async () => {
    const queue = new SerialWriteQueue({ gapMs: 0, timeoutMs: 30_000 });
    await queue.enqueue(async () => "a");

    expect(vi.getTimerCount()).toBe(0);
  });

  it("waits for as long as it takes when no timeout is set", async () => {
    const log: string[] = [];
    const queue = new SerialWriteQueue({ gapMs: 1100 });
    const a = createWrite("a", log);
    const resultA = watch(queue.enqueue(a.send));
    void queue.enqueue(createWrite("b", log).send);

    await pass(3_600_000);
    expect(resultA.settled).toBe(false);
    expect(log).toEqual(["a"]);
  });

  describe("idle", () => {
    it("resolves at once on a queue with nothing in it", async () => {
      const idle = watch(new SerialWriteQueue({ gapMs: 1100 }).idle(5000));
      await pass();

      expect(idle.value).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
    });

    it("resolves once every queued write settled, refused ones included", async () => {
      const { queue, a, b } = queueTwo();
      const idle = watch(queue.idle(5000));
      a.reply();
      await pass(1100);
      expect(idle.settled).toBe(false);
      b.refuse();
      await pass();

      expect(idle.value).toBe(true);
      expect(idle.error).toBeUndefined();
      expect(vi.getTimerCount()).toBe(0);
    });

    it("gives up at maxWaitMs with false, and stays false when the queue is done later", async () => {
      const { queue, a, b } = queueTwo();
      const idle = watch(queue.idle(5000));
      await pass(4999);
      expect(idle.settled).toBe(false);
      await pass(1);
      expect(idle.value).toBe(false);

      a.reply();
      b.reply();
      await pass(1100);
      expect(idle.value).toBe(false);
    });

    it("waits without a limit when given none, a timed-out write included", async () => {
      const { queue, b } = queueTwo();
      const idle = watch(queue.idle());
      await pass(31_100);
      expect(idle.settled).toBe(false);
      b.reply();
      await pass();

      expect(idle.value).toBe(true);
    });
  });

  describe("close", () => {
    it("resolves null for what was not sent yet, the write in its gap included", async () => {
      const { queue, log, a, resultB } = queueTwo();
      a.reply();
      await pass(500);
      queue.close();
      const late = watch(queue.enqueue(createWrite("c", log).send));
      await pass();

      expect(resultB).toMatchObject({ settled: true, value: null });
      expect(late).toMatchObject({ settled: true, value: null });
      expect(log).toEqual(["a"]);
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  // The settings every public-shelf write depends on, on the page's own queue.
  describe("publicShelfWriteQueue", () => {
    it("keeps 1.1 s between writes and gives up on a silent one after 30 s", async () => {
      expect(KV_WRITE_GAP_MS).toBe(1100);
      const log: string[] = [];
      const silent = watch(
        publicShelfWriteQueue.enqueue(createWrite("silent", log).send),
      );
      const next = watch(
        publicShelfWriteQueue.enqueue(async () => log.push("next")),
      );

      await pass(29_999);
      expect(silent.settled).toBe(false);
      await pass(1);
      expect(silent.error).toBeInstanceOf(WriteTimeoutError);
      await pass(1099);
      expect(log).toEqual(["silent"]);
      await pass(1);
      expect(log).toEqual(["silent", "next"]);
      expect(next.settled).toBe(true);
    });
  });
});
