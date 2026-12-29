import { KV_WRITE_GAP_MS, SerialWriteQueue } from "../async/serialWriteQueue";

/** The page's one queue for public-shelf writes: every shelf of an account lives in one KV value that is
 *  read, changed and written back whole, so two writes at once would lose one of them. */
export const publicShelfWriteQueue = new SerialWriteQueue({
  gapMs: KV_WRITE_GAP_MS,
  timeoutMs: 30_000,
});

/** Send one write in its turn. The queue is serial, so a reply always answers a write that left after every
 *  earlier one was answered or given up on. */
export async function sendInTurn<T>(send: () => Promise<T>): Promise<T> {
  const result = await publicShelfWriteQueue.enqueue(async () => ({
    value: await send(),
  }));
  if (result === null) throw new Error("the write queue is closed");
  return result.value;
}
