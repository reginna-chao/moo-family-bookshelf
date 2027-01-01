import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import {
  ChevronDown,
  Eye,
  EyeOff,
  Heart,
  HeartOff,
  Inbox,
  type LucideIcon,
} from "lucide-react";
import {
  BATCH_NONE_BORROWABLE_TEXT,
  borrowLimitReasonText,
} from "moo-family-bookshelf-shared/borrow/batchMessages";
import { useDismissableMenu } from "@/hooks/useDismissableMenu";
import type { FamilyShelfBatch } from "@/hooks/useFamilyShelfBatch";
// Twin: extension/src/dialog/ShelfActionMenu.tsx — keep behaviour in step (.claude/rules/frontend.md → Extension ↔ PWA twins).

export interface ShelfActionMenuProps extends Pick<
  FamilyShelfBatch,
  "plan" | "marks" | "onFavorite" | "onUnfavorite" | "onHide" | "onUnhide"
> {
  /** No book is ticked. */
  disabled: boolean;
  onBorrow: () => void;
}

const ENABLED_ITEM = '[role="menuitem"]:not(:disabled)';
const SEPARATOR = <div role="separator" className="my-1 h-px bg-gray-200" />;

/** Why the ticked books cannot be requested; null when they can. */
function borrowBlockedReason(plan: FamilyShelfBatch["plan"]): string | null {
  if (plan.toSend.length === 0) return BATCH_NONE_BORROWABLE_TEXT;
  if (plan.overLimit) return borrowLimitReasonText(plan.remaining);
  return null;
}

interface MenuItemProps {
  icon: LucideIcon;
  label: string;
  disabled: boolean;
  /** Shown under a disabled item. */
  reason?: string | null;
  onSelect: () => void;
}

function MenuItem({
  icon: Icon,
  label,
  disabled,
  reason = null,
  onSelect,
}: MenuItemProps) {
  const reasonId = useId();
  return (
    <>
      <button
        type="button"
        role="menuitem"
        disabled={disabled}
        aria-describedby={reason === null ? undefined : reasonId}
        onClick={onSelect}
        className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-gray-700 outline-none enabled:hover:bg-gray-50 focus:bg-gray-50 disabled:text-gray-400"
      >
        <Icon size={16} aria-hidden="true" className="flex-shrink-0" />
        {label}
      </button>
      {reason !== null && (
        <p id={reasonId} className="pb-2 pl-9 pr-3 text-xs text-gray-500">
          {reason}
        </p>
      )}
    </>
  );
}

/**
 * 「動作」 button and its menu of batch actions, opening upwards. Every action is
 * always listed; one that would change nothing is disabled. Opening focuses the
 * first enabled item; Arrow keys / Tab move between the enabled ones. Choosing
 * an item hands the focus back to the button before the action runs, so a
 * window the action opens has a lasting element to return the focus to.
 */
export function ShelfActionMenu({
  disabled,
  plan,
  marks,
  onBorrow,
  ...prefActions
}: ShelfActionMenuProps) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const reason = borrowBlockedReason(plan);
  const { onFavorite, onUnfavorite, onHide, onUnhide } = prefActions;

  const focusTrigger = () => triggerRef.current?.focus({ preventScroll: true });
  const close = () => {
    const wasInside = menuRef.current?.contains(document.activeElement);
    setOpen(false);
    if (wasInside) focusTrigger();
  };
  useDismissableMenu({ isOpen: open, onClose: close, triggerRef, menuRef });

  useEffect(() => {
    if (!open) return;
    menuRef.current
      ?.querySelector<HTMLButtonElement>(ENABLED_ITEM)
      ?.focus({ preventScroll: true });
  }, [open]);

  const select = (action: () => void) => () => {
    setOpen(false);
    focusTrigger();
    action();
  };

  const moveFocus = (step: 1 | -1) => {
    const items = Array.from(
      menuRef.current?.querySelectorAll<HTMLButtonElement>(ENABLED_ITEM) ?? [],
    );
    if (items.length === 0) return;
    const current = items.findIndex((el) => el === document.activeElement);
    const next = items[(current + step + items.length) % items.length];
    next.focus({ preventScroll: true });
  };

  const handleMenuKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      // Handled here: the document-level listener would focus without preventScroll.
      e.stopPropagation();
      close();
      return;
    }
    if (e.key !== "Tab" && e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const backwards = e.key === "ArrowUp" || (e.key === "Tab" && e.shiftKey);
    moveFocus(backwards ? -1 : 1);
  };

  const prefItem = (
    icon: LucideIcon,
    label: string,
    enabled: boolean,
    action: () => void,
  ) => (
    <MenuItem
      icon={icon}
      label={label}
      disabled={!enabled}
      onSelect={select(action)}
    />
  );

  const openClasses = open
    ? "bg-blue-700 ring-[3px] ring-blue-200"
    : "bg-blue-600 enabled:hover:bg-blue-700";
  return (
    <div className="relative inline-flex">
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen((prev) => !prev)}
        className={`inline-flex h-9 items-center gap-1 rounded-lg px-3 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:bg-gray-200 disabled:text-gray-400 ${openClasses}`}
      >
        動作
        <ChevronDown size={16} aria-hidden="true" />
      </button>
      {open && (
        <div
          ref={menuRef}
          role="menu"
          aria-label="批次動作"
          onKeyDown={handleMenuKeyDown}
          className={`absolute bottom-[calc(100%+6px)] left-0 rounded-lg border border-gray-200 bg-white py-1 shadow-lg z-50 ${reason === null ? "w-[180px]" : "w-[min(240px,calc(100vw-120px))]"}`}
        >
          <MenuItem
            icon={Inbox}
            label={
              reason === null ? `申請借閱 ${plan.toSend.length} 本` : "申請借閱"
            }
            disabled={reason !== null}
            reason={reason}
            onSelect={select(onBorrow)}
          />
          {SEPARATOR}
          {prefItem(Heart, "加入最愛", marks.canFavorite, onFavorite)}
          {prefItem(HeartOff, "取消最愛", marks.canUnfavorite, onUnfavorite)}
          {SEPARATOR}
          {prefItem(EyeOff, "隱藏", marks.canHide, onHide)}
          {prefItem(Eye, "取消隱藏", marks.canUnhide, onUnhide)}
        </div>
      )}
    </div>
  );
}
