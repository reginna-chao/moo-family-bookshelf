import type { Context, TypedResponse } from "hono";
import { createMiddleware } from "hono/factory";
import { KV_MIN_TTL_SECONDS } from "../kv/schema";
import { type Env, type RateLimitBindingName, isDevMode } from "../utils/env";
import { isPublicRoute, sensitiveBucketFor } from "../utils/routes";
import { jsonError, type ErrorBody } from "../utils/errors";

/** Standard rate limit: 60 req/min/IP */
const RATE_LIMIT_STANDARD = 60;

/** Strict rate limit for public routes: 10 req/min/IP */
const RATE_LIMIT_PUBLIC = 10;

/** Sensitive public routes: 3 req/min/IP — one value, two counters (see {@link rateLimitBucketFor}). */
const RATE_LIMIT_SENSITIVE = 3;

const TTL_SECONDS = 120;
const BUCKET_MS = 60000;

/** KV key prefix of one per-IP counter. Full key: `{prefix}:{ip}:{bucket}`. */
const PREFIX_STANDARD = "ratelimit";
const PREFIX_PUBLIC = "ratelimit:pub";
const PREFIX_SENSITIVE_ONBOARDING = "ratelimit:sens";
const PREFIX_SENSITIVE_LOOKUP = "ratelimit:sens:lookup";

/** Every per-IP counter prefix; `worker/tests/unit/kvBackupKeyParity.test.ts` keeps the KV backup allow-list in step with them. */
export const RATE_LIMIT_KEY_PREFIXES = [
  PREFIX_STANDARD,
  PREFIX_PUBLIC,
  PREFIX_SENSITIVE_ONBOARDING,
  PREFIX_SENSITIVE_LOOKUP,
] as const;
/** Per-userId counter prefix (`ratelimit:user:{scope}:{userId}[:{bucket}]`); same parity tripwire. */
export const PER_USER_RATE_LIMIT_KEY_PREFIX = "ratelimit:user";

/** The per-IP counter a request is charged against. */
export interface RateLimitBucket {
  /** KV key prefix; the full key is `{prefix}:{ip}:{minuteBucket}`. */
  prefix: string;
  /** Requests allowed per caller per minute. */
  limit: number;
}

/**
 * Pick the counter (key prefix + limit) for a request.
 *
 * Path-only, because the middleware runs before body parsing. Three tiers:
 * standard, public, and sensitive — and the sensitive tier keeps TWO counters at
 * the SAME limit, one for family create / join and one for `/api/auth/lookup`,
 * so a verified account's onboarding (2 lookups + 1 create/join within a minute)
 * cannot exhaust its own budget and leave no room for a retry. See
 * {@link sensitiveBucketFor} for the split's rationale.
 *
 * The nested prefixes cannot alias each other, on the binding path
 * (`{prefix}:{ip}`) and on the KV fallback (`{prefix}:{ip}:{bucket}`) alike.
 * The only variable part is the caller key, and {@link normalizeCallerIp} has a
 * CLOSED value range: a colon-free passthrough (an IPv4 literal, or
 * {@link UNKNOWN_CALLER_KEY}), a dotted quad, `hhhh:hhhh:hhhh:hhhh::/64`, or a
 * {@link RAW_CALLER_PREFIX}-prefixed literal. None of those is empty and none
 * begins with `sens:`, `lookup:` or `pub:`, so no caller key can carry a
 * shorter prefix's key into a longer prefix's space, nor stand in for the extra
 * non-empty segment the longer prefix always appends. The same closed range is
 * what keeps these keys clear of the per-userId ones — see
 * .claude/rules/backend.md → Service, middleware and KV invariants.
 */
export function rateLimitBucketFor(
  method: string,
  path: string,
): RateLimitBucket {
  const sensitive = sensitiveBucketFor(method, path);
  if (sensitive === "lookup") {
    return { prefix: PREFIX_SENSITIVE_LOOKUP, limit: RATE_LIMIT_SENSITIVE };
  }
  if (sensitive === "onboarding") {
    return {
      prefix: PREFIX_SENSITIVE_ONBOARDING,
      limit: RATE_LIMIT_SENSITIVE,
    };
  }
  if (isPublicRoute(method, path)) {
    return { prefix: PREFIX_PUBLIC, limit: RATE_LIMIT_PUBLIC };
  }
  return { prefix: PREFIX_STANDARD, limit: RATE_LIMIT_STANDARD };
}

