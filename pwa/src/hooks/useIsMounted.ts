import { useCallback, useEffect, useRef } from "react";
// Twin: extension/src/hooks/useIsMounted.ts — keep identical; parity-tested (.claude/rules/frontend.md → Extension ↔ PWA twins).

/** For replies that land late: false once the component is gone, so it must not set state. */
export function useIsMounted(): () => boolean {
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  return useCallback(() => mountedRef.current, []);
}
