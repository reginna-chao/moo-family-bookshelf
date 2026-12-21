/** Web Push fixtures for the push suites — key material, the VAPID env, a stored entry builder,
 *  a `fetch` recorder and an ExecutionContext stub. Rationale: each export's JSDoc. */
import { vi } from "vitest";
import type { PushSubscriptionEntry } from "../../src/kv/schema";
import {
  decodeBase64Url,
  encodeBase64Url,
} from "../../src/services/webPush/base64url";

/**
 * RFC 8291 Appendix A key material (base64url, unpadded). `AS_*` is the
 * application server's ECDH pair and `UA_*` the user agent's; both are plain
 * P-256 points, so the `AS_*` pair doubles as a valid VAPID (ES256) key pair and
 * `UA_PUBLIC` / `AUTH_SECRET` as a valid stored subscription. Reusing published
 * vectors keeps every suite deterministic without generating keys at runtime.
 */
export const RFC8291 = {
  plaintext: "V2hlbiBJIGdyb3cgdXAsIEkgd2FudCB0byBiZSBhIHdhdGVybWVsb24",
  asPrivate: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw",
  asPublic:
    "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8",
  uaPrivate: "q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94",
  uaPublic:
    "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
  salt: "DGv6ra1nlYgDCS1FRnbzlw",
  authSecret: "BTBZMqHH6r4Tts7J_aSIgg",
  body: "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
} as const;

export const VAPID_SUBJECT = "mailto:push@example.com";

/**
 * The three VAPID secrets `getVapidConfig` needs, built from {@link RFC8291}'s
 * `AS_*` pair. Spread into a request env to turn push on; omit to leave it off
 * (a server with no keys, the default of every other suite).
 */
export function vapidEnv(): {
  VAPID_PUBLIC_KEY: string;
  VAPID_PRIVATE_KEY: string;
  VAPID_SUBJECT: string;
} {
  return {
    VAPID_PUBLIC_KEY: RFC8291.asPublic,
    VAPID_PRIVATE_KEY: RFC8291.asPrivate,
    VAPID_SUBJECT,
  };
}

/** An FCM endpoint, unique per `n`; the allowlist accepts its host. */
export function fcmEndpoint(n: number | string): string {
  return `https://fcm.googleapis.com/fcm/send/device-${n}`;
}

/** The `tokenHash` {@link pushEntry} gives an entry by default: well-formed, and the hash of no real token. */
export const PUSH_TOKEN_HASH = "ab".repeat(32);

/**
 * A stored `push:` entry with valid keys; `refreshedAt` / `createdAt` default to
 * `at` (now). Nothing is delivered to it until `token:{tokenHash}` exists and
 * names the notified user. One hash belongs to one user, so a suite with two
 * users overrides `tokenHash` per user instead of sharing the default.
 */
export function pushEntry(
  endpoint: string,
  at: string = new Date().toISOString(),
  overrides: Partial<PushSubscriptionEntry> = {},
): PushSubscriptionEntry {
  return {
    endpoint,
    p256dh: RFC8291.uaPublic,
    auth: RFC8291.authSecret,
    tokenHash: PUSH_TOKEN_HASH,
    createdAt: at,
    refreshedAt: at,
    ...overrides,
  };
}

/** One POST the stubbed `fetch` received. */
export interface PushCall {
  url: string;
  init: RequestInit;
}

/**
 * Replace the global `fetch` (which `sendWebPush` reaches through its default
 * parameter) with a recorder answering `respond(url)` — a status, or a thrown
 * error. Call `vi.unstubAllGlobals()` in `afterEach`. Production never fetches
 * anything else on the borrow path, so every recorded call is a push delivery.
 */
export function stubPushFetch(
  respond: (url: string) => number | Error = () => 201,
): PushCall[] {
  const calls: PushCall[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : String(input);
      calls.push({ url, init: init ?? {} });
      const outcome = respond(url);
      if (outcome instanceof Error) throw outcome;
      return new Response(null, { status: outcome });
    }),
  );
  return calls;
}

/** Decode a base64url fixture, throwing on a typo instead of returning `null`. */
export function b64(value: string): Uint8Array {
  const out = decodeBase64Url(value);
  if (!out) throw new Error(`bad base64url fixture ${value}`);
  return out;
}

const concat = (...parts: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};