/** Period of every native binding: the platform accepts only 10 or 60, and every limit here is per minute.
 *  Hourly scopes have none: KV, except `verify` / `verify-stepup` (Durable Object, services/attemptBudget.ts). */
const BINDING_PERIOD_SECONDS = 60;

/** Per-minute limit → binding name: the ONE place a binding is resolved by name (edit with wrangler.toml).
 *  Map + literal keys + key isolation: .claude/rules/backend.md → Service, middleware and KV invariants. */
const BINDING_BY_LIMIT: ReadonlyMap<number, RateLimitBindingName> = new Map([
  // 60/min — per-IP standard tier, per-userId `borrow-list`
  [60, "RATE_LIMIT_60_PER_MIN"],
  // 30/min — per-userId `bookshelf`, `borrow-update`
  [30, "RATE_LIMIT_30_PER_MIN"],
  // 10/min — per-IP public tier, per-userId `borrow-create`, `verify-burst`, `verify-stepup-burst`
  [10, "RATE_LIMIT_10_PER_MIN"],
  // 3/min — per-IP sensitive tier, BOTH buckets (onboarding + lookup), per-userId `borrow-batch`
  [3, "RATE_LIMIT_3_PER_MIN"],
] as const);

/** Binding name configured for (max, window), or null when there is none. */
function bindingNameForWindow(
  max: number,
  windowSec: number,
): RateLimitBindingName | null {
  if (windowSec !== BINDING_PERIOD_SECONDS) return null;
  return BINDING_BY_LIMIT.get(max) ?? null;
}

/**
 * The native Rate Limiting binding serving (max, window), or null.
 *
 * Null means "count this one in KV instead", for three distinct reasons — see
 * {@link warnMissingRateLimitBinding} for which of them is logged:
 *
 * 1. the window is not {@link BINDING_PERIOD_SECONDS}, i.e. every hourly scope
 *    — no binding exists for those by design;
 * 2. {@link BINDING_BY_LIMIT} names a binding for this per-minute limit, but
 *    the deployment does not carry it — a self-hoster whose wrangler.toml
 *    predates the rate limiting bindings;
 * 3. the limit is per-minute but absent from {@link BINDING_BY_LIMIT}, i.e. a
 *    tier's number was changed without adding its binding.
 *
 * Never throws: a missing binding must degrade to the KV counter, not 500 the
 * request. The one caller with no KV counter is {@link checkPerUserBurstLimit},
 * which reads null as "not limited".
 */
export function bindingForWindow(
  env: Env,
  max: number,
  windowSec: number,
): RateLimit | null {
  const name = bindingNameForWindow(max, windowSec);
  if (!name) return null;
  return env[name] ?? null;
}

/** Log `RATE_LIMIT_BINDING_MISSING` once per CHECK when a per-minute limit has no binding (missing or
 *  unmapped); hourly scopes stay silent. .claude/rules/backend.md → API Design (`bindingForWindow` null). */
function warnMissingRateLimitBinding(max: number, windowSec: number): void {
  // Hourly is KV by design (silent); an unmapped 60s limit is a config mistake and must be as loud
  // as a binding missing from the env.
  if (windowSec !== BINDING_PERIOD_SECONDS) return;
  const name = bindingNameForWindow(max, windowSec);
  console.error("RATE_LIMIT_BINDING_MISSING", {
    binding: name ?? `<unmapped:${max}/min>`,
  });
}

/** Message used by every RATE_LIMITED response, per-IP and per-userId alike. */
export const RATE_LIMITED_MESSAGE = "Too many requests";

/** Caller key used when no trusted client IP is available. */
export const UNKNOWN_CALLER_KEY = "unknown";

