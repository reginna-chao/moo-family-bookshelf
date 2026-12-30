/**
 * The minimum a family-shelf member must carry for pref-ref counting and
 * update tracking: who owns the books, and each book's id. Structural on
 * purpose — the Extension's and the PWA's `MemberBooks` (and the wire
 * `FamilyBookshelfMember`) all satisfy it without a cast.
 */
export interface FamilyShelfMemberBooks {
  userId: string;
  books: readonly { bookId: string }[];
}

/** Build a copy-scoped family-shelf preference ref: `{ownerId}:{bookId}`. */
export function familyPrefRef(ownerId: string, bookId: string): string {
  return `${ownerId}:${bookId}`;
}

/**
 * Count how many CURRENT shared books have at least one copy in `refs`. The
 * shelf merges the copies of one book into one card (`mergeCopies.ts`), so
 * several marked copies count once.
 *
 * Membership is checked against current copies only, so orphan refs (pointing
 * to a no-longer-existing owner/book) are naturally excluded from the count.
 */
export function countRefs(
  members: readonly FamilyShelfMemberBooks[],
  refs: ReadonlySet<string>,
): number {
  const bookIds = new Set<string>();
  for (const member of members) {
    for (const book of member.books) {
      if (refs.has(familyPrefRef(member.userId, book.bookId))) {
        bookIds.add(book.bookId);
      }
    }
  }
  return bookIds.size;
}

/** Count how many CURRENT shared books have a hidden copy. */
export function countHidden(
  members: readonly FamilyShelfMemberBooks[],
  hiddenRefs: ReadonlySet<string>,
): number {
  return countRefs(members, hiddenRefs);
}

/** Count how many CURRENT shared books have a favorited copy. */
export function countFavorites(
  members: readonly FamilyShelfMemberBooks[],
  favoriteRefs: ReadonlySet<string>,
): number {
  return countRefs(members, favoriteRefs);
}
