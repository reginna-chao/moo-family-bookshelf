/** What the public-shelf dialog's list hook holds, and the read that fills it, declared once for both twins. */

import {
  ApiError,
  type ApiResponse,
  type PersonalBooks,
  type PublicShelf,
  type PublicShelfList,
} from "../api/types";
import { newestFirst, readMaxShelves } from "./shelfList";

export interface PublicShelfListData {
  /** Newest first. */
  shelves: PublicShelf[];
  books: PersonalBooks["books"];
  maxShelves: number;
  /** False on a server that predates book selection, which must never be sent a selection. */
  canPick: boolean;
}

export interface PublicShelfListState extends PublicShelfListData {
  status: "loading" | "ready" | "error";
  /** Load failures only; a failed write rejects to its caller. */
  errorMsg: string;
  /** The server may hold something else by now: `reload` instead of showing the list as it is. */
  outdated: boolean;
  /** Read without waiting any longer for earlier writes; `outdated` follows once they settle. */
  savingEarlier: boolean;
}

export const LOADING_LIST: PublicShelfListState = {
  status: "loading",
  shelves: [],
  books: [],
  maxShelves: 1,
  canPick: false,
  errorMsg: "",
  outdated: false,
  savingEarlier: false,
};

/** A reopening from a card that was refused, kept because a re-read replaces the card. */
export interface RefusedReopen {
  shelfId: string;
  title: string;
  message: string;
}

/** What writes left to say on screen; no read can tell it, so it stays through reloads until dismissed. */
export interface PublicShelfIssues {
  /** Shelves with a write of unknown outcome and no reply carrying the shelf since; `null` = a creation. */
  inDoubt: readonly (string | null)[];
  refusedReopens: readonly RefusedReopen[];
  /** Title of a shelf that 返回 found missing, so an edit was not saved; `null` = none. */
  lostEditOf: string | null;
}

export const NO_ISSUES: PublicShelfIssues = {
  inDoubt: [],
  refusedReopens: [],
  lostEditOf: null,
};

/** The two reads, as each app's `ApiClient` offers them. */
export interface PublicShelfListClient {
  listPublicShelves(userId: string): Promise<PublicShelfList>;
  getPersonalBooks(userId: string): Promise<ApiResponse<PersonalBooks>>;
}

/** Both reads, or a throw: `getPersonalBooks` reports a failure as `{ error }`, never as no books. */
export async function readPublicShelfList(
  client: PublicShelfListClient,
  userId: string,
): Promise<PublicShelfListData> {
  const [list, booksReply] = await Promise.all([
    client.listPublicShelves(userId),
    client.getPersonalBooks(userId),
  ]);
  const { data, error } = booksReply;
  if (error) throw new ApiError(error.code, error.message, error.retryAfter);
  if (data === undefined) throw new ApiError("EMPTY_RESPONSE", "no books data");

  const maxShelves = readMaxShelves(list.maxShelves);
  return {
    shelves: newestFirst(list.shelves),
    // `null` is an account that has not saved a book list yet.
    books: (data as typeof data | null)?.books ?? [],
    maxShelves: maxShelves ?? 1,
    canPick: maxShelves !== null,
  };
}

/** Forget why the last reopening of `shelfId` was refused. */
export function withoutRefusal(
  issues: PublicShelfIssues,
  shelfId: string | null,
): PublicShelfIssues {
  const others = issues.refusedReopens.filter((r) => r.shelfId !== shelfId);
  return { ...issues, refusedReopens: others };
}

/** Note that the last write to `shelfId` had an unknown outcome, or that a reply settled the matter. */
export function withDoubt(
  issues: PublicShelfIssues,
  shelfId: string | null,
  doubted: boolean,
): PublicShelfIssues {
  const others = issues.inDoubt.filter((id) => id !== shelfId);
  return { ...issues, inDoubt: doubted ? [...others, shelfId] : others };
}
