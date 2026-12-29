/** Sharing of concurrent GETs to one URL, for the transport of each app's `ApiClient`.
 *  See docs/architecture.md → API client 的回應處理. */

import type { ApiResponse } from "./types";

/** Options of a GET. `fresh`: never share a same-URL GET already in flight; wait for it to settle (its
 *  answer ignored), then send a new one — or share one registered meanwhile, sent after this call. */
export interface GetOptions {
  fresh?: boolean;
}

export class InflightGets {
  /** URL -> its latest GET that has not settled. */
  private readonly gets = new Map<string, Promise<ApiResponse<unknown>>>();

  /** Answer with the GET already in flight for `url`, or with the one `send` starts; a `fresh` call may
   *  run `send` long after it was made. */
  async share<T>(
    url: string,
    opts: GetOptions | undefined,
    send: () => Promise<ApiResponse<T>>,
  ): Promise<ApiResponse<T>> {
    const existing = this.gets.get(url);
    if (existing && opts?.fresh !== true)
      return existing as Promise<ApiResponse<T>>;
    if (existing) {
      await existing.catch(() => undefined);
      // A GET registered while we waited was sent after this call, so its answer is new enough.
      const newer = this.gets.get(url);
      if (newer && newer !== existing) return newer as Promise<ApiResponse<T>>;
    }
    const promise = send();
    this.gets.set(url, promise as Promise<ApiResponse<unknown>>);
    try {
      return await promise;
    } finally {
      // Another GET may hold this URL's slot by now; remove only our own entry.
      if (this.gets.get(url) === promise) this.gets.delete(url);
    }
  }

  /** Let no later GET share one sent so far; those already waiting still get their answer. */
  clear(): void {
    this.gets.clear();
  }
}
