import { useEffect, useRef, type RefObject } from "react";
import type { ApiClient } from "../api/client";
import { PublicShareScreens } from "./PublicShareScreens";
import { usePublicShelfList } from "./usePublicShelfList";

export interface PublicShareDialogProps {
  userId: string;
  apiClient: ApiClient;
  defaultDisplayName: string;
  /** Override default PWA origin (for self-hosters). Empty string is treated as unset. */
  pwaOrigin?: string;
  onClose: () => void;
}

/** Focusable descendants, in DOM order, that Tab can reach. */
const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  '[tabindex]:not([tabindex="-1"])',
].join(",");

/** Escape closes the modal (mirrors ManualLendDialog). */
function useEscapeToClose(onClose: () => void): void {
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handler);
    return () => {
      window.removeEventListener("keydown", handler);
    };
  }, [onClose]);
}

/** Keeps Tab / Shift+Tab inside the modal: `aria-modal="true"` only hints assistive tech, so the
 *  keyboard would otherwise walk the shelf controls behind the overlay. */
function useFocusTrap(containerRef: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key !== "Tab") return;
      const items = Array.from(
        container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
      );
      if (items.length === 0) return;
      const root = container.getRootNode() as Document | ShadowRoot;
      // ReauthModal opens over this window and is not part of it.
      const modals = root.querySelectorAll('[aria-modal="true"]');
      if (modals[modals.length - 1] !== container) return;
      const ahead = e.shiftKey
        ? Node.DOCUMENT_POSITION_PRECEDING
        : Node.DOCUMENT_POSITION_FOLLOWING;
      const active = root.activeElement;
      // The container and a screen's title (tabIndex=-1) are inside without being items.
      const isInside = active !== null && container.contains(active);
      if (
        isInside &&
        items.some((el) => active.compareDocumentPosition(el) & ahead)
      ) {
        return;
      }
      e.preventDefault();
      const target = e.shiftKey ? items[items.length - 1] : items[0];
      target.focus();
    };
    // On window: a focused button that gets disabled or removed drops the focus to <body>, outside the
    // container. In the capture phase, so the page cannot stop the event first.
    window.addEventListener("keydown", handler, true);
    return () => {
      window.removeEventListener("keydown", handler, true);
    };
  }, [containerRef]);
}

export function PublicShareDialog({
  userId,
  apiClient,
  defaultDisplayName,
  pwaOrigin,
  onClose,
}: PublicShareDialogProps) {
  const list = usePublicShelfList({ userId, apiClient });
  const dialogRef = useRef<HTMLDivElement>(null);

  useEscapeToClose(onClose);
  useFocusTrap(dialogRef);

  // Focus the modal on open (it follows the shelf controls in DOM order) and the opener (公開分享)
  // on close; getRootNode() finds the real focused element, retargeted in the shadow tree.
  useEffect(() => {
    const root = dialogRef.current?.getRootNode();
    const opener =
      root instanceof ShadowRoot || root instanceof Document
        ? root.activeElement
        : null;
    dialogRef.current?.focus();
    return () => {
      if (opener instanceof HTMLElement) opener.focus();
    };
  }, []);

  const handleRetry = () => {
    // The pressed button goes away while loading; keep the focus inside the modal.
    dialogRef.current?.focus();
    list.reload();
  };

  return (
    <div className="moo-public-share__overlay" onClick={onClose}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="公開書櫃分享"
        tabIndex={-1}
        className="moo-public-share"
        onClick={(e) => e.stopPropagation()}
      >
        <PublicShareScreens
          list={list}
          defaultDisplayName={defaultDisplayName}
          linkFor={(token) => apiClient.getPublicShelfUrl(token, pwaOrigin)}
          onRetry={handleRetry}
          onClose={onClose}
        />
      </div>
    </div>
  );
}
