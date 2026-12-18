import { describe, it, expect } from "vitest";
import {
  decodeBase64Url,
  encodeBase64Url,
} from "../../src/services/webPush/base64url";
import { buildVapidAuthorization } from "../../src/services/webPush/vapid";
import { getVapidConfig, type Env } from "../../src/utils/env";
import { RFC8291, VAPID_SUBJECT, vapidEnv } from "../helpers/push";

/**
 * VAPID (`services/webPush/vapid.ts`, RFC 8292) and the configuration that
 * switches push on (`getVapidConfig`, `utils/env.ts`).
 *
 * `buildVapidAuthorization` answers `vapid t=<JWT>, k=<public key>`. The JWT is
 * checked the way a push service checks it: split, decode, and verify the ES256
 * signature with the advertised public key `k` (Web Crypto's r ‖ s form, which
 * is the JWS form). `exp` must stay within RFC 8292's 24-hour cap; this server
 * uses 12 hours.
 *
 * `getVapidConfig` is the single switch: `null` turns every push path off (no
 * route accepts a subscription, no borrow event reads KV), so each way the three
 * secrets can be unusable must read as `null`, never as a half config. A key
 * pasted as standard base64 (`+` `/`) or with `=` padding is accepted and comes
 * back as canonical unpadded base64url, the only form the PWA accepts.
 */

const NOW_SEC = 1_765_000_000;
const AUDIENCE = "https://fcm.googleapis.com";

function config() {
  const cfg = getVapidConfig({ ...vapidEnv() } as unknown as Env);
  if (!cfg) throw new Error("fixture config must be valid");
  return cfg;
}

function decodeJson(segment: string): unknown {
  return JSON.parse(
    new TextDecoder().decode(decodeBase64Url(segment) as Uint8Array),
  );
}

async function verifies(jwt: string, publicKey: string): Promise<boolean> {
  const [header, claims, signature] = jwt.split(".");
  const key = await crypto.subtle.importKey(
    "raw",
    decodeBase64Url(publicKey) as Uint8Array,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["verify"],
  );
  return crypto.subtle.verify(
    { name: "ECDSA", hash: "SHA-256" },
    key,
    decodeBase64Url(signature) as Uint8Array,
    new TextEncoder().encode(`${header}.${claims}`),
  );
}

function parseHeader(value: string): { jwt: string; k: string } {
  const match = /^vapid t=([^,\s]+), k=([^,\s]+)$/.exec(value);
  if (!match) throw new Error(`unexpected header ${value}`);
  return { jwt: match[1], k: match[2] };
}

describe("buildVapidAuthorization", () => {
  it("answers `vapid t=<JWT>, k=<public key>` with k = the configured public key", async () => {
    const { jwt, k } = parseHeader(
      await buildVapidAuthorization(AUDIENCE, config(), NOW_SEC),
    );

    expect(k).toBe(RFC8291.asPublic);
    expect(jwt.split(".")).toHaveLength(3);
  });

  it("carries the ES256 header and aud / exp = now + 12h / sub claims", async () => {
    const { jwt } = parseHeader(
      await buildVapidAuthorization(AUDIENCE, config(), NOW_SEC),
    );
    const [header, claims] = jwt.split(".");

    expect(decodeJson(header)).toEqual({ typ: "JWT", alg: "ES256" });
    expect(decodeJson(claims)).toEqual({
      aud: AUDIENCE,
      exp: NOW_SEC + 12 * 60 * 60,
      sub: VAPID_SUBJECT,
    });
    const { exp } = decodeJson(claims) as { exp: number };
    expect(exp - NOW_SEC).toBeLessThanOrEqual(24 * 60 * 60);
  });

  it("signs so that the advertised public key verifies the JWT", async () => {
    const { jwt, k } = parseHeader(
      await buildVapidAuthorization(AUDIENCE, config(), NOW_SEC),
    );

    expect(await verifies(jwt, k)).toBe(true);
  });

  it("fails verification once a claim is altered (the check above is not vacuous)", async () => {
    const { jwt, k } = parseHeader(
      await buildVapidAuthorization(AUDIENCE, config(), NOW_SEC),
    );
    const [header, , signature] = jwt.split(".");
    const forged = encodeBase64Url(
      new TextEncoder().encode(
        JSON.stringify({ aud: "https://evil.example", exp: 0, sub: "x" }),
      ),
    );

    expect(await verifies(`${header}.${forged}.${signature}`, k)).toBe(false);
  });

  it("throws a RangeError for a public key that is not a 65-byte 0x04 point", async () => {
    const bad = { ...config(), publicKey: encodeBase64Url(new Uint8Array(65)) };

    await expect(
      buildVapidAuthorization(AUDIENCE, bad, NOW_SEC),
    ).rejects.toThrow(new RangeError("invalid VAPID public key"));
  });
});

const CANONICAL_BASE64URL = /^[A-Za-z0-9_-]+$/;

function toStandardBase64(base64url: string): string {
  return base64url.replace(/-/g, "+").replace(/_/g, "/");
}

function fixtureBytes(base64url: string): Uint8Array {
  const bytes = decodeBase64Url(base64url);
  if (!bytes) throw new Error("fixture key must decode");
  return bytes;
}

function publicKeyWithFirstByte(first: number): string {
  const bytes = fixtureBytes(RFC8291.asPublic).slice();
  bytes[0] = first;
  return encodeBase64Url(bytes);
}

