/** Tailwind class strings the public-share screens repeat. Heights carry no breakpoint: a button is
 *  as tall on a phone as on a desktop (the Extension's counterpart is `.moo-public-share` CSS). */

const BUTTON =
  "inline-flex shrink-0 items-center justify-center rounded-lg border font-semibold leading-[1.4] whitespace-nowrap disabled:opacity-50 disabled:cursor-not-allowed";

/** Size: one per button, next to one colour below. */
export const BUTTON_XS = `${BUTTON} gap-1.5 px-2.5 py-1 text-xs`;
export const BUTTON_SM = `${BUTTON} gap-1.5 px-3.5 py-1.5 text-[13px]`;
export const BUTTON_ACTION = `${BUTTON} gap-1 px-3 py-1.5 text-xs`;
export const BUTTON_FOOTER = `${BUTTON} gap-1.5 px-3.5 py-[9px] text-[13px]`;
export const BUTTON_BLOCK = `${BUTTON} w-full gap-1.5 p-3 text-sm`;

export const PRIMARY =
  "border-transparent bg-blue-600 text-white enabled:hover:bg-blue-700";
export const OUTLINE = "border-blue-600 text-blue-600 enabled:hover:bg-blue-50";
export const GHOST =
  "border-gray-400 text-gray-600 enabled:hover:border-blue-600 enabled:hover:text-blue-600";
export const DANGER = "border-red-500 text-red-500 enabled:hover:bg-red-50";
export const SUCCESS = "border-green-600 text-green-600";

export const INPUT =
  "h-10 w-full min-w-0 rounded-lg border border-gray-300 px-3 text-[13px] font-normal text-ellipsis outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500";
export const FIELD =
  "flex flex-col gap-1 text-[13px] font-medium text-gray-700";
export const ROW = "flex items-center gap-2";
export const HINT = "mt-1 text-xs font-normal text-gray-500";
