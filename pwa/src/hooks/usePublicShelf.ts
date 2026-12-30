import { useCallback, useEffect, useRef, useState } from "react";
import { ApiClient } from "@/api/client";
import type { PublicShelfData } from "@/api/client";
import { DEFAULT_API_ENDPOINT } from "@/constants";

/** `code` = the shelf has an access code and none was accepted yet. */
export type PublicShelfLoadState =
  "loading" | "loaded" | "not-found" | "invalid" | "error" | "code";

type ShelfReadError = Error & { status?: number; code?: string };

function failedState({ status }: ShelfReadError): PublicShelfLoadState {
  if (status === 404) return "not-found";
  if (status === 400) return "invalid";
  if (status === 403) return "code";
  return "error";
}

function codeErrorText({ status, code }: ShelfReadError): string {
  if (code === "ACCESS_CODE_INVALID") return "密碼不對，請再確認一次。";
  if (status === 429) return "試太多次了，請等一分鐘再試。";
  return "載入失敗，請稍後再試。";
}

export interface PublicShelfReader {
  state: PublicShelfLoadState;
  data: PublicShelfData | null;
  /** True once the books shown needed an access code. */
  isProtected: boolean;
  /** Why the last submitted code did not open the shelf, or `""`. */
  codeError: string;
  submitting: boolean;
  reload: () => void;
  submitCode: (code: string) => Promise<void>;
}

/**
 * Reads one public shelf for a reader who holds only the link. A submitted code stays in the
 * request and is not kept anywhere, so a page reload asks for it again. Submitting leaves `state`
 * alone, so the form keeps its input and focus while the answer is on its way.
 */
export function usePublicShelf(shareToken: string): PublicShelfReader {
  const [state, setState] = useState<PublicShelfLoadState>("loading");
  const [data, setData] = useState<PublicShelfData | null>(null);
  const [isProtected, setIsProtected] = useState(false);
  const [codeError, setCodeError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  /** Only the newest read may report back; a slower, older answer is dropped. */
  const latestRead = useRef(0);

  const reload = useCallback(() => {
    const read = ++latestRead.current;
    setState("loading");
    setIsProtected(false);
    setCodeError("");
    setSubmitting(false);
    new ApiClient(DEFAULT_API_ENDPOINT).getPublicShelf(shareToken).then(
      (shelf) => {
        if (read !== latestRead.current) return;
        setData(shelf);
        setState("loaded");
      },
      (e: ShelfReadError) => {
        if (read === latestRead.current) setState(failedState(e));
      },
    );
  }, [shareToken]);

  const submitCode = useCallback(
    async (code: string) => {
      const read = ++latestRead.current;
      setSubmitting(true);
      setCodeError("");
      try {
        const client = new ApiClient(DEFAULT_API_ENDPOINT);
        const shelf = await client.getPublicShelf(shareToken, code);
        if (read !== latestRead.current) return;
        setData(shelf);
        setIsProtected(true);
        setSubmitting(false);
        setState("loaded");
      } catch (e) {
        if (read !== latestRead.current) return;
        setSubmitting(false);
        const error = e as ShelfReadError;
        if (error.status === 404) setState("not-found");
        else setCodeError(codeErrorText(error));
      }
    },
    [shareToken],
  );

  useEffect(() => {
    reload();
    return () => {
      latestRead.current += 1;
    };
  }, [reload]);

  return {
    state,
    data,
    isProtected,
    codeError,
    submitting,
    reload,
    submitCode,
  };
}
