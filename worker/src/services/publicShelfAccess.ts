/** The optional access code of a public shelf: making, changing and checking it. Pure: no KV, no HTTP.
 *  Rationale: docs/architecture.md → 公開書單密碼. Never log a code. */
import {
  ACCESS_CODE_ALPHABET,
  ACCESS_CODE_LENGTH,
  normalizeAccessCode,
} from "moo-family-bookshelf-shared/publicShelf/accessCode";
import { BoolFlag, type PublicShelf } from "../kv/schema";
import { timingSafeEqual } from "../utils/crypto";

/** Largest multiple of the alphabet size a byte can hold (248); bytes from here up are drawn again. */
const UNBIASED_BYTE_LIMIT = 256 - (256 % ACCESS_CODE_ALPHABET.length);

/** A random code. Rejection sampling, because a plain remainder would favour the first characters. */
export function generateAccessCode(): string {
  let code = "";
  while (code.length < ACCESS_CODE_LENGTH) {
    const bytes = crypto.getRandomValues(new Uint8Array(ACCESS_CODE_LENGTH));
    for (const byte of bytes) {
      if (byte >= UNBIASED_BYTE_LIMIT) continue;
      code += ACCESS_CODE_ALPHABET[byte % ACCESS_CODE_ALPHABET.length];
      if (code.length === ACCESS_CODE_LENGTH) break;
    }
  }
  return code;
}

/** A stored value nobody could type (KV data is unvalidated) is not usable. */
function isUsableCode(stored: unknown): stored is string {
  return typeof stored === "string" && normalizeAccessCode(stored) === stored;
}

/** The shelf with its code switched on (a usable one is kept) or off (the field is removed). */
export function applyAccessCode(
  shelf: PublicShelf,
  enabled: BoolFlag,
): PublicShelf {
  const next = { ...shelf };
  if (enabled === BoolFlag.FALSE) {
    delete next.accessCode;
  } else if (!isUsableCode(next.accessCode)) {
    next.accessCode = generateAccessCode();
  }
  return next;
}

/** A new code for a shelf that has the field, usable or not; a shelf without one is returned as it is. */
export function renewAccessCode(shelf: PublicShelf): PublicShelf {
  if (shelf.accessCode === undefined) return shelf;
  return { ...shelf, accessCode: generateAccessCode() };
}

/**
 * May a visitor who sent `presented` see this shelf? Fails closed: any stored
 * value other than `undefined` (`null`, a number and `""` included) means the
 * shelf has a code, and an unusable one matches nothing.
 */
export function checkAccessCode(
  shelf: Pick<PublicShelf, "accessCode">,
  presented: string | undefined,
): "ok" | "required" | "invalid" {
  const stored: unknown = shelf.accessCode;
  if (stored === undefined) return "ok";
  if (!presented) return "required";
  const code = normalizeAccessCode(presented);
  if (code === null || !isUsableCode(stored)) return "invalid";
  return timingSafeEqual(code, stored) ? "ok" : "invalid";
}
