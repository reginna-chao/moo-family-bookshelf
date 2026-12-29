import { useState, useMemo, useEffect, useRef, useCallback } from "react";
// Twin: extension/src/dialog/useSearch.ts — keep identical; parity-tested (.claude/rules/frontend.md → Extension ↔ PWA twins).

interface Searchable {
  title: string;
  author: string;
  /** Extra text an item is also found by (the family shelf passes the series name). */
  searchAlias?: string;
}

interface UseSearchResult<T> {
  searchTerm: string;
  setSearchTerm: (term: string) => void;
  resetSearch: () => void;
  filteredItems: T[];
  isFiltering: boolean;
}

/**
 * Hook for client-side search with debounce.
 * Performs case-insensitive substring matching on title, author and searchAlias.
 */
export function useSearch<T extends Searchable>(
  items: T[],
  debounceMs = 300,
): UseSearchResult<T> {
  const [searchTerm, setSearchTerm] = useState("");
  const [debouncedTerm, setDebouncedTerm] = useState("");
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
    }
    timerRef.current = setTimeout(() => {
      setDebouncedTerm(searchTerm);
    }, debounceMs);

    return () => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
      }
    };
  }, [searchTerm, debounceMs]);

  const filteredItems = useMemo(() => {
    const term = debouncedTerm.trim().toLowerCase();
    if (term === "") return items;
    return items.filter(
      (item) =>
        item.title.toLowerCase().includes(term) ||
        item.author.toLowerCase().includes(term) ||
        (item.searchAlias?.toLowerCase().includes(term) ?? false),
    );
  }, [items, debouncedTerm]);

  const isFiltering = debouncedTerm.trim() !== "";

  const resetSearch = useCallback(() => {
    setSearchTerm("");
    setDebouncedTerm("");
  }, []);

  return { searchTerm, setSearchTerm, resetSearch, filteredItems, isFiltering };
}
