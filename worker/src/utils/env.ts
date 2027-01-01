import type { AttemptBudgetObject } from "../durable/attemptBudgetObject";
import {
  decodeBase64Url,
  encodeBase64Url,
} from "../services/webPush/base64url";

/**
 * Names of the native Rate Limiting bindings, one per distinct per-minute limit
 * in use. Declared as a union so the limit -> binding table in
 * `middleware/rateLimit.ts` can index `Env` without a cast, and so adding a
 * limit is a compile error until the binding field exists here too.
 */
export type RateLimitBindingName =
  | "RATE_LIMIT_60_PER_MIN"
  | "RATE_LIMIT_30_PER_MIN"
  | "RATE_LIMIT_10_PER_MIN"
  | "RATE_LIMIT_3_PER_MIN";

export interface Env {
  KV: KVNamespace;
  DEV_MODE?: string;
  /** Auto-injected by Cloudflare with the Worker's script name. Undefined in local wrangler dev. */
  CF_WORKER?: string;
  /** Server-side key for PIN / pattern hashes (verify record v2). A Worker secret (`wrangler secret put`,
   *  or `.dev.vars` locally), never in wrangler.toml. Read through {@link getVerifyPepper}. */
  VERIFY_PEPPER?: string;
  /** Web Push VAPID key pair (base64url: 65-byte uncompressed public point, 32-byte private scalar) and its
   *  `https:` / `mailto:` contact. Worker secrets; all three unset = no push. Read through {@link getVapidConfig}. */
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  VAPID_SUBJECT?: string;

  // Native Rate Limiting bindings, OPTIONAL: an older self-hosted wrangler.toml lacks them and rateLimit.ts
  // falls back to KV. `RateLimit` is ambient (@cloudflare/workers-types >= 4.20241230, tsconfig `types`).

  /** 60 req/min: per-IP standard tier + per-userId `borrow-list`. */
  RATE_LIMIT_60_PER_MIN?: RateLimit;
  /** 30 req/min: per-userId `bookshelf` + `borrow-update`. */
  RATE_LIMIT_30_PER_MIN?: RateLimit;
  /** 10 req/min: per-IP public tier + per-userId `borrow-create`. */
  RATE_LIMIT_10_PER_MIN?: RateLimit;
  /** 3 req/min: per-IP sensitive tier, both buckets (onboarding + lookup) + per-userId `borrow-batch`. */
  RATE_LIMIT_3_PER_MIN?: RateLimit;

  /** The verification gate's two hourly attempt budgets, one object per budget; used only by
   *  `services/attemptBudget.ts`. OPTIONAL: without it those budgets fall back to the KV counter. */
  ATTEMPT_BUDGET?: DurableObjectNamespace<AttemptBudgetObject>;
}

/**
 * The configured `VERIFY_PEPPER`, trimmed; `null` when unset or blank. A
 * `null` pepper keeps PIN / pattern hashing on v1 (`hashSecret`), so a Worker
 * without the secret behaves exactly as before it existed.
 */
export function getVerifyPepper(env: Env): string | null {
  const pepper = env.VERIFY_PEPPER?.trim();
  return pepper ? pepper : null;
}

/** A usable VAPID configuration: both keys canonical unpadded base64url, checked by {@link getVapidConfig}. */
export interface VapidConfig {
  publicKey: string;
  privateKey: string;
  subject: string;
}

/** Decode a pasted key in base64url or standard base64 (`+` `/`), padded or not; `null` if it does not decode. */
function decodePastedKey(raw: string): Uint8Array | null {
  return decodeBase64Url(raw.replace(/\+/g, "-").replace(/\//g, "_"));
}

/**
 * The configured VAPID keys and subject, trimmed; `null` unless all three are
 * non-blank, the public key (base64url or standard base64, padded or not)
 * decodes to a 65-byte uncompressed P-256 point (first byte `0x04`) and the
 * private key to 32 bytes. Both keys come back re-encoded as canonical unpadded
 * base64url, the only form the PWA accepts and the JWK `d` requires. A `null`
 * config turns push off entirely: no route accepts a subscription and no
 * borrow event performs any KV operation for it.
 */
export function getVapidConfig(env: Env): VapidConfig | null {
  const rawPublic = env.VAPID_PUBLIC_KEY?.trim();
  const rawPrivate = env.VAPID_PRIVATE_KEY?.trim();
  const subject = env.VAPID_SUBJECT?.trim();
  if (!rawPublic || !rawPrivate || !subject) return null;
  const publicPoint = decodePastedKey(rawPublic);
  const privateScalar = decodePastedKey(rawPrivate);
  if (publicPoint?.length !== 65 || publicPoint[0] !== 0x04) return null;
  if (privateScalar?.length !== 32) return null;
  return {
    publicKey: encodeBase64Url(publicPoint),
    privateKey: encodeBase64Url(privateScalar),
    subject,
  };
}

/** Production Worker names — DEV_MODE is forcibly ignored for these. Self-hosters deploying under a
 *  custom name: add it here for the same protection. */
const PRODUCTION_WORKER_NAMES = ["moo-family-bookshelf"];

/**
 * Runtime guard: returns true only if DEV_MODE is set AND the Worker
 * is NOT running under a production name. Prevents accidental exposure
 * if someone mistakenly adds DEV_MODE to the production environment.
 *
 * When CF_WORKER is undefined (e.g. local wrangler dev), the function
 * assumes a dev context and returns true — this is intentional, since
 * local development always needs dev-mode features like relaxed CORS.
 */
export function isDevMode(env: Env): boolean {
  if (env.DEV_MODE !== "1") return false;
  // CF_WORKER is auto-injected by Cloudflare with the Worker's script name.
  // In local wrangler dev it may be undefined — treat as dev.
  const workerName = env.CF_WORKER;
  if (!workerName) return true;
  return !PRODUCTION_WORKER_NAMES.includes(workerName);
}
