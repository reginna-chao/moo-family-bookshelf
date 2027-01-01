/** Limits on a viewer's hidden / favorite lists. Import-free on purpose. */

/** Most entries the server stores in each list (hidden, favorites). */
export const FAMILY_PREF_MAX_ENTRIES = 3000;

/**
 * Most hidden + favorite entries a batch action may leave behind. Every save
 * sends both lists in one body: an entry is at most 64 + 1 + 32 characters plus
 * quotes and a comma (100 bytes), so 2500 entries stay below the 256 KB body cap
 * of `PUT /api/user/:id/family-prefs`, and below `FAMILY_PREF_MAX_ENTRIES` in
 * either list alone.
 */
export const FAMILY_PREF_BATCH_TOTAL_MAX = 2500;
