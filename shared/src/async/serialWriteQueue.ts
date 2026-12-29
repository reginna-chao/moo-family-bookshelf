/** One write at a time, each a gap after the previous reply — KV takes one write per second per key. */

/** The least time between one write's reply and the next write to the same KV key leaving. */
export const KV_WRITE_GAP_MS = 1100;

export interface SerialWriteQueueOptions {
  /** Least time between one write's reply (or its timeout) and the next write leaving. */
  gapMs: number;
  /** Longest wait for one write's reply; absent = wait for as long as it takes. */
  timeoutMs?: number;
}

/** A write got no reply in time. The request is not aborted, so it may still have succeeded. */
export class WriteTimeoutError extends Error {
  constructor() {
    super("No reply to the write in time; its outcome is unknown");
    this.name = "WriteTimeoutError";
  }
}

/** Writes run one after another, never sooner than `gapMs` apart; a failed one does not stop the next. */
export class SerialWriteQueue {
  private tail: Promise<void> = Promise.resolve();
  private lastReplyAt: number | null = null;
  private closed = false;
  private gapWait: {
    timer: ReturnType<typeof setTimeout>;
    done: () => void;
  } | null = null;

  constructor(private readonly options: SerialWriteQueueOptions) {}

  /**
   * Run `send` after every earlier write settled and the gap passed; `null`
   * when closed first. With `timeoutMs` set, a write that gets no reply in time
   * rejects with {@link WriteTimeoutError} and lets the next one go; its late
   * reply is ignored.
   */
  enqueue<T>(send: () => Promise<T>): Promise<T | null> {
    const run = this.tail.then(() => this.sendAfterGap(send));
    this.tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /** Resolves (never rejects) `true` once every write queued so far has settled, whatever its result,
   *  or `false` when `maxWaitMs` ran out first. */
  idle(maxWaitMs?: number): Promise<boolean> {
    const settled = this.tail.then(() => true);
    if (maxWaitMs === undefined) return settled;
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(false), maxWaitMs);
      void settled.then(() => {
        clearTimeout(timer);
        resolve(true);
      });
    });
  }

  /** Send nothing more; a write waiting out the gap resolves `null` at once. */
  close(): void {
    this.closed = true;
    if (this.gapWait === null) return;
    clearTimeout(this.gapWait.timer);
    this.gapWait.done();
  }

  private async sendAfterGap<T>(send: () => Promise<T>): Promise<T | null> {
    await this.waitForGap();
    if (this.closed) return null;
    try {
      return await this.sendWithinTimeout(send);
    } finally {
      this.lastReplyAt = Date.now();
    }
  }

  private sendWithinTimeout<T>(send: () => Promise<T>): Promise<T> {
    const { timeoutMs } = this.options;
    if (timeoutMs === undefined) return send();
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new WriteTimeoutError()),
        timeoutMs,
      );
      // After a timeout these are no-ops on a settled promise, so a late rejection stays handled.
      const settle = async () => send();
      settle()
        .finally(() => clearTimeout(timer))
        .then(resolve, reject);
    });
  }

  private waitForGap(): Promise<void> {
    const last = this.lastReplyAt;
    const left = last === null ? 0 : last + this.options.gapMs - Date.now();
    if (left <= 0 || this.closed) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        this.gapWait = null;
        resolve();
      };
      this.gapWait = { timer: setTimeout(done, left), done };
    });
  }
}