/**
 * Namespace for IPv6-ish input that could not be parsed. Keeps unparseable
 * values in their own key space so a crafted literal can never collide with a
 * real normalized `/64` bucket (which never starts with this prefix).
 */
export const RAW_CALLER_PREFIX = "raw:";

const HEXTET_COUNT = 8;
/** IPv6 caller keys are bucketed on the first 4 hextets (the /64 prefix). */
const PREFIX_HEXTETS = 4;

/** Parse a single IPv6 group ("1a2b") into a number, or null if malformed. */
function parseHextet(group: string): number | null {
  if (!/^[0-9a-f]{1,4}$/i.test(group)) return null;
  return parseInt(group, 16);
}

/** Parse a dotted-quad ("1.2.3.4") into the two hextets it occupies. */
function parseDottedQuad(quad: string): number[] | null {
  const octets = quad.split(".");
  if (octets.length !== 4) return null;
  if (!octets.every((o) => /^\d{1,3}$/.test(o) && Number(o) <= 255))
    return null;
  const n = octets.map(Number);
  return [(n[0] << 8) | n[1], (n[2] << 8) | n[3]];
}

/** Parse one side of a `::` split into hextets. Empty segment yields []. */
function parseHextetGroups(segment: string): number[] | null {
  if (segment === "") return [];
  const groups = segment.split(":");
  const hextets: number[] = [];
  for (let i = 0; i < groups.length; i++) {
    // Only the final group may be an embedded IPv4 literal (e.g. ::ffff:1.2.3.4)
    if (i === groups.length - 1 && groups[i].includes(".")) {
      const quad = parseDottedQuad(groups[i]);
      if (!quad) return null;
      hextets.push(...quad);
      continue;
    }
    const hextet = parseHextet(groups[i]);
    if (hextet === null) return null;
    hextets.push(hextet);
  }
  return hextets;
}

/** Expand an IPv6 literal (incl. `::` compression) into 8 hextets, or null. */
function expandIpv6(ip: string): number[] | null {
  const halves = ip.split("::");
  if (halves.length > 2) return null;

  const head = parseHextetGroups(halves[0]);
  const tail = halves.length === 2 ? parseHextetGroups(halves[1]) : [];
  if (!head || !tail) return null;

  const missing = HEXTET_COUNT - head.length - tail.length;
  // Without "::" the literal must already be complete; with it, at least one
  // zero group must be compressed away.
  if (halves.length === 1) return missing === 0 ? head : null;
  if (missing < 1) return null;

  return [...head, ...new Array<number>(missing).fill(0), ...tail];
}

/** Render hextets 6-7 of an IPv4-mapped address back as a dotted quad. */
function mappedIpv4(hextets: number[]): string {
  const [hi, lo] = [hextets[6], hextets[7]];
  return `${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`;
}

/** True for ::ffff:a.b.c.d (IPv4-mapped IPv6). */
function isIpv4Mapped(hextets: number[]): boolean {
  return hextets.slice(0, 5).every((h) => h === 0) && hextets[5] === 0xffff;
}

/**
 * Normalize a client IP into a stable caller key.
 *
 * - IPv4 (and the `unknown` fallback) pass through unchanged.
 * - IPv4-mapped IPv6 collapses to its embedded IPv4, so `::ffff:1.2.3.4` and
 *   `1.2.3.4` share one bucket.
 * - Any other IPv6 collapses to its /64 prefix, rendered `h:h:h:h::/64` with
 *   zero-padded lowercase hextets, so all abbreviations of one address agree.
 * - Unparseable input keeps its own value, `raw:`-prefixed, rather than being
 *   merged into a shared bucket.
 */
export function normalizeCallerIp(ip: string): string {
  if (!ip.includes(":")) return ip;

  const hextets = expandIpv6(ip);
  // Prefix keeps unparseable input out of the normalized bucket namespace, so a
  // crafted literal can never alias a real /64 bucket.
  if (!hextets) return `${RAW_CALLER_PREFIX}${ip}`;
  if (isIpv4Mapped(hextets)) return mappedIpv4(hextets);

  const prefix = hextets
    .slice(0, PREFIX_HEXTETS)
    .map((h) => h.toString(16).padStart(4, "0"))
    .join(":");
  return `${prefix}::/64`;
}

