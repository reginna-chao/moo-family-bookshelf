/** Public-shelf records — `/api/user/:id/public-shelf*` (owner side) and the
 *  `GET /api/public/:shareToken` snapshot a link viewer reads. Re-exported by `api/types.ts`. */

import type { PublicShelfUpdate } from "../publicShelf/diff";
import type { BookEntry, BoolFlag } from "./types";

/** `all-shared` = every shared book; `explicit` = the shared ones among `bookIds`. */
export type SelectionMode = "all-shared" | "explicit";

export interface PublicShelf {
  shelfId: string;
  shareToken: string;
  title: string;
  expiresDays: number | null;
  createdAt: number;
  expiresAt: number | null;
  selectionMode: SelectionMode;
  /** Only on an `explicit` shelf. */
  bookIds?: string[];
  /** Visitors must enter this code (8 characters, no hyphen). Absent = none needed; `""` = there is one,
   *  but it cannot be read, so nobody can open the link until it is reset or the code is switched off. */
  accessCode?: string;
}

/** `GET /api/user/:id/public-shelf`. */
export interface PublicShelfList {
  shelves: PublicShelf[];
  /** Absent on a server that predates multiple shelves; read it with `readMaxShelves`. */
  maxShelves?: number;
  /** Absent on a server that does not know access codes, which must never be sent `accessCodeEnabled`. */
  accessCodeSupported?: BoolFlag;
}

/** Which books a shelf shows, as sent on create and update. */
export type PublicShelfSelection =
  | { selectionMode: "all-shared" }
  | { selectionMode: "explicit"; bookIds: string[] };

/** Whether visitors need an access code, as sent on create and update; the server makes the code itself. */
interface AccessCodeChoice {
  accessCodeEnabled?: BoolFlag;
}

/** Body of `POST /api/user/:id/public-shelf`; no selection = `all-shared`, no choice = no access code. */
export type CreatePublicShelfBody = {
  title: string;
  expiresDays: number | null;
} & AccessCodeChoice &
  Partial<PublicShelfSelection>;

/** Body of `PUT /api/user/:id/public-shelf/:shelfId`; an absent field is left unchanged. */
export type UpdatePublicShelfBody = PublicShelfUpdate &
  AccessCodeChoice &
  Partial<PublicShelfSelection>;

export interface PublicShelfData {
  title: string;
  books: BookEntry[];
  createdAt: number;
  expiresAt: number | null;
}
