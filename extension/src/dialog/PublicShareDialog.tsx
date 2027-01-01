import { useRef } from "react";
import type { ApiClient } from "../api/client";
import { PublicShareScreens } from "./PublicShareScreens";
import { useModalFocus } from "./useModalFocus";
import { usePublicShelfList } from "./usePublicShelfList";

export interface PublicShareDialogProps {
  userId: string;
  apiClient: ApiClient;
  defaultDisplayName: string;
  /** Override default PWA origin (for self-hosters). Empty string is treated as unset. */
  pwaOrigin?: string;
  onClose: () => void;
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

  useModalFocus(dialogRef, onClose);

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
