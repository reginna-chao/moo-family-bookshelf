import { useEffect, useRef, useState } from "react";
import { useIsMounted } from "@/hooks/useIsMounted";
import { publicShelfRefusalMessage } from "@/utils/publicShareMessages";
import type { PublicShelfListControls } from "@/hooks/usePublicShelfList";
// Twin: extension/src/dialog/usePublicShelfLinkActions.ts — keep identical; parity-tested (.claude/rules/frontend.md → Extension ↔ PWA twins).

export interface UsePublicShelfLinkActionsParams extends Pick<
  PublicShelfListControls,
  "resetToken" | "remove"
> {
  shelfId: string;
  /** Another write started, or a reply ended the doubt: an unanswered action is not the last word. */
  superseded: boolean;
}

export interface PublicShelfLinkActions {
  /** A reset or deletion is queued or on the wire. */
  busy: boolean;
  /** Why the last one was refused; an unknown outcome is in the list hook's `inDoubt`. */
  errorMsg: string;
  /** The last one had an unknown outcome and is not superseded, so its message belongs beside it. */
  unanswered: boolean;
  reset: () => void;
  /** `failedMessage` is the fallback copy when the server's reason is unknown. */
  remove: (failedMessage: string) => void;
  /** Resolves once nothing is pending; `false` = the action it waited for failed. */
  settled: () => Promise<boolean>;
}

/** The two actions that end a shelf's current link. */
export function usePublicShelfLinkActions({
  shelfId,
  superseded,
  resetToken,
  remove,
}: UsePublicShelfLinkActionsParams): PublicShelfLinkActions {
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");
  const [unanswered, setUnanswered] = useState(false);
  const pending = useRef<Promise<boolean> | null>(null);
  const isMounted = useIsMounted();

  useEffect(() => {
    if (superseded) setUnanswered(false);
  }, [superseded]);

  const run = async (send: () => Promise<unknown>, failedMessage: string) => {
    setErrorMsg("");
    setBusy(true);
    let failure: { message: string } | null = null;
    try {
      await send();
    } catch (e) {
      failure = { message: publicShelfRefusalMessage(e, failedMessage) };
    }
    pending.current = null;
    // A deleted shelf's screen is already gone here.
    if (isMounted()) {
      setErrorMsg(failure?.message ?? "");
      setUnanswered(failure?.message === "");
      setBusy(false);
    }
    return failure === null;
  };

  return {
    busy,
    errorMsg,
    unanswered,
    reset: () => {
      pending.current = run(() => resetToken(shelfId), "重設失敗");
    },
    remove: (failedMessage) => {
      pending.current = run(() => remove(shelfId), failedMessage);
    },
    settled: async () => (await pending.current) ?? true,
  };
}