/**
 * Trusted caller identity for per-caller counters (rate limits, verification
 * failure accounting).
 *
 * Only trust cf-connecting-ip (set by Cloudflare edge, not spoofable).
 *
 * The address is normalized before use: IPv6 callers are bucketed by their /64
 * prefix, because a residential IPv6 subscriber holds at least a /64 and
 * privacy extensions let the client rotate its interface identifier at will —
 * keying on the full address would hand out a fresh verification-failure budget
 * on every request. /64 is the smallest block an ISP assigns to a single
 * subscriber site, so it is the narrowest key a client cannot rotate out of.
 *
 * Note: this deliberately also coarsens the per-IP `rateLimit` middleware's key
 * granularity for IPv6 callers — the same rotation bypass exists there, and
 * closing it is intended.
 */
export function getCallerIp(c: Context<{ Bindings: Env }>): string {
  const ip = c.req.header("cf-connecting-ip");
  return ip ? normalizeCallerIp(ip) : UNKNOWN_CALLER_KEY;
}

/** Verdict of one charge against the KV-backed per-IP counter. */
type IpCounterVerdict =
  { limited: false; remaining: number } | { limited: true; retryAfter: number };

/** KV per-IP counter `{prefix}:{ip}:{bucket}` — the missing-binding FALLBACK: one put (TTL 120s) when admitted,
 *  none when refused. Non-atomic, sequential traffic only: .claude/rules/backend.md → API Design. */
async function chargeIpCounterInKv(
  kv: KVNamespace,
  prefix: string,
  ip: string,
  limit: number,
): Promise<IpCounterVerdict> {
  const now = Date.now();
  const minuteBucket = Math.floor(now / BUCKET_MS);
  const key = `${prefix}:${ip}:${minuteBucket}`;

  const current = await kv.get(key);
  const count = current ? parseInt(current, 10) : 0;

  if (count >= limit) {
    const retryAfter = Math.max(
      1,
      Math.ceil(((minuteBucket + 1) * BUCKET_MS - now) / 1000),
    );
    return { limited: true, retryAfter };
  }

  await kv.put(key, String(count + 1), { expirationTtl: TTL_SECONDS });
  return { limited: false, remaining: limit - count - 1 };
}

/** The 429 of both per-IP paths, so body and headers cannot drift. `extraHeaders` carries
 *  `X-RateLimit-Remaining`, which only the KV path can report. */
function ipRateLimitedResponse(
  c: Context<{ Bindings: Env }>,
  limit: number,
  retryAfter: number,
  extraHeaders: Record<string, string> = {},
): Response {
  return c.json(
    {
      error: {
        code: "RATE_LIMITED",
        message: RATE_LIMITED_MESSAGE,
        retryAfter,
      },
    },
    429,
    {
      "Retry-After": String(retryAfter),
      "X-RateLimit-Limit": String(limit),
      ...extraHeaders,
    },
  );
}

/**
 * Per-IP rate limit, one of three tiers (see {@link rateLimitBucketFor}).
 *
 * Counting normally runs on Cloudflare's native Rate Limiting binding, which
 * costs zero KV operations. Its semantics, accepted deliberately in exchange
 * for that (documented in docs/architecture.md → 已接受的殘餘風險):
 *
 * - per Cloudflare LOCATION, not global, and eventually consistent — the
 *   platform calls it permissive by design, so it is a brake on abuse, not a
 *   hard bound. Same posture the KV counters had, for a different reason;
 * - no remaining count is exposed, so `X-RateLimit-Remaining` is omitted on
 *   this path (`X-RateLimit-Limit` is still sent);
 * - no reset time is exposed either, so `retryAfter` is the configured period
 *   ({@link BINDING_PERIOD_SECONDS}) rather than the time left in a bucket.
 *
 * When the deployment carries no binding for this tier — a self-hoster whose
 * wrangler.toml predates the rate limiting bindings — the request falls back
 * to {@link chargeIpCounterInKv}, which keeps the previous behavior including
 * both `X-RateLimit-*` headers, and logs `RATE_LIMIT_BINDING_MISSING`.
 */