describe("getVapidConfig", () => {
  const env = (overrides: Record<string, string | undefined>): Env =>
    ({ ...vapidEnv(), ...overrides }) as unknown as Env;

  it("accepts the same 65 bytes once the first byte is 0x04 (companion of the 0x02 row)", () => {
    expect(publicKeyWithFirstByte(0x04)).toBe(RFC8291.asPublic);
    expect(
      getVapidConfig(env({ VAPID_PUBLIC_KEY: publicKeyWithFirstByte(0x04) }))
        ?.publicKey,
    ).toBe(RFC8291.asPublic);
  });

  it("returns the three values when all are usable", () => {
    expect(getVapidConfig(env({}))).toEqual({
      publicKey: RFC8291.asPublic,
      privateKey: RFC8291.asPrivate,
      subject: VAPID_SUBJECT,
    });
  });

  it("trims surrounding whitespace (a pasted secret often carries a newline)", () => {
    expect(
      getVapidConfig(
        env({
          VAPID_PUBLIC_KEY: ` ${RFC8291.asPublic}\n`,
          VAPID_PRIVATE_KEY: `${RFC8291.asPrivate}\n`,
          VAPID_SUBJECT: ` ${VAPID_SUBJECT} `,
        }),
      ),
    ).toEqual({
      publicKey: RFC8291.asPublic,
      privateKey: RFC8291.asPrivate,
      subject: VAPID_SUBJECT,
    });
  });

  it.each<{ label: string; publicKey: string; privateKey: string }>([
    {
      label: "padded base64url",
      publicKey: `${RFC8291.asPublic}=`,
      privateKey: `${RFC8291.asPrivate}=`,
    },
    {
      label: "standard base64, padded",
      publicKey: `${toStandardBase64(RFC8291.asPublic)}=`,
      privateKey: `${toStandardBase64(RFC8291.asPrivate)}=`,
    },
    {
      label: "standard base64, unpadded",
      publicKey: toStandardBase64(RFC8291.asPublic),
      privateKey: toStandardBase64(RFC8291.asPrivate),
    },
  ])(
    "accepts keys pasted as $label and returns them as canonical unpadded base64url",
    ({ publicKey, privateKey }) => {
      const cfg = getVapidConfig(
        env({ VAPID_PUBLIC_KEY: publicKey, VAPID_PRIVATE_KEY: privateKey }),
      );

      expect(cfg).toEqual({
        publicKey: RFC8291.asPublic,
        privateKey: RFC8291.asPrivate,
        subject: VAPID_SUBJECT,
      });
      expect(cfg?.publicKey).toMatch(CANONICAL_BASE64URL);
      expect(cfg?.privateKey).toMatch(CANONICAL_BASE64URL);
    },
  );

  it("exercises the +/ mapping: the fixture keys carry `_` and `-`", () => {
    expect(RFC8291.asPublic).toContain("_");
    expect(RFC8291.asPrivate).toContain("-");
    expect(toStandardBase64(RFC8291.asPublic)).toMatch(/\//);
    expect(toStandardBase64(RFC8291.asPrivate)).toMatch(/\+/);
  });

  it.each<{ label: string; overrides: Record<string, string | undefined> }>([
    {
      label: "a 65-byte public key whose first byte is not 0x04",
      overrides: { VAPID_PUBLIC_KEY: publicKeyWithFirstByte(0x02) },
    },
    {
      label: "a public key of 66 bytes",
      overrides: {
        VAPID_PUBLIC_KEY: encodeBase64Url(
          new Uint8Array([...fixtureBytes(RFC8291.asPublic), 0x01]),
        ),
      },
    },
    {
      label: "a private key of 31 bytes",
      overrides: {
        VAPID_PRIVATE_KEY: encodeBase64Url(
          fixtureBytes(RFC8291.asPrivate).subarray(0, 31),
        ),
      },
    },
    { label: "no public key", overrides: { VAPID_PUBLIC_KEY: undefined } },
    { label: "no private key", overrides: { VAPID_PRIVATE_KEY: undefined } },
    { label: "no subject", overrides: { VAPID_SUBJECT: undefined } },
    { label: "a blank subject", overrides: { VAPID_SUBJECT: "   " } },
    { label: "a blank public key", overrides: { VAPID_PUBLIC_KEY: "" } },
    {
      label: "a public key of 64 bytes",
      overrides: {
        VAPID_PUBLIC_KEY: encodeBase64Url(new Uint8Array(64).fill(4)),
      },
    },
    {
      label: "a private key of 33 bytes",
      overrides: {
        VAPID_PRIVATE_KEY: encodeBase64Url(new Uint8Array(33).fill(1)),
      },
    },
    {
      label: "a private key that is not base64url",
      overrides: { VAPID_PRIVATE_KEY: "not/base64+url" },
    },
    {
      label: "the keys swapped",
      overrides: {
        VAPID_PUBLIC_KEY: RFC8291.asPrivate,
        VAPID_PRIVATE_KEY: RFC8291.asPublic,
      },
    },
  ])("returns null for $label", ({ overrides }) => {
    expect(getVapidConfig(env(overrides))).toBeNull();
  });

  it("returns null for an env with none of the three (every other suite's default)", () => {
    expect(getVapidConfig({} as Env)).toBeNull();
  });
});
