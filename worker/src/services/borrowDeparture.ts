/** Pairs a member's borrow-index write with that member's departure: each side reads the other's key after its own
 *  write. HTTP-agnostic. Order, pauses and residuals: docs/architecture.md → 借閱請求的狀態與結算. */
import { getMemberFamilyId } from "../kv/families";
import { summarizeErrorForLog } from "../utils/errorLog";
import { rememberLoans } from "./borrowedBooks";
import { settleDepartingBorrower } from "./borrowIndex";

/** KV accepts one write per second per key and refuses the rest, so a settlement that follows another put of the
 *  same index key waits a little over a second. */
export const BORROW_SETTLE_PAUSE_MS = 1100;

/** Whom to leave out of `rememberLoans`: an account being deleted keeps no list. */
interface SettleOptions {
  exclude?: string;
}

/** One-shot, only ever awaited inside one request's background task: no interval, nothing to clean up. */
function pause(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, BORROW_SETTLE_PAUSE_MS));
}

/** One whole settlement from a fresh index read, then its trimmed records to `rememberLoans`. Rejects when refused. */
async function settleAndRemember(
  kv: KVNamespace,
  familyId: string,
  userId: string,
  options: SettleOptions,
): Promise<void> {
  const { dropped } = await settleDepartingBorrower(kv, familyId, userId);
  await rememberLoans(kv, familyId, dropped, options);
}

/** Background only, after a pause: whether the user is a member of this family again, which ends the settlement. A failed
 *  read counts as still gone, so it settles. */
async function isMemberAgain(
  kv: KVNamespace,
  familyId: string,
  userId: string,
): Promise<boolean> {
  try {
    return (await getMemberFamilyId(kv, userId)) === familyId;
  } catch {
    return false;
  }
}

/** The single retry: pause, settle again unless they are back, and log only when that fails too (event name and
 *  summary, #357). */
async function retryAfterPause(
  kv: KVNamespace,
  familyId: string,
  userId: string,
  options: SettleOptions,
): Promise<void> {
  await pause();
  if (await isMemberAgain(kv, familyId, userId)) return;
  try {
    await settleAndRemember(kv, familyId, userId, options);
  } catch (err) {
    console.error("BORROW_CLEANUP_FAILED", { err: summarizeErrorForLog(err) });
  }
}

/**
 * Departure side, called AFTER the pointer delete: settle at once, because this index
 * read is the half that pairs with the writer's pointer re-read. Fail-open: a refused
 * attempt goes to `inBackground` as one pause-then-retry, so neither the answer nor its
 * timing depends on it. The leaver's own `loans` are left out: `rememberLoans` skips a
 * user whose pointer is gone. Never throws.
 */
export async function settleDepartedMember(
  kv: KVNamespace,
  familyId: string,
  userId: string,
  inBackground: (task: Promise<void>) => void,
  options: SettleOptions = {},
): Promise<void> {
  try {
    const { dropped } = await settleDepartingBorrower(kv, familyId, userId);
    inBackground(rememberLoans(kv, familyId, dropped, options));
  } catch {
    inBackground(retryAfterPause(kv, familyId, userId, options));
  }
}

/**
 * Writer side, called AFTER `writeBorrowIndex` resolved: whether `member:{userId}` no
 * longer names the family, in which case the caller refuses the request, notifies nobody
 * and hands `settleDepartedWriter` to the background. One KV read. A failed read counts as
 * still a member: the write has landed, so a 500 would report a saved request as failed.
 */
export async function hasWriterLeft(
  kv: KVNamespace,
  familyId: string,
  userId: string,
): Promise<boolean> {
  try {
    return (await getMemberFamilyId(kv, userId)) !== familyId;
  } catch (err) {
    console.error("BORROW_WRITER_RECHECK_FAILED", {
      err: summarizeErrorForLog(err),
    });
    return false;
  }
}

/**
 * Settle a writer who has left, for the background only: the same request has just put the
 * index key, so it pauses BEFORE its first attempt, then retries once after another pause.
 * Each attempt is skipped when the user is a member again. Never rejects.
 */
export async function settleDepartedWriter(
  kv: KVNamespace,
  familyId: string,
  userId: string,
): Promise<void> {
  await pause();
  if (await isMemberAgain(kv, familyId, userId)) return;
  try {
    await settleAndRemember(kv, familyId, userId, {});
  } catch {
    await retryAfterPause(kv, familyId, userId, {});
  }
}