export const rateLimit = createMiddleware<{ Bindings: Env }>(
  async (c, next) => {
    // Skip rate limiting in dev mode (local wrangler dev / E2E tests)
    if (isDevMode(c.env)) {
      await next();
      return;
    }

    const ip = getCallerIp(c);
    const { prefix, limit } = rateLimitBucketFor(c.req.method, c.req.path);

    const binding = bindingForWindow(c.env, limit, BINDING_PERIOD_SECONDS);
    if (binding) {
      // Key omits the minute bucket: the binding owns the window. Tiers stay
      // isolated because each keeps its own prefix.
      const { success } = await binding.limit({ key: `${prefix}:${ip}` });
      if (!success) {
        return ipRateLimitedResponse(c, limit, BINDING_PERIOD_SECONDS);
      }
      c.header("X-RateLimit-Limit", String(limit));
      await next();
      return;
    }

    warnMissingRateLimitBinding(limit, BINDING_PERIOD_SECONDS);

    const verdict = await chargeIpCounterInKv(c.env.KV, prefix, ip, limit);
    if (verdict.limited) {
      return ipRateLimitedResponse(c, limit, verdict.retryAfter, {
        "X-RateLimit-Remaining": "0",
      });
    }

    c.header("X-RateLimit-Limit", String(limit));
    c.header("X-RateLimit-Remaining", String(verdict.remaining));

    await next();
  },
);

/** Options shared by the per-userId counter and its Hono wrapper. */
export interface PerUserRateLimitOptions {
  userId: string;
  /** Counter namespace, e.g. "verify" or "put-books". Keeps counters independent. */
  scope: string;
  max: number;
  /** Window length in seconds. MUST be > 0 — a non-positive window makes the
   *  bucket index (and `retryAfter`) degenerate in {@link peekPerUserRateLimit}. */
  windowSec: number;
}

/** Verdict of a per-userId counter check. `retryAfter` is in whole seconds. */
export type PerUserRateLimitVerdict =
  { limited: false } | { limited: true; retryAfter: number };

/**
 * One read of a per-userId counter: the verdict, plus everything needed to
 * charge the SAME window afterwards.
 *
 * Exists so a caller that only wants to charge SOME outcomes (the verification
 * gate's KV fallback, `services/attemptBudget.ts`, charges wrong guesses only)
 * still costs exactly one KV read and at most one KV write per request — the
 * count observed here is reused for the write instead of being read again.
 */
export interface PerUserRateLimitReading {
  verdict: PerUserRateLimitVerdict;
  /** Counter key of the window that was read. */
  key: string;
  /** Count observed at read time. */
  count: number;
  /** Window length in seconds; determines the counter TTL on write (clamped up
   *  to the KV 60s floor in {@link chargePerUserRateLimit}). */
  windowSec: number;
}

/** KV key and bucket index of the window `now` falls in: `ratelimit:user:{scope}:{userId}:{bucket}`. */
function perUserWindowKey(
  opts: { userId: string; scope: string; windowSec: number },
  now: number,
): { key: string; bucket: number } {
  const bucket = Math.floor(now / (opts.windowSec * 1000));
  return {
    key: `${PER_USER_RATE_LIMIT_KEY_PREFIX}:${opts.scope}:${opts.userId}:${bucket}`,
    bucket,
  };
}

/**
 * Read a per-userId counter WITHOUT charging it, KV-only (no Hono `Context`).
 *
 * This is the single implementation of the counter key/verdict derivation:
 * {@link consumePerUserRateLimit}, the `Context`-aware
 * {@link enforcePerUserRateLimit} wrapper, and the verification gate's KV
 * fallback (`reserveAttempt` in `services/attemptBudget.ts`, used when the
 * Durable Object binding is missing or fails) all go through it, so none of
 * them can drift apart. Pure read — pair it with
 * {@link chargePerUserRateLimit} to actually consume a slot.
 *
 * Does NOT consult DEV_MODE — that gating belongs to the callers, which own the
 * `Env`.
 */