/** Import a raw P-256 public point plus its private scalar as an ECDH key pair (via JWK). */
export async function importEcdhPair(
  publicB64: string,
  privateB64: string,
): Promise<CryptoKeyPair> {
  const point = b64(publicB64);
  const jwk: JsonWebKey = {
    kty: "EC",
    crv: "P-256",
    x: encodeBase64Url(point.subarray(1, 33)),
    y: encodeBase64Url(point.subarray(33, 65)),
  };
  const algorithm = { name: "ECDH", namedCurve: "P-256" };
  return {
    publicKey: await crypto.subtle.importKey("jwk", jwk, algorithm, true, []),
    privateKey: await crypto.subtle.importKey(
      "jwk",
      { ...jwk, d: privateB64 },
      algorithm,
      false,
      ["deriveBits"],
    ),
  };
}

async function hkdf(
  salt: Uint8Array,
  ikm: Uint8Array,
  info: Uint8Array,
  length: number,
): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", ikm, "HKDF", false, [
    "deriveBits",
  ]);
  return new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "HKDF", hash: "SHA-256", salt, info },
      key,
      length * 8,
    ),
  );
}

/**
 * Decrypt an `aes128gcm` Web Push body the way the user agent of
 * {@link RFC8291} would (RFC 8291 §3.4 + RFC 8188, written from the RFC's
 * receiver steps, independently of `services/webPush/encrypt.ts`), returning
 * the record plaintext INCLUDING its trailing 0x02 delimiter. Every stored
 * fixture entry ({@link pushEntry}) uses that user agent's keys, so a suite can
 * read back exactly what a delivery carried.
 */
export async function decryptPushBody(body: Uint8Array): Promise<Uint8Array> {
  const salt = body.subarray(0, 16);
  const idlen = body[20];
  const asPublic = body.subarray(21, 21 + idlen);
  const ciphertext = body.subarray(21 + idlen);
  const ua = await importEcdhPair(RFC8291.uaPublic, RFC8291.uaPrivate);
  const asKey = await crypto.subtle.importKey(
    "raw",
    asPublic,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );
  const algorithm = { name: "ECDH", public: asKey };
  const ecdh = new Uint8Array(
    await crypto.subtle.deriveBits(algorithm, ua.privateKey, 256),
  );
  const enc = new TextEncoder();
  const ikm = await hkdf(
    b64(RFC8291.authSecret),
    ecdh,
    concat(enc.encode("WebPush: info\0"), b64(RFC8291.uaPublic), asPublic),
    32,
  );
  const cek = await hkdf(
    salt,
    ikm,
    enc.encode("Content-Encoding: aes128gcm\0"),
    16,
  );
  const nonce = await hkdf(
    salt,
    ikm,
    enc.encode("Content-Encoding: nonce\0"),
    12,
  );
  const key = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, [
    "decrypt",
  ]);
  return new Uint8Array(
    await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: nonce },
      key,
      ciphertext,
    ),
  );
}

/** The JSON a delivery carried: {@link decryptPushBody} minus the 0x02 delimiter. */
export async function decryptPushJson(body: Uint8Array): Promise<unknown> {
  const plain = await decryptPushBody(body);
  return JSON.parse(new TextDecoder().decode(plain.subarray(0, -1)));
}

/** The decoded `aud` claim of a `vapid t=<JWT>, k=…` header. */
export function vapidAudience(authorization: string): string {
  const jwt = /^vapid t=([^,\s]+),/.exec(authorization)?.[1] ?? "";
  const claims = jwt.split(".")[1] ?? "";
  return (JSON.parse(new TextDecoder().decode(b64(claims))) as { aud: string })
    .aud;
}

/**
 * An ExecutionContext whose `waitUntil` collects the promises a request hands
 * it; `settle()` awaits every one so far. Pass `ctx` as `app.request`'s fourth
 * argument: without one Hono's `c.executionCtx` throws and `runInBackground`
 * runs the task unattached, which a test could not await.
 */
export function createExecutionCtx(): {
  ctx: ExecutionContext;
  waited: Promise<unknown>[];
  settle: () => Promise<void>;
} {
  const waited: Promise<unknown>[] = [];
  const ctx = {
    waitUntil: (promise: Promise<unknown>) => {
      waited.push(promise);
    },
    passThroughOnException: () => {},
    props: {},
  } as unknown as ExecutionContext;
  return {
    ctx,
    waited,
    settle: async () => {
      await Promise.all(waited);
    },
  };
}
