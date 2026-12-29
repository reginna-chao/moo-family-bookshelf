/** The PATCH queue of `AccountSettingsSync` (#460): one request at a time, each a gap after the previous
 *  reply (KV: one write per second per key). No timeout: a slow PATCH holds the queue until it settles. */
import {
  KV_WRITE_GAP_MS,
  SerialWriteQueue,
} from "moo-family-bookshelf-shared/async/serialWriteQueue";

/** The least time between one PATCH's reply and the next PATCH leaving. */
export const ACCOUNT_SETTINGS_WRITE_GAP_MS = KV_WRITE_GAP_MS;

/** Requests run one after another, never sooner than `ACCOUNT_SETTINGS_WRITE_GAP_MS` apart. */
export class SerialPatchQueue extends SerialWriteQueue {
  constructor() {
    super({ gapMs: ACCOUNT_SETTINGS_WRITE_GAP_MS });
  }
}