export async function peekPerUserRateLimit(
  kv: KVNamespace,
  opts: PerUserRateLimitOptions,
): Promise<PerUserRateLimitReading> {
  const windowMs = opts.windowSec * 1000;
  const now = Date.now();
  const { key, bucket } = perUserWindowKey(opts, now);

  const current = await kv.get(key);
  const count = current ? parseInt(current, 10) : 0;
  const windowSec = opts.windowSec;

  if (count >= opts.max) {
    const retryAfter = Math.max(
      1,
      Math.ceil(((bucket + 1) * windowMs - now) / 1000),
    );
    return { verdict: { limited: true, retryAfter }, key, count, windowSec };
  }

  return { verdict: { limited: false }, key, count, windowSec };
}

/**
 * Charge one slot against the window described by `reading`.
 *
 * Side effect: writes `ratelimit:user:{scope}:{userId}:{bucket}` (TTL = 2
 * windows, clamped up to the KV 60s floor). Call it only for a reading whose
 * verdict was `limited: false` — a rejected request must not extend the window.
 *
 * The clamp is defensive: every caller today passes `windowSec >= 60`, but a
 * future window under 30s would derive a TTL real KV rejects, turning an
 * admitted request into a 500 — and inside the gate's wrong-guess `Promise.all`
 * (`validateVerification` → `settleWrongGuess`) that throw would silently stop
 * the verification attempt budgets' KV fallback from counting.
 *
 * Known limitation: KV get-then-put is not atomic, and the read happened in
 * {@link peekPerUserRateLimit}. Requests fired in parallel all observe the same
 * pre-write count, so a burst can exceed `max` by as much as the caller's own
 * concurrency — there is no fixed overshoot factor. This applies to every
 * counter still on KV: the hourly scopes (`verify-write`, `verify-set`,
 * `put-books`, `family-prefs`, `new-book-default`, `account-settings`,
 * `family-write`, `public-shelf`), `verify` / `verify-stepup` whenever they
 * fall back to KV (no `ATTEMPT_BUDGET` binding, or the Durable Object failed —
 * normally they are counted there, `services/attemptBudget.ts`) and the missing-binding
 * fallback in {@link chargeIpCounterInKv}. The per-minute scopes normally
 * bypass this path entirely — see {@link bindingForWindow}.
 */
export async function chargePerUserRateLimit(
  kv: KVNamespace,
  reading: PerUserRateLimitReading,
): Promise<void> {
  await kv.put(reading.key, String(reading.count + 1), {
    expirationTtl: Math.max(KV_MIN_TTL_SECONDS, reading.windowSec * 2),
  });
}

/**
 * Delete the current window's counter of a per-userId scope, without reading it.
 * Earlier windows expire on their own TTL.
 *
 * Side effect: deletes `ratelimit:user:{scope}:{userId}:{bucket}`. A KV failure
 * propagates; the caller decides whether it may fail open.
 */
export async function deletePerUserRateLimitWindow(
  kv: KVNamespace,
  opts: { userId: string; scope: string; windowSec: number },
): Promise<void> {
  const { key } = perUserWindowKey(opts, Date.now());
  await kv.delete(key);
}

/**
 * Count one request against a per-userId ceiling: peek, then charge when the
 * request is admitted. A rejected request does not extend the window.
 *
 * The single-shot form used by every caller that charges EVERY request (the
 * user / borrow / bookshelf / public-shelf / verify-write / verify-set /
 * family-write limits via {@link enforcePerUserRateLimit}, for whichever of them lands on
 * the KV path). Callers that charge only some outcomes use
 * {@link peekPerUserRateLimit} + {@link chargePerUserRateLimit} directly.
 */
export async function consumePerUserRateLimit(
  kv: KVNamespace,
  opts: PerUserRateLimitOptions,
): Promise<PerUserRateLimitVerdict> {
  const reading = await peekPerUserRateLimit(kv, opts);
  if (reading.verdict.limited) return reading.verdict;

  await chargePerUserRateLimit(kv, reading);
  return reading.verdict;
}

