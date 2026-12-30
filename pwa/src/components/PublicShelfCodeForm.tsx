import React, { useState } from "react";
import { normalizeAccessCode } from "moo-family-bookshelf-shared/publicShelf/accessCode";

const FORMAT_ERROR = "密碼是 8 個英文字母或數字，請再確認一次。";

export interface PublicShelfCodeFormProps {
  /** Why the last sent code was refused, or `""`. */
  error: string;
  submitting: boolean;
  /** Receives the tidied 8-character code, never the raw input. */
  onSubmit: (code: string) => void;
}

/** Asks a reader of a protected public shelf for its access code. */
export function PublicShelfCodeForm({
  error,
  submitting,
  onSubmit,
}: PublicShelfCodeFormProps) {
  const [input, setInput] = useState("");
  const [formatError, setFormatError] = useState("");
  const message = formatError || error;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    const code = normalizeAccessCode(input);
    setFormatError(code === null ? FORMAT_ERROR : "");
    if (code !== null) onSubmit(code);
  };

  return (
    <form
      onSubmit={handleSubmit}
      className="max-w-sm mx-auto min-h-screen flex flex-col justify-center gap-4 px-4"
    >
      <h1 className="text-xl font-bold text-gray-800">這份書單需要密碼</h1>
      <label className="flex flex-col gap-1 text-sm text-gray-600">
        密碼
        {/* Stays enabled while submitting, so the reader keeps focus to correct a wrong code. */}
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          className="w-full px-3 py-2.5 border border-gray-200 rounded-lg text-base text-gray-800 focus:outline-none focus:ring-2 focus:ring-blue-500"
        />
      </label>
      {message && (
        <p role="alert" className="text-sm text-red-600">
          {message}
        </p>
      )}
      <button
        type="submit"
        disabled={submitting}
        aria-busy={submitting || undefined}
        className="w-full bg-blue-600 text-white rounded-lg py-3 font-medium hover:bg-blue-700 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
      >
        看書單
      </button>
    </form>
  );
}
