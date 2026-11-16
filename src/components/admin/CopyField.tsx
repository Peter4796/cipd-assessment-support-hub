"use client";

/**
 * Read-only value with a one-click copy button (P5) — used for payment
 * links the owner pastes into WhatsApp. Clipboard API with a select-text
 * fallback; no external dependencies.
 */

import { useRef, useState } from "react";

export function CopyField({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      inputRef.current?.select();
    }
  }

  return (
    <div className="flex items-center gap-2">
      <input
        ref={inputRef}
        readOnly
        value={value}
        aria-label={label}
        onFocus={(e) => e.currentTarget.select()}
        className="w-full min-w-0 flex-1 rounded-lg border border-mist-300 bg-mist-50 px-2.5 py-1.5 font-mono text-xs text-navy-700"
      />
      <button
        type="button"
        onClick={copy}
        className="flex-none rounded-lg border border-mist-300 px-3 py-1.5 text-xs font-semibold text-navy-700 transition-colors hover:border-gold-400 hover:text-gold-700"
      >
        {copied ? "Copied" : "Copy"}
      </button>
    </div>
  );
}