/**
 * Per-userId rate limit helper (distinct from the per-IP `rateLimit` middleware).
 *
 * Enforces a configurable ceiling on requests tied to an identifier (typically
 * the authenticated userId) to prevent single-account abuse across rotating IPs.
 * Returns a typed 429 JSON response when the limit is exceeded, otherwise
 * increments the counter and returns `null` to let the handler proceed. The
 * return type is the concrete `TypedResponse<..., 429, "json">` produced by
 * `c.json(...)`, so callers can `return` it directly without a cast — the
 * status literal lets it satisfy an OpenAPIHono handler's declared 429 response.
 *
 * Two counting paths, same 429 body. A per-minute scope with its binding
 * configured is counted by Cloudflare's native Rate Limiting binding at zero KV
 * cost, and answers `retryAfter` = the window, since the binding exposes no
 * reset time (semantics and the trade-off: {@link rateLimit}). Everything else
 * — every hourly scope, plus a per-minute scope on a deployment without the
 * binding — goes through {@link consumePerUserRateLimit} exactly as before.
 * This wrapper adds the DEV_MODE bypass, the path choice, and the HTTP
 * rendering; it never counts anything itself.
 */
export async function enforcePerUserRateLimit(
  c: Context<{ Bindings: Env }>,
  opts: PerUserRateLimitOptions,
): Promise<(Response & TypedResponse<ErrorBody, 429, "json">) | null> {
  if (isDevMode(c.env)) return null;

  const binding = bindingForWindow(c.env, opts.max, opts.windowSec);
  if (binding) {
    // The KV counter's key minus the window bucket the binding owns; the scope keeps counters
    // independent when two scopes share a binding (same limit).
    const { success } = await binding.limit({
      key: `${PER_USER_RATE_LIMIT_KEY_PREFIX}:${opts.scope}:${opts.userId}`,
    });
    if (success) return null;

    return jsonError(c, 429, "RATE_LIMITED", RATE_LIMITED_MESSAGE, {
      retryAfter: opts.windowSec,
    });
  }

  warnMissingRateLimitBinding(opts.max, opts.windowSec);

  const verdict = await consumePerUserRateLimit(c.env.KV, opts);
  if (!verdict.limited) return null;

  return jsonError(c, 429, "RATE_LIMITED", RATE_LIMITED_MESSAGE, {
    retryAfter: verdict.retryAfter,
  });
}

/**
 * Per-minute per-userId check on the native binding ONLY — never KV, so it can
 * neither fail on a KV write nor add a KV operation to the caller's request.
 *
 * Unlike {@link enforcePerUserRateLimit} it has no KV fallback: a get-then-put
 * counter would not hold back parallel requests, which is this check's one job.
 * Used by the verification gate (`validateVerification`), which has its own hourly
 * budget (Durable Object, KV fallback — `services/attemptBudget.ts`) behind it.
 *
 * - `DEV_MODE` ⇒ not limited.
 * - No binding ⇒ logs `RATE_LIMIT_BINDING_MISSING`, not limited.
 * - Binding throws ⇒ logs the event name only (the error may echo the key, which
 *   carries the userId, #357), not limited.
 * - Refused ⇒ `retryAfter` = the window, since the binding exposes no reset time.
 *
 * Same semantics as every binding path (per location, permissive): not a hard
 * bound. See .claude/rules/backend.md → API Design.
 */
export async function checkPerUserBurstLimit(
  env: Env,
  opts: PerUserRateLimitOptions,
): Promise<PerUserRateLimitVerdict> {
  if (isDevMode(env)) return { limited: false };

  const binding = bindingForWindow(env, opts.max, opts.windowSec);
  if (!binding) {
    warnMissingRateLimitBinding(opts.max, opts.windowSec);
    return { limited: false };
  }

  try {
    const { success } = await binding.limit({
      key: `${PER_USER_RATE_LIMIT_KEY_PREFIX}:${opts.scope}:${opts.userId}`,
    });
    return success
      ? { limited: false }
      : { limited: true, retryAfter: opts.windowSec };
  } catch {
    console.error("PER_USER_BURST_CHECK_FAILED");
    return { limited: false };
  }
}
