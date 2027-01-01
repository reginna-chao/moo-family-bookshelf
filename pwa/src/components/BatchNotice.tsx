import type { BatchNoticeState } from "@/hooks/useFamilyShelfBatch";

export interface BatchNoticeProps {
  /** null renders nothing. */
  notice: BatchNoticeState | null;
}

const TONE_CLASS: Record<BatchNoticeState["tone"], string> = {
  success: "border-green-200 bg-green-100 text-green-800",
  warning: "border-amber-200 bg-amber-100 text-amber-800",
};

/**
 * What a batch action on the family shelf did, floating just above the action
 * bar the action was started from. Fixed, not sticky: `<main>` in App.tsx is the
 * scroll container `sticky` looks to, but it grows with the list and the window
 * scrolls instead. Under the bar (z-30), so its open menu covers the notice. A
 * new `key` re-mounts the live region, so a repeated text is read out again.
 */
export function BatchNotice({ notice }: BatchNoticeProps) {
  if (notice === null) return null;
  return (
    <div
      key={notice.key}
      role="status"
      className={`fixed inset-x-4 bottom-[calc(var(--bottom-nav-total)_+_var(--floating-bar-height)_+_9px)] z-20 mx-auto max-w-[416px] rounded-md border px-3 py-2 text-xs leading-snug shadow-md ${TONE_CLASS[notice.tone]}`}
    >
      {notice.text}
    </div>
  );
}
