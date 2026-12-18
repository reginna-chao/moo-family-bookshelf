/** Unpadded base64url (RFC 4648 §5), the encoding Web Push uses for keys, salts and JWT segments. */

const BASE64URL_PATTERN = /^[A-Za-z0-9_-]*={0,2}$/;

/** Encode bytes as unpadded base64url. */
export function encodeBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

/**
 * Decode base64url, padded or not. Any character outside the base64url
 * alphabet, or a length no encoding can produce, returns `null`.
 */
export function decodeBase64Url(s: string): Uint8Array | null {
  if (!BASE64URL_PATTERN.test(s)) return null;
  const unpadded = s.replace(/=+$/, "");
  if (unpadded.length % 4 === 1) return null;
  const base64 = unpadded.replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
  let binary: string;
  try {
    binary = atob(padded);
  } catch {
    return null;
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
