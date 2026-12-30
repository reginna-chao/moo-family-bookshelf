import { familyPrefRef, type FamilyShelfMemberBooks } from "./prefRefs";

/**
 * How many books each member-filter scope will show once picked — before any
 * category / search narrowing. Each book counts once however many members share
 * it, as the shelf merges its copies into one card (`mergeCopies.ts`). Hidden
 * copies are EXCLUDED, matching the family shelf's own view filter (a copy is
 * hidden iff `hiddenRefs.has(familyPrefRef(ownerId, bookId))`).
 */
export interface MemberScopeCounts {
  /** Visible books across every member (the "all" scope). */
  all: number;
  /** Visible books across every member except the viewer ("all-except-self"). */
  allExceptSelf: number;
  /** Visible books per member userId (viewer included); a missing id means 0. */
  byMember: ReadonlyMap<string, number>;
}

/** The ids of one member's books that are not hidden. */
function visibleBookIds(
  member: FamilyShelfMemberBooks,
  hiddenRefs: ReadonlySet<string>,
): string[] {
  return member.books
    .map((book) => book.bookId)
    .filter((bookId) => !hiddenRefs.has(familyPrefRef(member.userId, bookId)));
}

/**
 * Compute the visible-book count of every member-filter scope in one pass
 * over the members. Shared by the Extension and PWA member dropdowns so the
 * number on the trigger and in the menu cannot drift between the two.
 */
export function countVisibleByMemberScope(
  members: readonly FamilyShelfMemberBooks[],
  viewerId: string,
  hiddenRefs: ReadonlySet<string>,
): MemberScopeCounts {
  const all = new Set<string>();
  const allExceptSelf = new Set<string>();
  const idsByMember = new Map<string, Set<string>>();
  for (const member of members) {
    const own = idsByMember.get(member.userId) ?? new Set<string>();
    idsByMember.set(member.userId, own);
    for (const bookId of visibleBookIds(member, hiddenRefs)) {
      own.add(bookId);
      all.add(bookId);
      if (member.userId !== viewerId) allExceptSelf.add(bookId);
    }
  }
  return {
    all: all.size,
    allExceptSelf: allExceptSelf.size,
    byMember: new Map([...idsByMember].map(([id, ids]) => [id, ids.size])),
  };
}
