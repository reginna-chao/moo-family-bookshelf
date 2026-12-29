import browser from "webextension-polyfill";
import { dropSeriesIfTooLarge } from "moo-family-bookshelf-shared/personal/seriesBodyFit";
import {
  ApiClient,
  BookEntry,
  PersonalBooks,
  PERSONAL_BOOKS_SCHEMA_VERSION,
} from "../api/client";
import { PERSONAL_BOOKS_CACHE_KEY, DISPLAY_NAME_KEY } from "../constants";
import { readOwnedCachedBooks } from "./personalBooksCache";
import { pinSyncApi, type SyncApi } from "../sync/pinnedSyncApi";

type ServerRecordState = "present" | "absent" | "unknown";

/** Whether the server already holds a personal-books record for `userId`. */
async function readServerRecordState(
  userId: string,
  api: Pick<SyncApi, "getPersonalBooks">,
): Promise<ServerRecordState> {
  try {
    const response = await api.getPersonalBooks(userId);
    if (response.error) return "unknown";
    return response.data ? "present" : "absent";
  } catch {
    return "unknown";
  }
}

/** PUT the cached books as the user's first server record; true when the server accepted it. */
async function uploadCachedBooks(
  userId: string,
  displayName: string,
  books: BookEntry[],
  api: Pick<SyncApi, "updatePersonalBooks">,
): Promise<boolean> {
  const personalBooks: PersonalBooks = {
    schemaVersion: PERSONAL_BOOKS_SCHEMA_VERSION,
    userId,
    displayName,
    books,
    lastUpdated: new Date().toISOString(),
  };
  // The cache holds series (every personal-shelf save rewrites it), so this PUT needs the size check too.
  const response = await api.updatePersonalBooks(
    userId,
    dropSeriesIfTooLarge(personalBooks),
  );
  return !response.error;
}

/**
 * Upload cached personal books as plaintext JSON — ONLY when the server has no
 * record yet. An existing record is authoritative: the cache is display-only
 * and may hold ids the server has since replaced, so it is discarded instead
 * of overwriting the record.
 * The cache is removed only after a successful upload or when the server record
 * exists. It is kept when the server cannot be checked or the upload fails
 * (error response or thrown request), so a later attempt can retry it.
 * A cache not owned by `userId` (or in the legacy format) is deleted, never uploaded.
 * Calls stay on the endpoint read at entry (#471): a call made after it changes
 * is not sent, and the cache is kept.
 * Best-effort and never throws: failures do not block family create/join.
 */
export async function migratePersonalBooksCache(
  userId: string,
  apiClient: ApiClient,
): Promise<void> {
  try {
    const api = pinSyncApi(apiClient);
    const result = await browser.storage.local.get([
      PERSONAL_BOOKS_CACHE_KEY,
      DISPLAY_NAME_KEY,
    ]);
    const raw = result[PERSONAL_BOOKS_CACHE_KEY] as string | undefined;
    if (!raw) return;
    const cachedBooks = readOwnedCachedBooks(raw, userId);
    if (cachedBooks === null) {
      await browser.storage.local.remove([PERSONAL_BOOKS_CACHE_KEY]);
      return;
    }

    const serverRecord = await readServerRecordState(userId, api);
    if (serverRecord === "unknown") {
      console.warn(
        "[Onboarding] Could not check the server's personal books; keeping the cache, not uploading it",
      );
      return;
    }
    if (serverRecord === "absent") {
      const storedDisplayName =
        (result[DISPLAY_NAME_KEY] as string | undefined) ?? "";
      const uploaded = await uploadCachedBooks(
        userId,
        storedDisplayName,
        cachedBooks,
        api,
      );
      if (!uploaded) {
        console.warn(
          "[Onboarding] The server rejected the personal books cache upload; keeping the cache for a later retry",
        );
        return;
      }
    }
    await browser.storage.local.remove([PERSONAL_BOOKS_CACHE_KEY]);
  } catch {
    // Best-effort: keep the cache for a later retry and never block family join/create.
    console.warn("[Onboarding] Failed to migrate personal books cache");
  }
}
