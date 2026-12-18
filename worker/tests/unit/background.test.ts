import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { Context } from "hono";
import { runInBackground } from "../../src/utils/background";

/**
 * `runInBackground` (`utils/background.ts`): hand a task to
 * `executionCtx.waitUntil` so it outlives the response, or — when Hono's
 * `c.executionCtx` getter throws because no ExecutionContext was passed (every
 * `app.request()` without a fourth argument) — let it run unattached. Either way
 * a rejection is caught and logged as `PUSH_BACKGROUND_TASK_FAILED` with the
 * `summarizeErrorForLog` shape only (#480), and never escapes as an unhandled
 * rejection.
 */

let consoleError: ReturnType<typeof vi.spyOn>;

function contextWith(waitUntil: (p: Promise<unknown>) => void): Context {
  return { executionCtx: { waitUntil } } as unknown as Context;
}

function contextWithoutCtx(): Context {
  return {
    get executionCtx(): ExecutionContext {
      throw new Error("This context has no ExecutionContext");
    },
  } as unknown as Context;
}

beforeEach(() => {
  consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("runInBackground", () => {
  it("hands the task to waitUntil, which settles once the task does", async () => {
    const waited: Promise<unknown>[] = [];
    let finished = false;
    const task = new Promise<void>((resolve) =>
      setTimeout(() => {
        finished = true;
        resolve();
      }, 0),
    );

    runInBackground(
      contextWith((p) => waited.push(p)),
      task,
    );

    expect(waited).toHaveLength(1);
    await waited[0];
    expect(finished).toBe(true);
    expect(consoleError).not.toHaveBeenCalled();
  });

  it("hands waitUntil a promise that resolves even when the task rejects, logging the safe summary", async () => {
    const waited: Promise<unknown>[] = [];
    const secret = "push:0123456789abcdef";

    runInBackground(
      contextWith((p) => waited.push(p)),
      Promise.reject(new TypeError(`leaked ${secret}`)),
    );

    await expect(waited[0]).resolves.toBeUndefined();
    expect(consoleError).toHaveBeenCalledWith("PUSH_BACKGROUND_TASK_FAILED", {
      err: { name: "TypeError" },
    });
    expect(JSON.stringify(consoleError.mock.calls)).not.toContain(secret);
  });

  it("does not throw without an ExecutionContext and still runs and guards the task", async () => {
    let ran = false;
    const task = Promise.resolve().then(() => {
      ran = true;
    });

    expect(() => runInBackground(contextWithoutCtx(), task)).not.toThrow();
    await task;
    expect(ran).toBe(true);

    const rejected = Promise.reject(new Error("x"));
    expect(() => runInBackground(contextWithoutCtx(), rejected)).not.toThrow();
    await vi.waitFor(() =>
      expect(consoleError).toHaveBeenCalledWith("PUSH_BACKGROUND_TASK_FAILED", {
        err: { name: "Error" },
      }),
    );
  });
});
