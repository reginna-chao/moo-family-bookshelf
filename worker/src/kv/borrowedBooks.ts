/** Thin data access for `borrowedbooks:{userId}` — ids of the books the account has borrowed. Only caller of the put:
 *  `services/borrowedBooks.ts`. Rationale: .claude/rules/backend.md → KV Key Patterns (borrowed books). */
import { isRealBookId } from "moo-family-bookshelf-shared/api/bookId";
import { kvKeys, type BorrowedBooksRecord } from "./schema";

/** Rebuild the id list from a stored raw value; a corrupt value or shape reads as empty, a malformed id is skipped. */
function parseStoredBookIds(raw: string): string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (typeof parsed !== "object" || parsed === null) return [];
  const bookIds: unknown = (parsed as Partial<BorrowedBooksRecord>).bookIds;
  if (!Array.isArray(bookIds)) return [];
  return bookIds.filter((id): id is string => isRealBookId(id));
}

/**
 * Read `borrowedbooks:{userId}` (persistent, no TTL), oldest first. No record,
 * unreadable JSON or a wrong shape reads as `[]`; an element that is not a real
 * book id is skipped. Read as text, so corruption never throws; a failing
 * `kv.get` does.
 */
export async function readBorrowedBooks(
  kv: KVNamespace,
  userId: string,
): Promise<string[]> {
  const raw = await kv.get(kvKeys.borrowedBooks(userId));
  return raw === null ? [] : parseStoredBookIds(raw);
}

/**
 * Write `borrowedbooks:{userId}` as `{ bookIds }`, oldest first. No TTL — it
 * survives family changes. The caller has already deduplicated and capped the
 * list (`mergeBorrowedBookIds`). Caller: `rememberLoans`
 * (`services/borrowedBooks.ts`) only.
 */
export async function putBorrowedBooks(
  kv: KVNamespace,
  userId: string,
  bookIds: string[],
): Promise<void> {
  const record: BorrowedBooksRecord = { bookIds };
  await kv.put(kvKeys.borrowedBooks(userId), JSON.stringify(record));
}

/** Delete `borrowedbooks:{userId}` — whole-account teardown only. */
export async function deleteBorrowedBooks(
  kv: KVNamespace,
  userId: string,
): Promise<void> {
  await kv.delete(kvKeys.borrowedBooks(userId));
}
