/** The access code of a public shelf: its format, how typed input is tidied, and the text to pass on.
 *  Import-free on purpose: the Worker, both apps and the public page all use it. Only the Worker makes codes. */

/** Request header of `GET /api/public/:shareToken` that carries the code. */
export const ACCESS_CODE_HEADER = "X-Shelf-Code";

/** Digits and capitals without the easily confused 0, 1, I, L and O. */
export const ACCESS_CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";

export const ACCESS_CODE_LENGTH = 8;

/**
 * Turn typed or pasted input into a code, or `null` when it is not one.
 * Full-width characters, lower case, separators and surrounding Chinese text
 * (`密碼：k7mp-3xqt`) are accepted. A STORED value is usable only when this
 * returns that very value.
 */
export function normalizeAccessCode(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const code = input
    .normalize("NFKC")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
  if (code.length !== ACCESS_CODE_LENGTH) return null;
  return [...code].every((ch) => ACCESS_CODE_ALPHABET.includes(ch))
    ? code
    : null;
}

/** `K7MP3XQT` → `K7MP-3XQT`, for display. */
export function formatAccessCode(code: string): string {
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

export interface ShelfShareTextInput {
  /** The saved title, not one still being typed. */
  title: string;
  link: string;
  /** `undefined` = no code, `""` = there is one but it cannot be read. */
  accessCode: string | undefined;
}

/** What copying a shelf puts on the clipboard: a message with the title, link and code, or the bare link
 *  when the shelf has no usable code. */
export function shelfShareText({
  title,
  link,
  accessCode,
}: ShelfShareTextInput): string {
  if (!accessCode) return link;
  return `用「墨家書櫃」分享我的書單給你！

書單：${title}
${link}
密碼：${formatAccessCode(accessCode)}

點開連結，輸入密碼就能看到書單。`;
}
