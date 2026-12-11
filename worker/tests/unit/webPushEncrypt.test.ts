import { describe, it, expect } from "vitest";
import {
  decodeBase64Url,
  encodeBase64Url,
} from "../../src/services/webPush/base64url";
import { encryptPushPayload } from "../../src/services/webPush/encrypt";
import { b64, decryptPushBody, importEcdhPair, RFC8291 } from "../helpers/push";

/**
 * Web Push message encryption (`services/webPush/encrypt.ts`, RFC 8291 over
 * RFC 8188 `aes128gcm`) and the base64url codec it and VAPID share.
 *
 * THE VECTOR. RFC 8291 Appendix A publishes every input and the 144-byte body.
 * Injecting its salt and server key pair through the test-only `opts` must
 * reproduce that body byte for byte — the only proof that a browser can decrypt
 * what this Worker sends, since no browser runs under Vitest.
 *
 * THE PRODUCTION PATH. Without `opts` a fresh salt and key pair are drawn per
 * message, so the output cannot be compared to a constant. Instead the test
 * decrypts it as the user agent would (`decryptPushBody` in `helpers/push.ts`,
 * written from the RFC's receiver steps with the vector's `ua_private`), which pins the header
 * layout, the key derivation and the 0x02 delimiter on the random path too.
 */

const bytes = b64;

describe("encodeBase64Url / decodeBase64Url", () => {
  it.each<{ label: string; input: number[]; encoded: string }>([
    { label: "empty", input: [], encoded: "" },
    { label: "one byte (no padding)", input: [0xfb], encoded: "-w" },
    { label: "two bytes", input: [0xfb, 0xff], encoded: "-_8" },
    { label: "three bytes", input: [0xfb, 0xff, 0xbf], encoded: "-_-_" },
  ])("round-trips $label unpadded, using - and _", ({ input, encoded }) => {
    expect(encodeBase64Url(new Uint8Array(input))).toBe(encoded);
    expect([...(decodeBase64Url(encoded) as Uint8Array)]).toEqual(input);
  });

  it("accepts the padded spelling too", () => {
    expect([...(decodeBase64Url("-w==") as Uint8Array)]).toEqual([0xfb]);
  });

  it.each<{ label: string; input: string }>([
    { label: "standard-base64 +", input: "+w" },
    { label: "standard-base64 /", input: "/w" },
    { label: "a space", input: "ab cd" },
    { label: "a non-ASCII char", input: "ab字" },
    { label: "padding in the middle", input: "a=bc" },
    { label: "three padding chars", input: "a===" },
    { label: "an impossible length (4n + 1)", input: "abcde" },
  ])("returns null for $label", ({ input }) => {
    expect(decodeBase64Url(input)).toBeNull();
  });

  it("decodes the RFC 8291 keys to their wire lengths", () => {
    expect(bytes(RFC8291.uaPublic)).toHaveLength(65);
    expect(bytes(RFC8291.asPrivate)).toHaveLength(32);
    expect(bytes(RFC8291.authSecret)).toHaveLength(16);
  });
});

describe("encryptPushPayload", () => {
  it("reproduces RFC 8291 Appendix A byte for byte", async () => {
    const serverKeyPair = await importEcdhPair(
      RFC8291.asPublic,
      RFC8291.asPrivate,
    );

    const body = await encryptPushPayload(
      bytes(RFC8291.plaintext),
      bytes(RFC8291.uaPublic),
      bytes(RFC8291.authSecret),
      { salt: bytes(RFC8291.salt), serverKeyPair },
    );

    expect(body).toHaveLength(144);
    expect(encodeBase64Url(body)).toBe(RFC8291.body);
  });

  it("frames a production message as salt ‖ rs=4096 ‖ idlen=65 ‖ fresh key ‖ ciphertext the user agent can decrypt", async () => {
    const plaintext = new TextEncoder().encode('{"type":"borrow-request"}');

    const body = await encryptPushPayload(
      plaintext,
      bytes(RFC8291.uaPublic),
      bytes(RFC8291.authSecret),
    );

    expect(body).toHaveLength(86 + plaintext.length + 1 + 16);
    expect(new DataView(body.buffer).getUint32(16, false)).toBe(4096);
    expect(body[20]).toBe(65);
    expect(body[21]).toBe(0x04);
    const decrypted = await decryptPushBody(body);
    expect([...decrypted]).toEqual([...plaintext, 0x02]);
  });

  it("draws a fresh salt and server key for every message", async () => {
    const plaintext = new TextEncoder().encode("x");
    const encrypt = () =>
      encryptPushPayload(
        plaintext,
        bytes(RFC8291.uaPublic),
        bytes(RFC8291.authSecret),
      );

    const [a, b] = await Promise.all([encrypt(), encrypt()]);

    expect(encodeBase64Url(a.subarray(0, 16))).not.toBe(
      encodeBase64Url(b.subarray(0, 16)),
    );
    expect(encodeBase64Url(a.subarray(21, 86))).not.toBe(
      encodeBase64Url(b.subarray(21, 86)),
    );
  });

  const ua = () => bytes(RFC8291.uaPublic);
  const auth = () => bytes(RFC8291.authSecret);
  it.each<{
    label: string;
    args: () => [Uint8Array, Uint8Array, Uint8Array, { salt?: Uint8Array }?];
    message: string;
  }>([
    {
      label: "a 64-byte public key",
      args: () => [new Uint8Array(1), ua().subarray(0, 64), auth()],
      message: "invalid subscription public key",
    },
    {
      label: "a compressed-point prefix",
      args: () => [
        new Uint8Array(1),
        Uint8Array.of(0x02, ...ua().subarray(1)),
        auth(),
      ],
      message: "invalid subscription public key",
    },
    {
      label: "a 15-byte auth secret",
      args: () => [new Uint8Array(1), ua(), auth().subarray(0, 15)],
      message: "invalid subscription auth secret",
    },
    {
      label: "a payload that cannot fit one 4096-byte record",
      args: () => [new Uint8Array(4096 - 16), ua(), auth()],
      message: "push payload too large for one record",
    },
    {
      label: "a 15-byte injected salt",
      args: () => [
        new Uint8Array(1),
        ua(),
        auth(),
        { salt: new Uint8Array(15) },
      ],
      message: "invalid salt",
    },
  ])("throws a RangeError for $label", async ({ args, message }) => {
    await expect(encryptPushPayload(...args())).rejects.toThrow(
      new RangeError(message),
    );
  });

  it("accepts the largest payload one record holds", async () => {
    const body = await encryptPushPayload(
      new Uint8Array(4096 - 17),
      bytes(RFC8291.uaPublic),
      bytes(RFC8291.authSecret),
    );

    expect(body).toHaveLength(86 + 4096);
  });
});
