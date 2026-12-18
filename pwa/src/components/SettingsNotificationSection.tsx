import { useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import type { ApiClient } from "@/api/client";
import {
  useBorrowNotifications,
  type BorrowNotificationStatus,
} from "@/hooks/useBorrowNotifications";
import {
  DENIED,
  HINT,
  LOAD_FAILED,
  LOADING,
  NEEDS_INSTALL,
  SECTION_TITLE,
  SWITCH_LABEL,
  UNSUPPORTED,
} from "@/utils/borrowNotificationMessages";

/** Statuses whose own line replaces the hint; the switch cannot be used in any of them. */
const STATUS_NOTES: ReadonlyMap<BorrowNotificationStatus, string> = new Map([
  ["loading", LOADING],
  ["needs-install", NEEDS_INSTALL],
  ["unsupported", UNSUPPORTED],
  ["denied", DENIED],
  ["load-failed", LOAD_FAILED],
]);

interface SettingsNotificationSectionProps {
  userId: string;
  apiClient: ApiClient;
}

/**
 * Settings-page 「通知」: this device's 借閱通知 switch. Hidden altogether when
 * the server has no notifications set up. Its state lives here, not in the
 * collapsible body, so collapsing keeps it.
 */
export function SettingsNotificationSection({
  userId,
  apiClient,
}: SettingsNotificationSectionProps) {
  const [open, setOpen] = useState(true);
  const { status, error, enable, disable } = useBorrowNotifications(
    apiClient,
    userId,
  );
  if (status === "not-configured") return null;

  const isOn = status === "on";
  const note = STATUS_NOTES.get(status);
  return (
    <section className="mb-6 pt-6 border-t border-gray-200">
      <button
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="flex items-center gap-1.5 text-sm font-medium text-gray-500 w-full"
      >
        {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        {SECTION_TITLE}
      </button>

      {open && (
        <div className="mt-3">
          <NotificationSwitch
            isOn={isOn}
            disabled={!isOn && status !== "off"}
            busy={status === "busy"}
            onToggle={isOn ? disable : enable}
          />
          <p className="text-gray-400 text-xs mt-1.5">{note ?? HINT}</p>
          {error && <p className="text-xs mt-1.5 text-red-600">{error}</p>}
        </div>
      )}
    </section>
  );
}

interface NotificationSwitchProps {
  isOn: boolean;
  disabled: boolean;
  busy: boolean;
  onToggle: () => void;
}

function NotificationSwitch({
  isOn,
  disabled,
  busy,
  onToggle,
}: NotificationSwitchProps) {
  return (
    <button
      role="switch"
      aria-checked={isOn}
      aria-label={SWITCH_LABEL}
      aria-busy={busy}
      disabled={disabled}
      onClick={onToggle}
      className="flex items-center gap-2 text-sm text-gray-700 disabled:opacity-50"
    >
      <span
        className={`relative inline-block w-8 h-[18px] rounded-full transition-colors ${
          isOn ? "bg-blue-600" : "bg-gray-300"
        }`}
      >
        <span
          className={`absolute top-0.5 block w-3.5 h-3.5 rounded-full bg-white transition-[left] ${
            isOn ? "left-[16px]" : "left-0.5"
          }`}
        />
      </span>
      {SWITCH_LABEL}
    </button>
  );
}
