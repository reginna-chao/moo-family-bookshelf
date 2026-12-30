import type { BookOwner } from "moo-family-bookshelf-shared/familyShelf/mergeCopies";

/**
 * One owner of a merged family-shelf book. The copy's own title, author and
 * cover are deliberately unlike any fixture card's, so a test notices when
 * production shows one where the other belongs.
 */
export function bookOwner(
  memberName: string,
  overrides: Partial<BookOwner> = {},
): BookOwner {
  return {
    ownerId: `user-${memberName}`,
    memberName,
    title: `${memberName}那本的書名`,
    author: `${memberName}那本的作者`,
    coverUrl: `https://cdn.readmoo.com/cover/${memberName}.jpg`,
    ...overrides,
  };
}
