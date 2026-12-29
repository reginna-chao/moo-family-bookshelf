/** Public-shelf records — `/api/user/:id/public-shelf*` (owner side) and the
 *  `GET /api/public/:shareToken` snapshot a link viewer reads. Re-exported by `api/types.ts`. */

import type { PublicShelfUpdate } from "../publicShelf/diff";
import type { BookEntry } from "./types";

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
}

/** `GET /api/user/:id/public-shelf`. */
export interface PublicShelfList {
  shelves: PublicShelf[];
  /** Absent on a server that predates multiple shelves; read it with `readMaxShelves`. */
  maxShelves?: number;
}

/** Which books a shelf shows, as sent on create and update. */
export type PublicShelfSelection =
  | { selectionMode: "all-shared" }
  | { selectionMode: "explicit"; bookIds: string[] };

/** Body of `POST /api/user/:id/public-shelf`; no selection = `all-shared`. */
export type CreatePublicShelfBody = {
  title: string;
  expiresDays: number | null;
} & Partial<PublicShelfSelection>;

/** Body of `PUT /api/user/:id/public-shelf/:shelfId`; an absent field is left unchanged. */
export type UpdatePublicShelfBody = PublicShelfUpdate &
  Partial<PublicShelfSelection>;

export interface PublicShelfData {
  title: string;
  books: BookEntry[];
  createdAt: number;
  expiresAt: number | null;
}
