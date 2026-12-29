import { useRef } from "react";
import type { ApiClient } from "@/api/client";
import { PublicShareScreens } from "@/components/PublicShareScreens";
import { useModalFocus } from "@/hooks/useModalFocus";
import { usePublicShelfList } from "@/hooks/usePublicShelfList";

export interface PublicShareDialogProps {
  userId: string;
  apiClient: ApiClient;
  defaultDisplayName: string;
  onClose: () => void;
}

export function PublicShareDialog({
  userId,
  apiClient,
  defaultDisplayName,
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
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40"
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="公開書櫃分享"
        tabIndex={-1}
        className="mx-4 max-h-[80vh] w-full max-w-[440px] overflow-y-auto rounded-xl bg-white p-4 leading-normal shadow-xl outline-none md:p-5"
        onClick={(e) => e.stopPropagation()}
      >
        <PublicShareScreens
          list={list}
          defaultDisplayName={defaultDisplayName}
          linkFor={(token) => `${window.location.origin}/public/${token}`}
          onRetry={handleRetry}
          onClose={onClose}
        />
      </div>
    </div>
  );
}
