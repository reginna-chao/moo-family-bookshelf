import type { Context } from "hono";
import { summarizeErrorForLog } from "./errorLog";

/**
 * Let `task` outlive the response: handed to `executionCtx.waitUntil` when the
 * request has an ExecutionContext. Hono's `c.executionCtx` getter throws when
 * none was passed (`app.request()` in tests); the task then runs unattached. A
 * rejection is logged as `PUSH_BACKGROUND_TASK_FAILED` (summary only, #480).
 */
export function runInBackground(c: Context, task: Promise<void>): void {
  const guarded = task.catch((e: unknown) => {
    console.error("PUSH_BACKGROUND_TASK_FAILED", {
      err: summarizeErrorForLog(e),
    });
  });
  try {
    c.executionCtx.waitUntil(guarded);
  } catch {
    // No ExecutionContext: `guarded` already runs and cannot reject.
  }
}
