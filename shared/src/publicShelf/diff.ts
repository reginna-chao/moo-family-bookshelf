/** The one definition of a diverged public-shelf field: debounced fire-and-forget writes (429 above all) can
 *  leave the input on a value the server never stored. Structural params, so no app type is imported. */

import { isShelfExpired } from "./shelfList";

/** The server-confirmed values a local edit is compared against. */
export interface PublicShelfSnapshot {
  title: string;
  expiresDays: number | null;
}

/** The two fields as the edit screen shows them. */
export interface PublicShelfDraft extends PublicShelfSnapshot {
  /** Fields sent by saves whose outcome is unknown. The server may hold those values, so these fields
   *  are unsaved whatever the draft says, until a reply carries the shelf. */
  unconfirmed?: PublicShelfUpdate;
  /** The shelf no longer exists, so nothing can be unsaved. */
  gone?: boolean;
}

/** The title / expiry difference to send, not the whole `PUT .../public-shelf/:shelfId` body — that is
 *  `UpdatePublicShelfBody` (`api/publicShelfTypes.ts`), which adds the book selection. */
export interface PublicShelfUpdate {
  title?: string;
  expiresDays?: number | null;
}

/**
 * Fields whose local value has not reached the server.
 *
 * Only divergent fields belong in the payload: the API recomputes `expiresAt`
 * whenever `expiresDays` is present, so echoing an unchanged value back would
 * silently extend the shelf's lifetime. The title is compared trimmed because
 * the server stores it trimmed — otherwise a trailing space would read as
 * permanently unsaved.
 */
export function divergentFields(
  shelf: PublicShelfSnapshot,
  title: string,
  expiresDays: number | null,
): PublicShelfUpdate {
  const body: PublicShelfUpdate = {};
  if (title.trim() !== shelf.title) body.title = title;
  if (expiresDays !== shelf.expiresDays) body.expiresDays = expiresDays;
  return body;
}

/** True when at least one field is waiting to be pushed to the server. */
export function hasDivergentFields(
  shelf: PublicShelfSnapshot | null,
  title: string,
  expiresDays: number | null,
): boolean {
  if (!shelf) return false;
  return Object.keys(divergentFields(shelf, title, expiresDays)).length > 0;
}

/** The title / expiry saves still to send, or `null`: every field that differs from the stored shelf or
 *  is unconfirmed, except an expired shelf's expiry, which waits for its reopen. A gone shelf has none. */
export function unsavedFields(
  shelf: PublicShelfSnapshot & { expiresAt: number | null },
  draft: PublicShelfDraft,
  now: number,
): PublicShelfUpdate | null {
  if (draft.gone) return null;
  const expired = isShelfExpired(shelf, now);
  const days = expired ? shelf.expiresDays : draft.expiresDays;
  const body = divergentFields(shelf, draft.title, days);
  const { title, expiresDays } = draft.unconfirmed ?? {};
  if (title !== undefined) body.title = draft.title;
  if (expiresDays !== undefined && !expired) body.expiresDays = days;
  return Object.keys(body).length > 0 ? body : null;
}

/**
 * Title the input should show once a write is confirmed.
 *
 * The server strips characters `trim()` does not (zero-width, control), so a
 * confirmed write can echo back a title the input never held — adopting it is
 * what stops the "unsaved" notice from sticking forever on a value the user can
 * never reproduce. Left untouched when the user has typed since (`current !==
 * sent`), so a landing response cannot clobber a field being edited, and when
 * the write carried no title at all (`sent === undefined`).
 */
export function reconcileTitle(
  current: string,
  sent: string | undefined,
  stored: string,
): string {
  if (sent === undefined || current !== sent) return current;
  return stored;
}

/** The draft once a write is confirmed: `stored` is the shelf in its reply, so it exists and nothing stays unconfirmed. */
export function confirmedDraft(
  draft: PublicShelfDraft,
  sent: PublicShelfUpdate,
  stored: PublicShelfSnapshot,
): PublicShelfDraft {
  const title = reconcileTitle(draft.title, sent.title, stored.title);
  return { ...draft, title, unconfirmed: undefined, gone: undefined };
}
