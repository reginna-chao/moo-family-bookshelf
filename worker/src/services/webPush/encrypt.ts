/** Web Push message encryption: RFC 8291 over the RFC 8188 `aes128gcm` content coding, Web Crypto only. */

/** Record size written into the header; one record carries the whole payload. */
const RECORD_SIZE = 4096;
const SALT_LENGTH = 16;
const PUBLIC_KEY_LENGTH = 65;
const AUTH_SECRET_LENGTH = 16;
/** Delimiter of the last (here: only) record, RFC 8188 §2. */
const LAST_RECORD_DELIMITER = 0x02;
const GCM_TAG_LENGTH = 16;

const encoder = new TextEncoder();

export interface EncryptPushOptions {
  /** Test-only: a fixed salt (RFC 8291 Appendix A). Production draws a fresh one per message. */
  salt?: Uint8Array;
  /** Test-only: a fixed ECDH P-256 key pair. Production generates one per message. */
  serverKeyPair?: CryptoKeyPair;
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

/** HKDF-SHA-256 extract-and-expand to `length` bytes. */
async function hkdf(
  salt: Uint8Array,
  ikm: Uint8Array,
  info: Uint8Array,
  length: number,
): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", ikm, "HKDF", false, [
    "deriveBits",
  ]);
  const bits = await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt, info },
    key,
    length * 8,
  );
  return new Uint8Array(bits);
}

async function ecdhSharedSecret(
  serverPrivate: CryptoKey,
  uaPublic: Uint8Array,
): Promise<Uint8Array> {
  const uaKey = await crypto.subtle.importKey(
    "raw",
    uaPublic,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );
  // Built apart from the call: workers-types spells the member `$public`, the runtime reads `public`.
  const algorithm = { name: "ECDH", public: uaKey };
  return new Uint8Array(
    await crypto.subtle.deriveBits(algorithm, serverPrivate, 256),
  );
}

async function newServerKeyPair(): Promise<CryptoKeyPair> {
  // `true` only so the public half is exportable as raw; the private half never leaves this module.
  return (await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveBits"],
  )) as CryptoKeyPair;
}

function recordSizeBytes(): Uint8Array {
  const rs = new Uint8Array(4);
  new DataView(rs.buffer).setUint32(0, RECORD_SIZE, false);
  return rs;
}

/**
 * Encrypt one Web Push message for a subscription (RFC 8291 §3.4 key derivation,
 * RFC 8188 `aes128gcm` framing): a single record of size 4096, the plaintext
 * followed by the 0x02 delimiter and no padding, behind the 86-byte header
 * salt(16) ‖ rs(uint32 BE) ‖ idlen(1) = 65 ‖ as_public(65). `uaPublic` is the
 * subscription's `p256dh` (65-byte uncompressed point), `authSecret` its 16-byte
 * `auth`. `opts` exists only so a test can reproduce RFC 8291 Appendix A.
 */
export async function encryptPushPayload(
  plaintext: Uint8Array,
  uaPublic: Uint8Array,
  authSecret: Uint8Array,
  opts: EncryptPushOptions = {},
): Promise<Uint8Array> {
  if (uaPublic.length !== PUBLIC_KEY_LENGTH || uaPublic[0] !== 0x04) {
    throw new RangeError("invalid subscription public key");
  }
  if (authSecret.length !== AUTH_SECRET_LENGTH) {
    throw new RangeError("invalid subscription auth secret");
  }
  if (plaintext.length + 1 + GCM_TAG_LENGTH > RECORD_SIZE) {
    throw new RangeError("push payload too large for one record");
  }

  const salt = opts.salt ?? crypto.getRandomValues(new Uint8Array(SALT_LENGTH));
  if (salt.length !== SALT_LENGTH) throw new RangeError("invalid salt");
  const serverKeys = opts.serverKeyPair ?? (await newServerKeyPair());
  const asPublic = new Uint8Array(
    (await crypto.subtle.exportKey("raw", serverKeys.publicKey)) as ArrayBuffer,
  );

  const ecdhSecret = await ecdhSharedSecret(serverKeys.privateKey, uaPublic);
  const keyInfo = concatBytes(
    encoder.encode("WebPush: info\0"),
    uaPublic,
    asPublic,
  );
  const ikm = await hkdf(authSecret, ecdhSecret, keyInfo, 32);
  const cek = await hkdf(
    salt,
    ikm,
    encoder.encode("Content-Encoding: aes128gcm\0"),
    16,
  );
  const nonce = await hkdf(
    salt,
    ikm,
    encoder.encode("Content-Encoding: nonce\0"),
    12,
  );

  const aesKey = await crypto.subtle.importKey(
    "raw",
    cek,
    { name: "AES-GCM" },
    false,
    ["encrypt"],
  );
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: nonce },
      aesKey,
      concatBytes(plaintext, new Uint8Array([LAST_RECORD_DELIMITER])),
    ),
  );

  return concatBytes(
    salt,
    recordSizeBytes(),
    new Uint8Array([asPublic.length]),
    asPublic,
    ciphertext,
  );
}
