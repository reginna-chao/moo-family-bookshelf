import { useEffect, useId, useRef, useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import { ChevronDown, Eye, EyeOff, Heart, HeartOff, Inbox } from "lucide-react";
import {
  BATCH_NONE_BORROWABLE_TEXT,
  borrowLimitReasonText,
} from "moo-family-bookshelf-shared/borrow/batchMessages";
import { useDismissableMenu } from "../hooks/useDismissableMenu";
import type { FamilyShelfBatch } from "./useFamilyShelfBatch";
// Twin: pwa/src/components/ShelfActionMenu.tsx — keep behaviour in step (.claude/rules/frontend.md → Extension ↔ PWA twins).

export interface ShelfActionMenuProps {
  /** Nothing on screen is ticked. */
  disabled: boolean;
  plan: Pick<FamilyShelfBatch["plan"], "toSend" | "remaining" | "overLimit">;
  marks: FamilyShelfBatch["marks"];
  onBorrow: () => void;
  onFavorite: () => void;
  onUnfavorite: () => void;
  onHide: () => void;
  onUnhide: () => void;
}

/** The items the keyboard can reach, in order. */
function enabledItems(menu: HTMLElement | null): HTMLButtonElement[] {
  return Array.from(
    menu?.querySelectorAll<HTMLButtonElement>(
      '[role="menuitem"]:not([disabled])',
    ) ?? [],
  );
}

/** Why the ticked books cannot be requested, or null when they can. */
function borrowBlockedReason(plan: ShelfActionMenuProps["plan"]) {
  if (plan.toSend.length === 0) return BATCH_NONE_BORROWABLE_TEXT;
  return plan.overLimit ? borrowLimitReasonText(plan.remaining) : null;
}

/**
 * The 「動作」 menu of the family-shelf multi-select. Every action is always
 * listed; one that would change nothing is disabled and skipped by the keyboard.
 * Choosing an item gives the focus back to the trigger before it acts, so the
 * confirm window has a stable opener to return the focus to.
 */
export function ShelfActionMenu({
  disabled,
  plan,
  marks,
  onBorrow,
  onFavorite,
  onUnfavorite,
  onHide,
  onUnhide,
}: ShelfActionMenuProps) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const reasonId = useId();
  const reason = borrowBlockedReason(plan);

  // preventScroll on every focus move: a scroll behind the menu closes it.
  const focusTrigger = () => triggerRef.current?.focus({ preventScroll: true });

  // Read off getRootNode(): document.activeElement stops at the shadow host.
  const activeElement = (): Element | null => {
    const root = menuRef.current?.getRootNode() as Document | ShadowRoot | null;
    return root?.activeElement ?? null;
  };

  const close = () => {
    const focusWasInside = menuRef.current?.contains(activeElement()) === true;
    setOpen(false);
    if (focusWasInside) focusTrigger();
  };

  useDismissableMenu({ isOpen: open, onClose: close, triggerRef, menuRef });

  useEffect(() => {
    if (open) enabledItems(menuRef.current)[0]?.focus({ preventScroll: true });
  }, [open]);

  const moveFocus = (dir: 1 | -1) => {
    const items = enabledItems(menuRef.current);
    const current = items.findIndex((el) => el === activeElement());
    const next = (current + dir + items.length) % items.length;
    items[next]?.focus({ preventScroll: true });
  };

  const handleKeyDown = (e: KeyboardEvent) => {
    if (e.key === "ArrowDown" || (e.key === "Tab" && !e.shiftKey)) {
      e.preventDefault();
      moveFocus(1);
    } else if (e.key === "ArrowUp" || e.key === "Tab") {
      e.preventDefault();
      moveFocus(-1);
    } else if (e.key === "Escape") {
      e.preventDefault();
      // Only the menu closes, not anything around it that listens for Escape.
      e.stopPropagation();
      close();
    }
  };

  const renderItem = (
    icon: ReactNode,
    label: string,
    enabled: boolean,
    onSelect: () => void,
    describedBy?: string,
  ) => (
    <button
      type="button"
      role="menuitem"
      disabled={!enabled}
      aria-describedby={describedBy}
      onClick={() => {
        setOpen(false);
        focusTrigger();
        onSelect();
      }}
      className="moo-category__option moo-shelf-action-menu__item"
    >
      <span className="moo-member-filter__option-label">
        {icon}
        {label}
      </span>
    </button>
  );

  const icon = { size: 16, "aria-hidden": true } as const;
  const separator = (
    <div role="separator" className="moo-shelf-action-menu__separator" />
  );
  const borrowLabel =
    reason === null ? `申請借閱 ${plan.toSend.length} 本` : "申請借閱";
  const panelClass =
    reason === null
      ? "moo-shelf-action-menu__panel"
      : "moo-shelf-action-menu__panel moo-shelf-action-menu__panel--wide";

  return (
    <div className="moo-shelf-action-menu">
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen((prev) => !prev)}
        className="moo-button moo-button--sm moo-shelf-action-menu__trigger"
      >
        動作
        <ChevronDown {...icon} />
      </button>
      {open && (
        <div
          ref={menuRef}
          role="menu"
          aria-label="批次動作"
          onKeyDown={handleKeyDown}
          className={panelClass}
        >
          {renderItem(
            <Inbox {...icon} />,
            borrowLabel,
            reason === null,
            onBorrow,
            reason === null ? undefined : reasonId,
          )}
          {reason !== null && (
            <p id={reasonId} className="moo-shelf-action-menu__reason">
              {reason}
            </p>
          )}
          {separator}
          {renderItem(
            <Heart {...icon} />,
            "加入最愛",
            marks.canFavorite,
            onFavorite,
          )}
          {renderItem(
            <HeartOff {...icon} />,
            "取消最愛",
            marks.canUnfavorite,
            onUnfavorite,
          )}
          {separator}
          {renderItem(<EyeOff {...icon} />, "隱藏", marks.canHide, onHide)}
          {renderItem(<Eye {...icon} />, "取消隱藏", marks.canUnhide, onUnhide)}
        </div>
      )}
    </div>
  );
}
