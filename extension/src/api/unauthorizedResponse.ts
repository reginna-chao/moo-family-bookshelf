/** The envelopes `transport.ts` answers with when a 401 is not retried or a GET is not sent at all,
 *  split out of it to keep it under its line cap. See docs/architecture.md → 認證更新與冷卻. */

import { buildRateLimitMessage } from "./rateLimitMessage";
import { synthesizeError } from "./synthesizedError";
import { AUTH_REFRESH_RATE_LIMITED, type ApiResponse } from "./types";

/** The server's own 401 error, or a generic one when its envelope carried none. */
export function unauthorizedFailure<T>(json: ApiResponse<T>): ApiResponse<T> {
  return {
    error: json.error ?? {
      code: "UNAUTHORIZED",
      message: "Authentication failed",
    },
  };
}

/** A GET that waited until its client was on another server; `NETWORK_ERROR`, as it got no reply either. */
export function serverLeftFailure(): ApiResponse<never> {
  return {
    error: { code: "NETWORK_ERROR", message: "not sent: the server changed" },
  };
}

/** Rate-limited recovery: a client-synthesized localized error, not the raw English 401 — its
 *  own code + marker let the UI show it verbatim. docs/architecture.md → 認證更新與冷卻. */
export function rateLimitedFailure<T>(
  cooldownUntil: number | undefined,
): ApiResponse<T> {
  return {
    error: synthesizeError(
      AUTH_REFRESH_RATE_LIMITED,
      buildRateLimitMessage(cooldownUntil),
    ),
  };
}
