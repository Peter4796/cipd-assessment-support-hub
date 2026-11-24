/**
 * Telegram owner-notification transport (Phase 6) — a PRIVATE outbound
 * push channel to the owner's phone via the official Bot API, in the style
 * of src/lib/email/resend.ts: fetch-based, no SDK, typed result, machine
 * error codes only.
 *
 * SECURITY CONTRACT:
 *  - TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID are server-only; the token is
 *    part of the request URL, so that URL is NEVER logged, thrown, echoed
 *    or included in any error. Errors carry status codes only.
 *  - Messages carry operational metadata ONLY: reference, level, unit,
 *    support type, timing, status, and an admin link that still requires
 *    Basic Auth. Never names, emails, phone numbers, message contents or
 *    attachment URLs — composition lives here so the rule is enforceable
 *    in one place (tested).
 *  - The bot never responds to inbound messages; nothing here reads
 *    updates. It is send-only to the one configured chat.
 *
 * RELIABILITY: bounded timeout (6s) so a Telegram outage can never hold a
 * lead submission hostage; failures return { ok:false } for the caller's
 * ledger bookkeeping and are retried by the daily cron via ledger takeover.
 */

import type { SendResult } from "@/lib/email/resend";

const TIMEOUT_MS = 6000;

export function telegramConfigured(): boolean {
  return Boolean(process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID);
}

/** Escape for Telegram HTML parse mode (only these three are special). */
export function escTg(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export async function sendTelegram(params: {
  text: string;
  /** Optional single inline button (e.g. "Open in admin"). */
  button?: { label: string; url: string };
}): Promise<SendResult> {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chatId) return { ok: false, error: "unconfigured" };

  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      body: JSON.stringify({
        chat_id: chatId,
        text: params.text,
        parse_mode: "HTML",
        disable_web_page_preview: true,
        ...(params.button
          ? {
              reply_markup: {
                inline_keyboard: [[{ text: params.button.label, url: params.button.url }]],
              },
            }
          : {}),
      }),
    });
    if (!res.ok) {
      // Status only — the URL contains the token and must never be logged.
      console.error(`[telegram] send failed status=${res.status}`);
      return { ok: false, error: "send_failed" };
    }
    const json = (await res.json()) as { ok?: boolean; result?: { message_id?: number } };
    if (!json.ok) {
      console.error("[telegram] send rejected by API");
      return { ok: false, error: "send_failed" };
    }
    const id = json.result?.message_id;
    return { ok: true, id: id != null ? String(id) : undefined };
  } catch {
    // Timeout or network failure; same rule: no URLs in logs.
    console.error("[telegram] send error (timeout or network)");
    return { ok: false, error: "send_failed" };
  }
}

// ─── Message composition (owner-facing, metadata only) ───

export type LeadAlertView = {
  id: string;
  level: string;
  unitCode: string | null;
  supportType: string; // already humanized label
  submissionType: string | null; // "first" | "resubmission" | null
  classification: string;
  deadline: string | null; // YYYY-MM-DD
  wordCount: number | null;
  createdAt: Date;
};

/** Owner-local timestamp, e.g. "19 November, 23:08 EAT". */
export function ownerTimeLabel(d: Date, timeZone: string): string {
  const date = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    day: "numeric",
    month: "long",
  }).format(d);
  const time = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZoneName: "short",
  }).format(d);
  return `${date}, ${time}`;
}

export function leadAlertText(v: LeadAlertView, timeZone: string): string {
  const priority =
    v.classification === "HIGH_INTENT" || v.classification === "PRIORITY"
      ? "NEW HIGH-INTENT CIPD ENQUIRY"
      : "NEW CIPD ENQUIRY";
  const kind = v.submissionType === "resubmission" ? "Resubmission" : "New enquiry";
  const lines = [
    `🔔 <b>${priority}</b>`,
    "",
    `Reference: <b>${escTg(v.id)}</b>`,
    `Type: ${kind}`,
    `Level: Level ${escTg(v.level)}`,
  ];
  if (v.unitCode) lines.push(`Unit: ${escTg(v.unitCode.toUpperCase())}`);
  lines.push(`Support: ${escTg(v.supportType)}`);
  if (v.wordCount != null) lines.push(`Words: ${v.wordCount.toLocaleString("en-US")}`);
  lines.push(`Deadline: ${v.deadline ? escTg(v.deadline) : "Not specified"}`);
  lines.push(`Received: ${escTg(ownerTimeLabel(v.createdAt, timeZone))}`);
  lines.push("Status: New");
  return lines.join("\n");
}

export type DigestLineView = {
  id: string;
  level: string;
  status: string;
  ageLabel: string;
};

/** Morning outstanding-leads summary for the phone; refs + ages only. */
export function digestAlertText(
  dateLabel: string,
  untouched: DigestLineView[],
  other: number
): string {
  const lines = [
    `📋 <b>CIPD Guidance — ${escTg(dateLabel)}</b>`,
    "",
    untouched.length === 0
      ? "No uncontacted enquiries."
      : `<b>${untouched.length} uncontacted enquir${untouched.length === 1 ? "y" : "ies"}:</b>`,
  ];
  for (const l of untouched.slice(0, 10)) {
    lines.push(`• ${escTg(l.id)} — L${escTg(l.level)} — ${escTg(l.status)} — ${escTg(l.ageLabel)}`);
  }
  if (untouched.length > 10) lines.push(`…and ${untouched.length - 10} more`);
  if (other > 0) lines.push("", `${other} other item${other === 1 ? "" : "s"} in the email digest.`);
  return lines.join("\n");
}
