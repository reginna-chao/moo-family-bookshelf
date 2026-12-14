/** The five HTTP verbs of `ApiClient`, split out of `client.ts` to keep it under its line ceiling.
 *  Each sends through the client's `request` and returns the `{ data, error }` envelope as is. */

import type { ApiResponse } from "moo-family-bookshelf-shared/api/types";
import type { GetOptions } from "./transport";

/** `ApiClient`'s request entry: authenticated, deduplicated for GET (see `./transport`). */
export type RequestFn = <T>(
  path: string,
  init?: RequestInit,
  opts?: GetOptions,
) => Promise<ApiResponse<T>>;

export interface HttpVerbs {
  get<T>(path: string, opts?: GetOptions): Promise<ApiResponse<T>>;
  post<T>(path: string, body?: unknown): Promise<ApiResponse<T>>;
  put<T>(path: string, body?: unknown): Promise<ApiResponse<T>>;
  del<T>(path: string, body?: unknown): Promise<ApiResponse<T>>;
  patch<T>(path: string, body?: unknown): Promise<ApiResponse<T>>;
}

function jsonInit(method: string, body?: unknown): RequestInit {
  return { method, body: body != null ? JSON.stringify(body) : undefined };
}

/** Bind the five verbs to one client's `request`. */
export function bindHttpVerbs(request: RequestFn): HttpVerbs {
  return {
    get<T>(path: string, opts?: GetOptions) {
      return opts ? request<T>(path, undefined, opts) : request<T>(path);
    },
    post<T>(path: string, body?: unknown) {
      return request<T>(path, jsonInit("POST", body));
    },
    put<T>(path: string, body?: unknown) {
      return request<T>(path, jsonInit("PUT", body));
    },
    del<T>(path: string, body?: unknown) {
      return request<T>(path, jsonInit("DELETE", body));
    },
    patch<T>(path: string, body?: unknown) {
      return request<T>(path, jsonInit("PATCH", body));
    },
  };
}
