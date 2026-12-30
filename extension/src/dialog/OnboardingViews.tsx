import React, { useState } from "react";
import { SyncCodeTextFrame } from "../secureFrame/frames";

const ERROR_MESSAGE_ID = "onboarding-error-view-message";

// --- WelcomeView ---

export interface WelcomeViewProps {
  onStart: () => void;
  hasUsedBefore?: boolean;
}

/** What the user agrees to before anything is read; each line is a fact that must stay true. */
const CONSENT_FACTS = [
  "會讀取你讀墨帳號的 Email、顯示名稱和書櫃裡的書單。你的 Email 會先在瀏覽器中轉換為識別碼，再進行傳送。",
  "你的顯示名稱和書單會存到伺服器，還沒開放的書也包含在內。家人看得到你的顯示名稱和你開放的書。",
  "讀取書單的時機：第一次設定時、你按同步時，以及打開個人書櫃時（預設每天最多自動一次，可以在設定裡改或關掉）。",
  "這是第三方工具，不是讀墨官方提供的。",
];

export function WelcomeView({ onStart, hasUsedBefore }: WelcomeViewProps) {
  // Not stored: coming back to this screen asks again.
  const [agreed, setAgreed] = useState(false);
  return (
    <div className="moo-onboarding-view">
      <h2 className="moo-onboarding-view__heading">歡迎使用家庭書櫃</h2>
      <p className="moo-onboarding-view__body">
        {hasUsedBefore
          ? "偵測到你曾使用過家庭書櫃，請重新設定以繼續。"
          : "一鍵開始，自動同步你的讀墨帳號與書單。"}
      </p>
      <ul className="moo-onboarding-view__facts">
        {CONSENT_FACTS.map((fact) => (
          <li key={fact}>{fact}</li>
        ))}
      </ul>
      <label className="moo-onboarding-view__consent">
        <input
          type="checkbox"
          checked={agreed}
          onChange={(e) => setAgreed(e.target.checked)}
        />
        我同意讀取以上資料，並讓家庭成員看到我開放的書
      </label>
      <button
        onClick={onStart}
        disabled={!agreed}
        className="moo-button moo-button--block moo-button--lg moo-onboarding-view__primary moo-onboarding-view__primary--welcome"
      >
        {hasUsedBefore ? "繼續使用" : "開始使用"}
      </button>
    </div>
  );
}

// --- CreatedView ---

export interface CreatedViewProps {
  generatedSyncCode: string;
  copied: boolean;
  onCopy: () => void;
  onContinue: () => void;
}

export function CreatedView({
  generatedSyncCode,
  copied,
  onCopy,
  onContinue,
}: CreatedViewProps) {
  const copyClass = copied
    ? "moo-button moo-button--outline moo-onboarding-view__copy moo-onboarding-view__copy--copied"
    : "moo-button moo-button--outline moo-onboarding-view__copy";
  return (
    <div className="moo-onboarding-view">
      <h2 className="moo-onboarding-view__heading">家庭書櫃已建立</h2>
      <p className="moo-onboarding-view__body moo-onboarding-view__body--gap16">
        將以下同步碼分享給家人，他們可以用此代碼加入你的家庭書櫃。
      </p>
      <div className="moo-onboarding-view__code-box">
        <SyncCodeTextFrame
          syncCode={generatedSyncCode}
          textClassName="moo-onboarding-view__code-text"
        />
      </div>
      <button onClick={onCopy} className={copyClass}>
        {copied ? "已複製" : "複製同步碼"}
      </button>
      <button
        onClick={onContinue}
        className="moo-button moo-button--block moo-onboarding-view__primary"
      >
        繼續
      </button>
    </div>
  );
}

// --- ErrorView ---

export interface ErrorAction {
  label: string;
  variant?: "primary" | "secondary";
  onClick: () => void;
}

export interface ErrorViewProps {
  errorMessage: string;
  actions: ErrorAction[];
}

export function ErrorView({ errorMessage, actions }: ErrorViewProps) {
  return (
    <div className="moo-onboarding-view">
      <h2 className="moo-onboarding-view__heading moo-onboarding-view__heading--error">
        發生錯誤
      </h2>
      <p id={ERROR_MESSAGE_ID} className="moo-onboarding-view__body">
        {errorMessage}
      </p>
      <div role="group" aria-describedby={ERROR_MESSAGE_ID}>
        {actions.map((action) => {
          const isSecondary = action.variant === "secondary";
          const className = isSecondary
            ? "moo-button moo-button--outline moo-button--block moo-onboarding-view__secondary"
            : "moo-button moo-button--block moo-onboarding-view__primary moo-onboarding-view__primary--gap8";
          return (
            <button
              key={action.label}
              onClick={action.onClick}
              className={className}
            >
              {action.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

// IdleView (stateful through useSyncCodeHostVerdict) lives in its own module; this re-export
// is permanent — Onboarding.tsx and OnboardingViews.test.tsx import it from here.
export { IdleView } from "./IdleView";
export type { IdleViewProps } from "./IdleView";
