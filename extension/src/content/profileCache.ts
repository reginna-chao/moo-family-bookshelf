/** Opportunistic profile caching on `#/me`, for the STORED account only: with none stored, or on another
 *  account's visit (#271), nothing is written. See docs/architecture.md → 讀墨帳號確認（已加入家庭時）. */

import browser from "webextension-polyfill";
import { scrapeUserEmail, scrapeDisplayName } from "./scraper";
import { compareAccountIdentity } from "./accountIdentity";
import { isExtensionContextValid } from "../utils/extensionContext";
import { USER_ID_KEY, DISPLAY_NAME_KEY } from "../constants";

async function cacheProfileIfStoredAccount(): Promise<void> {
  try {
    const stored = await browser.storage.local.get([USER_ID_KEY]);
    const storedUserId = stored[USER_ID_KEY];
    // Before setup the user has not agreed to anything yet, so the page must not even be read.
    if (typeof storedUserId !== "string") return;

    const email = scrapeUserEmail();
    if (!email) return;
    const displayName = scrapeDisplayName() ?? "";
    if ((await compareAccountIdentity(email, storedUserId)) !== "match") return;
    await browser.storage.local.set({ [DISPLAY_NAME_KEY]: displayName });
  } catch {
    // Best-effort cache: an unreadable store or a failed hash writes nothing.
  }
}

/**
 * Opportunistically scrape the profile when on the #/me page and cache the
 * display name in chrome.storage.local. Without a stored account — so before
 * the user agreed and set one up — nothing is scraped or written. The email is
 * scraped only to confirm the stored account and is never stored (#359).
 */
export function tryScrapeAndCacheProfile(): void {
  if (!isExtensionContextValid()) return;
  if (!location.hash.includes("/me")) return;

  // Delay slightly to let React render the profile panel
  setTimeout(() => {
    void cacheProfileIfStoredAccount();
  }, 1000);
}
