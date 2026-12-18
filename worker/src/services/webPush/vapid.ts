/** VAPID (RFC 8292): the ES256 JWT a push service uses to identify this server. Web Crypto only. */
import type { VapidConfig } from "../../utils/env";
import { decodeBase64Url, encodeBase64Url } from "./base64url";

/** JWT lifetime; RFC 8292 §2 caps `exp` at 24 hours ahead. */
const VAPID_JWT_LIFETIME_SEC = 12 * 60 * 60;

const encoder = new TextEncoder();

function encodeJsonSegment(value: object): string {
  return encodeBase64Url(encoder.encode(JSON.stringify(value)));
}

/** Import the private scalar as a JWK; `x` and `y` come from the 0x04 ‖ x ‖ y public point. */
async function importSigningKey(config: VapidConfig): Promise<CryptoKey> {
  const publicPoint = decodeBase64Url(config.publicKey);
  if (publicPoint?.length !== 65 || publicPoint[0] !== 0x04) {
    throw new RangeError("invalid VAPID public key");
  }
  const jwk: JsonWebKey = {
    kty: "EC",
    crv: "P-256",
    x: encodeBase64Url(publicPoint.subarray(1, 33)),
    y: encodeBase64Url(publicPoint.subarray(33, 65)),
    d: config.privateKey,
  };
  return crypto.subtle.importKey(
    "jwk",
    jwk,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
}

/**
 * The `Authorization` header value for one push-service origin:
 * `vapid t=<JWT>, k=<public key>`. `audience` is the endpoint's origin; the JWT
 * carries `aud`, `exp` = `nowSec` + 12 hours and `sub` = the configured contact,
 * signed ES256. Web Crypto's ECDSA output is already the r ‖ s form JWS expects.
 */
export async function buildVapidAuthorization(
  audience: string,
  config: VapidConfig,
  nowSec: number,
): Promise<string> {
  const header = encodeJsonSegment({ typ: "JWT", alg: "ES256" });
  const claims = encodeJsonSegment({
    aud: audience,
    exp: nowSec + VAPID_JWT_LIFETIME_SEC,
    sub: config.subject,
  });
  const signingInput = `${header}.${claims}`;
  const key = await importSigningKey(config);
  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    key,
    encoder.encode(signingInput),
  );
  const jwt = `${signingInput}.${encodeBase64Url(new Uint8Array(signature))}`;
  return `vapid t=${jwt}, k=${config.publicKey}`;
}
