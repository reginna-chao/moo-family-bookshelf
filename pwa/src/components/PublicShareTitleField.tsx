import { FIELD, HINT, INPUT } from "@/components/publicShareStyles";

export interface PublicShareTitleFieldProps {
  value: string;
  onChange: (value: string) => void;
}

/** The shelf name, on the create and the edit screen. */
export function PublicShareTitleField({
  value,
  onChange,
}: PublicShareTitleFieldProps) {
  return (
    <div>
      <label className={FIELD}>
        書單名稱
        <input
          value={value}
          onChange={(e) => onChange(e.target.value)}
          maxLength={60}
          placeholder="例如：想推薦給朋友的書"
          className={INPUT}
        />
      </label>
      <p className={HINT}>最多 60 個字，看到連結的人也會看到這個名稱。</p>
    </div>
  );
}
