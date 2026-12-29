import { useId, type ReactNode } from "react";
import { PublicShareWarning } from "@/components/PublicShareNotices";
import {
  BUTTON_SM,
  FIELD,
  HINT,
  INPUT,
  PRIMARY,
  ROW,
} from "@/components/publicShareStyles";

const EXPIRES_OPTIONS: Array<{ label: string; value: number | null }> = [
  { label: "7 天", value: 7 },
  { label: "30 天", value: 30 },
  { label: "60 天", value: 60 },
  { label: "90 天", value: 90 },
  { label: "永久", value: null },
];

export interface PublicShareExpiresSelectProps {
  label: string;
  value: number | null;
  onChange: (value: number | null) => void;
  disabled?: boolean;
  /** Shown on the same row, after the select. */
  children?: ReactNode;
}

export function PublicShareExpiresSelect({
  label,
  value,
  onChange,
  disabled = false,
  children,
}: PublicShareExpiresSelectProps) {
  const selectId = useId();
  return (
    <div className={FIELD}>
      <label htmlFor={selectId}>{label}</label>
      <div className={ROW}>
        <select
          id={selectId}
          value={String(value)}
          disabled={disabled}
          onChange={(e) =>
            onChange(e.target.value === "null" ? null : Number(e.target.value))
          }
          className={`moo-form-select bg-white pr-9 ${INPUT}`}
        >
          {EXPIRES_OPTIONS.map((opt) => (
            <option key={String(opt.value)} value={String(opt.value)}>
              {opt.label}
            </option>
          ))}
        </select>
        {children}
      </div>
    </div>
  );
}

export interface PublicShareExpiryFieldProps {
  /** The saved shelf's expiry; `null` = never. */
  expiresAt: number | null;
  value: number | null;
  onChange: (value: number | null) => void;
}

function formatDate(time: number): string {
  return new Date(time).toLocaleDateString("zh-TW");
}

/** Expiry of a shelf that is still open: a change takes effect at once. */
export function PublicShareExpiryField({
  expiresAt,
  value,
  onChange,
}: PublicShareExpiryFieldProps) {
  return (
    <div>
      <PublicShareExpiresSelect
        label="過期時間"
        value={value}
        onChange={onChange}
      />
      <p className={HINT}>
        {expiresAt === null
          ? "沒有到期日，關閉分享前都有效。"
          : `${formatDate(expiresAt)} 到期。改選天數會從今天重新算起。`}
      </p>
    </div>
  );
}

export interface PublicShareReopenProps extends PublicShareExpiryFieldProps {
  disabled: boolean;
  onReopen: () => void;
}

/** Expiry of an expired shelf: only a draft until 重新開放 is pressed. */
export function PublicShareReopen({
  expiresAt,
  value,
  onChange,
  disabled,
  onReopen,
}: PublicShareReopenProps) {
  const since = expiresAt === null ? "" : `在 ${formatDate(expiresAt)} `;
  return (
    <PublicShareWarning>
      <p>
        {`這份書單${since}過期了，連結現在打不開。重新開放後，同一個連結就能再用。`}
      </p>
      <PublicShareExpiresSelect
        label="重新開放多久"
        value={value}
        onChange={onChange}
      >
        <button
          type="button"
          onClick={onReopen}
          disabled={disabled}
          className={`${BUTTON_SM} ${PRIMARY}`}
        >
          重新開放
        </button>
      </PublicShareExpiresSelect>
    </PublicShareWarning>
  );
}
