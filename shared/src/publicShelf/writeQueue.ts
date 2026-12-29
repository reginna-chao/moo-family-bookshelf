import { KV_WRITE_GAP_MS, SerialWriteQueue } from "../async/serialWriteQueue";

/** The page's one queue for public-shelf writes: every shelf of an account lives in one KV value that is
 *  read, changed and written back whole, so two writes at once would lose one of them. */
export const publicShelfWriteQueue = new SerialWriteQueue({
  gapMs: KV_WRITE_GAP_MS,
  timeoutMs: 30_000,
});
