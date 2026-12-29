import { useRef, useState } from "react";
import { useIsMounted } from "@/hooks/useIsMounted";
import { publicShelfErrorMessage } from "@/utils/publicShareMessages";
import type { PublicShelfListControls } from "@/hooks/usePublicShelfList";
// Twin: extension/src/dialog/usePublicShelfLinkActions.ts — keep identical; parity-tested (.claude/rules/frontend.md → Extension ↔ PWA twins).

export interface UsePublicShelfLinkActionsParams extends Pick<
  PublicShelfListControls,
  "resetToken" | "remove"
> {
  shelfId: string;
}

export interface PublicShelfLinkActions {
  /** A reset or deletion is queued or on the wire. */
  busy: boolean;
  errorMsg: string;
  reset: () => void;
  /** `failedMessage` is the fallback copy when the server's reason is unknown. */
  remove: (failedMessage: string) => void;
  /** Resolves once nothing is pending; `false` = the action it waited for failed. */
  settled: () => Promise<boolean>;
}

/** The two actions that end a shelf's current link. */
export function usePublicShelfLinkActions({
  shelfId,
  resetToken,
  remove,
}: UsePublicShelfLinkActionsParams): PublicShelfLinkActions {
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");
  const pending = useRef<Promise<boolean> | null>(null);
  const isMounted = useIsMounted();

  const run = async (send: () => Promise<unknown>, failedMessage: string) => {
    setErrorMsg("");
    setBusy(true);
    let failure = "";
    try {
      await send();
    } catch (e) {
      failure = publicShelfErrorMessage(e, failedMessage);
    }
    pending.current = null;
    // A deleted shelf's screen is already gone here.
    if (isMounted()) {
      setErrorMsg(failure);
      setBusy(false);
    }
    return failure === "";
  };

  return {
    busy,
    errorMsg,
    reset: () => {
      pending.current = run(() => resetToken(shelfId), "重設失敗");
    },
    remove: (failedMessage) => {
      pending.current = run(() => remove(shelfId), failedMessage);
    },
    settled: async () => (await pending.current) ?? true,
  };
}
