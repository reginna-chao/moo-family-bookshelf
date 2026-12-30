import { useId, useState } from "react";
import { BoolFlag } from "../api/client";
import { PublicShareCodeValue } from "./PublicShareCodeValue";
import { PublicShareConfirm, PublicShareWarning } from "./PublicShareNotices";

export interface PublicShareCodeOptionProps {
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}

/** On the create screen: whether the new shelf gets an access code. */
export function PublicShareCodeOption({
  checked,
  disabled,
  onChange,
}: PublicShareCodeOptionProps) {
  const hintId = useId();
  return (
    <div>
      <label className="moo-public-share__check">
        <input
          type="checkbox"
          checked={checked}
          disabled={disabled}
          aria-describedby={hintId}
          onChange={(e) => onChange(e.target.checked)}
        />
        加上密碼
      </label>
      <p id={hintId} className="moo-public-share__hint">
        朋友要輸入密碼才看得到書單。密碼由系統產生，建立後可以和連結一起複製。
      </p>
    </div>
  );
}

interface CodeStateProps {
  /** As on the shelf: `undefined` = no code, `""` = there is one but it cannot be read. */
  accessCode: string | undefined;
  /** An expired shelf has no 重設網址 button, so its texts must not send the user there first. */
  expired: boolean;
  /** A write is queued or on the wire. */
  disabled: boolean;
}

/** The code itself and how to change it, or what the switch does while it is off. */
function CodeState({ accessCode, expired, disabled }: CodeStateProps) {
  if (accessCode === undefined) {
    return (
      <p className="moo-public-share__hint">
        打開後，拿到連結的人要輸入密碼才看得到書單。約一分鐘內生效。
      </p>
    );
  }
  if (accessCode === "") {
    return (
      <PublicShareWarning>
        <p>
          {expired
            ? "密碼讀不到了。請先重新開放，再按「重設網址」換一組新的連結和密碼。"
            : "密碼讀不到了，現在沒有人打得開這個連結。按「重設網址」會換一組新的連結和密碼。"}
        </p>
      </PublicShareWarning>
    );
  }
  const howToChange = expired
    ? "想換密碼，請先重新開放，再按「重設網址」。"
    : "想換密碼，請按下面的「重設網址」。";
  return (
    <div>
      <PublicShareCodeValue accessCode={accessCode} disabled={disabled} />
      <p className="moo-public-share__hint">
        {`${howToChange}網址也會跟著變，要把新的連結和密碼重新傳給朋友。`}
      </p>
    </div>
  );
}

export interface PublicShareAccessCodeProps extends CodeStateProps {
  /** False = the server does not check codes, so nothing here may say it does. */
  canProtect: boolean;
  /** The code went away without the user switching it off (`useShelfCode`). */
  lost: boolean;
  onChange: (enabled: BoolFlag) => void;
}

/** On the edit screen: the access-code switch, with the code while it is on. */
export function PublicShareAccessCode({
  accessCode,
  expired,
  canProtect,
  lost,
  disabled,
  onChange,
}: PublicShareAccessCodeProps) {
  const [confirmingOff, setConfirmingOff] = useState(false);
  if (!canProtect) return null;

  const isOn = accessCode !== undefined;
  const handleToggle = () => {
    // Only switching off opens the link to everyone, so only that asks first.
    setConfirmingOff(isOn);
    if (!isOn) onChange(BoolFlag.TRUE);
  };

  return (
    <div className="moo-public-share__group">
      <button
        type="button"
        role="switch"
        aria-checked={isOn}
        onClick={handleToggle}
        disabled={disabled}
        className="moo-switch moo-public-share__switch"
      >
        <span
          className={
            isOn
              ? "moo-switch__track moo-switch__track--on"
              : "moo-switch__track"
          }
        >
          <span
            className={
              isOn
                ? "moo-switch__knob moo-switch__knob--on"
                : "moo-switch__knob"
            }
          />
        </span>
        需要密碼才能看
      </button>
      {lost && !disabled && (
        <div role="alert">
          <PublicShareWarning>
            <p>
              這份書單現在沒有密碼，拿到連結的人不用密碼就看得到。要加密碼，請再打開一次。
            </p>
          </PublicShareWarning>
        </div>
      )}
      <CodeState
        accessCode={accessCode}
        expired={expired}
        disabled={disabled}
      />
      {isOn && confirmingOff && !disabled && (
        <PublicShareConfirm
          message="確定關掉密碼？之後拿到連結的人不用密碼就看得到這份書單。以後再打開，會是一組新的密碼。"
          confirmLabel="確定關掉"
          onConfirm={() => {
            setConfirmingOff(false);
            onChange(BoolFlag.FALSE);
          }}
          onCancel={() => setConfirmingOff(false)}
        />
      )}
    </div>
  );
}
