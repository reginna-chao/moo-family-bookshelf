/** Family shelf: merge the members' copies of one book into one card, and act on that card's owners. */

import {
  parseBookSeries,
  withoutSeries,
  type BookSeries,
} from "../api/bookSeries";
import { BoolFlag } from "../api/types";
import type { BorrowMark } from "../borrow/marks";
import { safeBookUrl } from "../safeUrl/safeBookUrl";
import { safeCoverUrl } from "../safeUrl/safeCoverUrl";

/** One owner, with their own copy's title, author and cover: the values a borrow request sends. */
export interface BookOwner {
  ownerId: string;
  memberName: string;
  title: string;
  author: string;
  coverUrl: string;
}

/** One member's copy of a book, before merging. */
export interface BookCopy extends BookOwner, Partial<BookSeries> {
  bookId: string;
  readmooUrl: string;
  category: string;
  isUpdated: BoolFlag;
  /** The viewer's borrow mark on this copy; absent = never borrowed. */
  borrowMark?: BorrowMark;
  /** Extra text a search also finds the book by. */
  searchAlias?: string;
}

/** A merged book: `owners` (at least one, in list order) replaces the single owner's fields. */
export type MergedBook<T extends BookCopy> = Omit<
  T,
  "ownerId" | "memberName"
> & { owners: BookOwner[] };

/** Each owner once, by first appearance; two owners sharing a name both stay. */
function collectOwners(copies: readonly BookCopy[]): BookOwner[] {
  const owners = new Map<string, BookOwner>();
  for (const { ownerId, memberName, title, author, coverUrl } of copies) {
    if (owners.has(ownerId)) continue;
    owners.set(ownerId, { ownerId, memberName, title, author, coverUrl });
  }
  return [...owners.values()];
}

/** The series of the first copy that has a valid one, with the highest order any copy gives that series
 *  (members sync at different times). Empty when no copy has one. */
function mergeSeries(copies: readonly BookCopy[]): Partial<BookSeries> {
  const all = copies
    .map((copy) => parseBookSeries(copy))
    .filter((series) => series !== null);
  if (all.length === 0) return {};
  const [first] = all;
  // Pairwise: spreading an unbounded list into Math.max overflows the stack.
  const seriesOrder = all
    .filter((series) => series.seriesId === first.seriesId)
    .reduce((max, series) => Math.max(max, series.seriesOrder), 0);
  return { ...first, seriesOrder };
}

/** Every copy's alias plus the titles that differ from the shown one, so each stays searchable. */
function mergeSearchAlias(copies: readonly BookCopy[]): string {
  const shownTitle = copies[0].title;
  const aliases = copies.map((copy) => copy.searchAlias ?? "");
  const otherTitles = copies
    .map((copy) => copy.title)
    .filter((title) => title !== shownTitle);
  const texts = new Set([...aliases, ...otherTitles]);
  return [...texts].filter((text) => text !== "").join("\n");
}

/** Merge the copies of ONE book (at least one). A field with no rule of its own is the first copy's. */
function mergeGroup<T extends BookCopy>(copies: readonly T[]): MergedBook<T> {
  const [first] = copies;
  const base: Partial<BookCopy> = withoutSeries<BookCopy>(first);
  delete base.ownerId;
  delete base.memberName;
  delete base.borrowMark;
  delete base.searchAlias;
  const borrowMark = copies.find((copy) => copy.borrowMark)?.borrowMark;
  const searchAlias = mergeSearchAlias(copies);
  const isUpdated = copies.some((copy) => copy.isUpdated === BoolFlag.TRUE);
  const merged = {
    ...base,
    owners: collectOwners(copies),
    coverUrl: (copies.find((copy) => safeCoverUrl(copy.coverUrl)) ?? first)
      .coverUrl,
    readmooUrl: (copies.find((copy) => safeBookUrl(copy.readmooUrl)) ?? first)
      .readmooUrl,
    category: (copies.find((copy) => copy.category) ?? first).category,
    isUpdated: isUpdated ? BoolFlag.TRUE : BoolFlag.FALSE,
    ...(borrowMark !== undefined && { borrowMark }),
    ...mergeSeries(copies),
    ...(searchAlias !== "" && { searchAlias }),
  };
  return merged as unknown as MergedBook<T>;
}

/**
 * Merge the copies that share a `bookId` into one book each, in the order each
 * id first appears. Titles are never compared: two editions of one title have
 * different ids and stay apart. Pure; the input is not modified. An optional
 * field no copy has a usable value for is left out, key included.
 */
export function mergeBookCopies<T extends BookCopy>(
  copies: readonly T[],
): MergedBook<T>[] {
  const groups = new Map<string, T[]>();
  for (const copy of copies) {
    const group = groups.get(copy.bookId);
    if (group) group.push(copy);
    else groups.set(copy.bookId, [copy]);
  }
  return [...groups.values()].map((group) => mergeGroup(group));
}

/** The owners' names as shown on a card. */
export function ownerNames(owners: readonly BookOwner[]): string {
  return owners.map((owner) => owner.memberName).join("、");
}

/**
 * The owner ids whose copy must be toggled so that every copy on the card ends
 * up in the state `marked` (favorited or hidden); copies already in it are left
 * alone.
 */
export function copiesToToggle(
  owners: readonly BookOwner[],
  isMarked: (ownerId: string) => boolean,
  marked: boolean,
): string[] {
  return owners
    .map((owner) => owner.ownerId)
    .filter((ownerId) => isMarked(ownerId) !== marked);
}

/**
 * The owner a borrow request goes to: the first one who is not the viewer and
 * has not turned lending off (a member missing from the map can lend).
 * `undefined` when there is none, or when the viewer's own lending is off.
 */
export function borrowTarget(
  owners: readonly BookOwner[],
  viewerId: string,
  viewerCanLend: boolean,
  memberCanLend: ReadonlyMap<string, boolean>,
): BookOwner | undefined {
  if (!viewerCanLend) return undefined;
  return owners.find(
    ({ ownerId }) =>
      ownerId !== viewerId && (memberCanLend.get(ownerId) ?? true),
  );
}
