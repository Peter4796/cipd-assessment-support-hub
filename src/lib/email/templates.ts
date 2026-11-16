/**
 * Internal notification templates.
 *
 * These are operational emails to the business owner, not marketing emails:
 * scannable, table-based, lightly branded (navy/gold). ALL user-controlled
 * values pass through esc() — the only place HTML is assembled from input.
 *
 * The module is structured so future notification kinds (visitor
 * acknowledgement, quote sent, status update) are additional exported
 * builders using the same shell.
 */

import type { Lead, Subscriber } from "@/lib/leads/types";
import { ATTACHMENT_CATEGORIES, SUPPORT_TYPES } from "@/lib/leads/types";
import { classificationLabel } from "@/lib/leads/scoring";
import { getUnit } from "@/content/units";
import { humanFileSize } from "@/lib/leads/uploads";
import { absoluteUrl, mediatedFileUrl } from "@/lib/urls";

// ─── Escaping ───
export function esc(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// ─── Shared shell ───
const NAVY = "#0c1626";
const GOLD = "#c39a3a";
const GREY = "#5b6b82";

function shell(title: string, badge: string, body: string): string {
  return `<!doctype html><html><body style="margin:0;padding:24px;background:#f4f6f8;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:${NAVY};">
  <div style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:12px;overflow:hidden;border:1px solid #e2e8f0;">
    <div style="background:${NAVY};padding:16px 24px;">
      <span style="color:${GOLD};font-weight:700;font-size:14px;letter-spacing:.08em;">CIPD GUIDANCE</span>
      <span style="color:#94a3b8;font-size:12px;float:right;">${esc(badge)}</span>
    </div>
    <div style="padding:24px;">
      <h1 style="margin:0 0 16px;font-size:18px;">${esc(title)}</h1>
      ${body}
    </div>
  </div>
</body></html>`;
}

function section(heading: string, rows: [string, string | undefined][]): string {
  const items = rows
    .filter(([, v]) => v !== undefined && v !== "")
    .map(
      ([k, v]) =>
        `<tr><td style="padding:4px 12px 4px 0;color:${GREY};font-size:13px;white-space:nowrap;vertical-align:top;">${esc(k)}</td><td style="padding:4px 0;font-size:13px;font-weight:600;">${esc(v)}</td></tr>`
    )
    .join("");
  if (!items) return "";
  return `<p style="margin:18px 0 6px;font-size:11px;font-weight:700;letter-spacing:.1em;color:${GOLD};">${esc(heading)}</p><table style="border-collapse:collapse;">${items}</table>`;
}

// ─── Lead notification ───
function fmtDueDate(iso: string | undefined): string | undefined {
  if (!iso) return undefined;
  const d = new Date(`${iso}T00:00:00`);
  if (Number.isNaN(d.getTime())) return undefined;
  return `Due ${d.toLocaleDateString("en-GB", { day: "numeric", month: "long" })}`;
}

// Format: "[PRIORITY] CIPD Level 7 Resubmission — 7CO03 — Due 16 July"
export function leadNotificationSubject(lead: Lead): string {
  const isResub = lead.submissionType === "resubmission" || lead.supportType === "resubmission";
  const what = isResub ? "Resubmission" : SUPPORT_TYPES[lead.supportType];
  const parts = [
    `CIPD Level ${lead.level} ${what}`,
    lead.unitCode,
    fmtDueDate(lead.deadline),
  ].filter(Boolean);
  return `[${classificationLabel(lead.classification)}] ${parts.join(" — ")}`;
}

export function leadNotificationHtml(lead: Lead): string {
  const cls = classificationLabel(lead.classification);
  const waDigits = lead.whatsapp?.replace(/\D/g, "");

  const header = `
    <div style="background:${lead.classification === "PRIORITY" ? "#fef3c7" : "#f1f5f9"};border-radius:8px;padding:12px 16px;margin-bottom:8px;">
      <span style="font-size:15px;font-weight:800;">${esc(cls)} LEAD</span>
      <span style="float:right;font-size:15px;font-weight:800;">Score: ${lead.score}</span>
    </div>`;

  const contact = section("CONTACT", [
    ["Name", lead.name],
    ["Email", lead.email],
    ["WhatsApp", lead.whatsapp],
    ["Country", lead.country],
  ]);

  const unit = lead.unitCode ? getUnit(lead.unitCode.toLowerCase()) : undefined;
  const isResub = lead.submissionType === "resubmission" || lead.supportType === "resubmission";

  const assessment = section("ASSESSMENT", [
    ["CIPD Level", `Level ${lead.level}`],
    ["Unit", lead.unitCode ? `${lead.unitCode}${unit ? ` — ${unit.title}` : ""}` : undefined],
    ["Support Type", SUPPORT_TYPES[lead.supportType]],
    ["Submission", lead.submissionType ? (lead.submissionType === "resubmission" ? "RESUBMISSION" : "First submission") : undefined],
    ["Referred Criteria", lead.referredCriteria],
    ["Word Count", lead.wordCount ? lead.wordCount.toLocaleString() : undefined],
    ["Deadline", lead.deadline ? `${lead.deadline}${fmtDueDate(lead.deadline) ? ` (${fmtDueDate(lead.deadline)})` : ""}` : undefined],
    ["Provider", lead.provider],
  ]);

  // ── Documents (P1) — secure capability links, internal email only ──
  const files = lead.attachments ?? [];
  const hasBrief = files.some((f) => f.category === "ASSESSMENT_BRIEF");
  const hasFeedback = files.some((f) => f.category === "TUTOR_FEEDBACK");
  // Plain, current-tab anchors by design: no target attribute, no scripting.
  // Label format: "Download Assessment brief — file.pdf" so the action is
  // explicit even in webmail clients that restyle links.
  const fileRows = files
    .map(
      (f) =>
        `<tr><td style="padding:5px 0;font-size:13px;"><a href="${esc(mediatedFileUrl(f.pathname))}" style="color:#227069;font-weight:600;">Download ${esc(ATTACHMENT_CATEGORIES[f.category])} — ${esc(f.originalFileName)}</a> <span style="color:${GREY};">(${esc(humanFileSize(f.sizeBytes))})</span></td></tr>`
    )
    .join("");
  const warnings: string[] = [];
  if (!hasBrief) warnings.push("Assessment brief not uploaded — request it before quoting.");
  if (isResub && !hasFeedback) warnings.push("Resubmission without tutor feedback — request the assessor comments.");
  const documents =
    `<p style="margin:18px 0 6px;font-size:11px;font-weight:700;letter-spacing:.1em;color:${GOLD};">DOCUMENTS (${files.length})</p>` +
    (fileRows ? `<table style="border-collapse:collapse;">${fileRows}</table>` : `<p style="margin:4px 0 0;font-size:13px;color:${GREY};">No documents uploaded.</p>`) +
    warnings
      .map(
        (w) =>
          `<p style="margin:8px 0 0;padding:8px 12px;background:#fef2f2;border-radius:8px;font-size:12px;font-weight:600;color:#b91c1c;">⚠ ${esc(w)}</p>`
      )
      .join("");

  const message = lead.message
    ? `<p style="margin:18px 0 6px;font-size:11px;font-weight:700;letter-spacing:.1em;color:${GOLD};">CLIENT MESSAGE</p>
       <div style="background:#f8fafc;border-radius:8px;padding:12px;font-size:13px;white-space:pre-wrap;">${esc(lead.message)}</div>`
    : "";

  const mins = lead.funnel?.durationSeconds !== undefined
    ? `${Math.floor(lead.funnel.durationSeconds / 60)}m ${lead.funnel.durationSeconds % 60}s`
    : undefined;
  const acquisition = section("ACQUISITION", [
    ["Source Page", lead.acquisition.sourcePage],
    ["Landing Page", lead.acquisition.landingPage ?? "(not captured)"],
    ["Source Page Type", lead.acquisition.sourcePageType],
    ["Entry CTA", lead.funnel?.entryCta],
    ["Form Completion", mins],
    ["Referrer", lead.acquisition.referrer],
    ["UTM Source", lead.acquisition.utmSource],
    ["UTM Medium", lead.acquisition.utmMedium],
    ["UTM Campaign", lead.acquisition.utmCampaign],
  ]);

  const action = waDigits
    ? `<a href="https://wa.me/${esc(waDigits)}" style="display:inline-block;background:#25D366;color:#ffffff;text-decoration:none;font-weight:700;font-size:13px;padding:10px 18px;border-radius:999px;">Reply on WhatsApp</a>`
    : `<a href="mailto:${esc(lead.email)}" style="display:inline-block;background:${NAVY};color:#ffffff;text-decoration:none;font-weight:700;font-size:13px;padding:10px 18px;border-radius:999px;">Reply by email</a>`;

  const body = `${header}${contact}${assessment}${documents}${message}${acquisition}
    <p style="margin:18px 0 6px;font-size:11px;font-weight:700;letter-spacing:.1em;color:${GOLD};">NEXT ACTION</p>
    <p style="margin:6px 0 0;">${action}</p>
    <p style="margin:14px 0 0;font-size:13px;"><a href="${esc(absoluteUrl(`/admin/leads/${lead.id}`))}" style="color:#227069;font-weight:600;">Open lead ${esc(lead.id)} in the dashboard</a></p>
    <p style="margin:16px 0 0;font-size:11px;color:${GREY};">Reference ${esc(lead.id)} · received ${esc(lead.createdAt)}</p>`;

  return shell("New CIPD Guidance lead", lead.id, body);
}

// ─── Subscriber notification (low-priority, operational) ───
export function subscriberNotificationSubject(sub: Subscriber): string {
  return `[Subscriber] ${sub.resource} download — ${sub.email}`;
}

export function subscriberNotificationHtml(sub: Subscriber): string {
  const body =
    section("SUBSCRIBER", [
      ["Email", sub.email],
      ["Name", sub.name],
      ["CIPD Level", sub.level ? `Level ${sub.level}` : undefined],
      ["Country", sub.country],
      ["Resource", sub.resource],
    ]) +
    section("ACQUISITION", [
      ["Source Page", sub.acquisition.sourcePage],
      ["UTM Source", sub.acquisition.utmSource],
      ["UTM Campaign", sub.acquisition.utmCampaign],
    ]) +
    `<p style="margin:16px 0 0;font-size:11px;color:${GREY};">Nurture-stage contact — no action required. Received ${esc(sub.createdAt)}</p>`;
  return shell("New resource subscriber", "nurture", body);
}

// ─── Escalation alerts (Escalation P1) ───

export type EscalationView = {
  id: string;
  level: string;
  unitCode?: string | null;
  supportType: string;
  submissionType?: string | null;
  classification: string;
  deadline?: string | null;
  bandLabel?: string; // e.g. "Due today" — omitted when no meaningful band
  createdAt: Date;
  /** Accurate state description, e.g. "NEW" or "REVIEWING, no contact recorded". */
  stateLabel: string;
  ageLabel: string; // e.g. "34 min"
};

export function escalationSubject(kind: "escalation_1" | "escalation_2", v: EscalationView): string {
  const n = kind === "escalation_2" ? "2" : "1";
  const parts = [v.id, `untouched ${v.ageLabel}`];
  if (v.bandLabel) parts.push(v.bandLabel.toLowerCase());
  return `ESCALATION ${n}: ${parts.join(" — ")}`;
}

export function escalationHtml(kind: "escalation_1" | "escalation_2", v: EscalationView): string {
  const n = kind === "escalation_2" ? "2" : "1";
  const unit = v.unitCode ? getUnit(v.unitCode.toLowerCase()) : undefined;
  const rows = section("Lead", [
    ["Reference", v.id],
    ["Classification", classificationLabel(v.classification as never) || v.classification],
    ["Level", `Level ${v.level}`],
    ["Unit", v.unitCode ? `${v.unitCode}${unit ? ` — ${unit.title}` : ""}` : undefined],
    ["Support", SUPPORT_TYPES[v.supportType as keyof typeof SUPPORT_TYPES] ?? v.supportType],
    ["Submission", v.submissionType === "resubmission" ? "Resubmission" : v.submissionType ? "First submission" : undefined],
    ["Deadline", v.deadline ? `${v.deadline}${v.bandLabel ? ` (${v.bandLabel})` : ""}` : undefined],
    ["Current state", v.stateLabel],
    ["Received", `${v.createdAt.toISOString().slice(0, 16).replace("T", " ")} UTC (${v.ageLabel} ago)`],
  ]);
  const cta = `<p style="margin:20px 0 4px;"><a href="${esc(absoluteUrl(`/admin/leads/${v.id}`))}" style="display:inline-block;background:${NAVY};color:${GOLD};padding:10px 18px;border-radius:8px;text-decoration:none;font-weight:700;font-size:13px;">Open ${esc(v.id)} in admin</a></p>`;
  const note = `<p style="margin:14px 0 0;font-size:12px;color:${GREY};">This is automated escalation ${n}: no contact, note or status progression beyond REVIEWING has been recorded for this lead. It stops as soon as the lead is handled.</p>`;
  return shell(`Unhandled ${v.classification === "PRIORITY" ? "priority" : "high-intent"} lead`, `ESCALATION ${n}`, rows + cta + note);
}

// ─── Daily operational digest (Escalation P1) ───

export type DigestItemView = {
  id: string;
  level: string;
  status: string;
  classification: string;
  bandLabel?: string;
  ageLabel: string;
};

export type DigestView = {
  dateLabel: string; // owner-local date
  untouched: DigestItemView[];
  deadlines: DigestItemView[];
  staleQuotes: DigestItemView[];
  staleProgress: DigestItemView[];
};

export function digestSubject(v: DigestView): string {
  const n = v.untouched.length + v.deadlines.length + v.staleQuotes.length + v.staleProgress.length;
  return `Leads needing action (${n}) — ${v.dateLabel}`;
}

function digestList(heading: string, items: DigestItemView[]): string {
  if (items.length === 0) return "";
  const lis = items
    .map(
      (i) =>
        `<li style="margin:6px 0;font-size:13px;"><a href="${esc(absoluteUrl(`/admin/leads/${i.id}`))}" style="color:${NAVY};font-weight:700;">${esc(i.id)}</a> · L${esc(i.level)} · ${esc(i.status)}${i.bandLabel ? ` · <strong>${esc(i.bandLabel)}</strong>` : ""} · ${esc(i.ageLabel)}</li>`
    )
    .join("");
  return `<p style="margin:18px 0 6px;font-size:11px;font-weight:700;letter-spacing:.1em;color:${GOLD};">${esc(heading)}</p><ul style="margin:0;padding-left:18px;">${lis}</ul>`;
}

export function digestHtml(v: DigestView): string {
  const body =
    digestList("UNTOUCHED", v.untouched) +
    digestList("DEADLINES ≤72H / OVERDUE", v.deadlines) +
    digestList("QUOTES AWAITING FOLLOW-UP", v.staleQuotes) +
    digestList("STALE REVIEWING / CONTACTED", v.staleProgress) +
    `<p style="margin:16px 0 0;font-size:12px;color:${GREY};">Sent only on days with actionable leads. Ages are time since the lead arrived.</p>`;
  return shell(`Operational digest — ${v.dateLabel}`, "DAILY DIGEST", body);
}

// ─── Client acknowledgement (Escalation P1; owner-approved wording) ───

export function acknowledgementSubject(reference: string): string {
  return `We received your CIPD Guidance enquiry — ${reference}`;
}

export function acknowledgementHtml(firstName: string, reference: string): string {
  const body = `
    <p style="margin:0 0 14px;font-size:14px;">Hi ${esc(firstName)},</p>
    <p style="margin:0 0 14px;font-size:14px;">Thanks for sending your CIPD assessment enquiry. We&#39;ve received your details and will review them shortly.</p>
    <p style="margin:0 0 14px;font-size:14px;">Your enquiry reference is <strong>${esc(reference)}</strong>.</p>
    <p style="margin:0 0 14px;font-size:14px;">If there is anything important you forgot to include, you can reply to this email.</p>
    <p style="margin:0;font-size:14px;">CIPD Guidance</p>`;
  return shell("Enquiry received", "CONFIRMATION", body);
}

// ─── Payments (Paystack P5) ───
// Client-facing: no scores, no internal ids beyond the PR reference, no
// pressure language. Amounts arrive pre-formatted (formatMinor) — templates
// never do currency arithmetic.

export type PaymentRequestView = {
  firstName: string;
  requestId: string;
  description: string;
  amount: string; // e.g. "KES 8,500"
  kind: string; // "full" | "deposit"
  payUrl: string;
  expiresOn: string; // human date
};

export function paymentRequestSubject(v: PaymentRequestView): string {
  return `Your CIPD Guidance payment link, ${v.requestId}`;
}

export function paymentRequestHtml(v: PaymentRequestView): string {
  const depositNote =
    v.kind === "deposit"
      ? `<p style="margin:0 0 14px;font-size:14px;">This is a deposit payment. The balance will be requested separately as agreed.</p>`
      : "";
  const body = `
    <p style="margin:0 0 14px;font-size:14px;">Hi ${esc(v.firstName)},</p>
    <p style="margin:0 0 14px;font-size:14px;">As agreed, here is your secure payment link for the following support:</p>
    ${section("Payment details", [
      ["Service", v.description],
      ["Amount", v.amount],
      ["Reference", v.requestId],
    ])}
    ${depositNote}
    <p style="margin:18px 0;"><a href="${esc(v.payUrl)}" style="background:${NAVY};color:#ffffff;text-decoration:none;padding:12px 22px;border-radius:999px;font-size:14px;font-weight:600;display:inline-block;">Pay securely</a></p>
    <p style="margin:0 0 14px;font-size:13px;color:${GREY};">Payment is processed by Paystack on a secure checkout page. We never see or store your card or M-Pesa details. This link expires on ${esc(v.expiresOn)}; if it expires, just reply and we will send a fresh one.</p>
    <p style="margin:0 0 14px;font-size:14px;">Questions? Reply to this email or message us on WhatsApp.</p>
    <p style="margin:0;font-size:14px;">CIPD Guidance</p>`;
  return shell("Payment request", "PAYMENT", body);
}

export type PaymentReceiptView = {
  firstName: string;
  requestId: string;
  description: string;
  amount: string;
  paidOn: string;
};

export function paymentReceiptSubject(v: PaymentReceiptView): string {
  return `Payment received, thank you — ${v.requestId}`;
}

export function paymentReceiptHtml(v: PaymentReceiptView): string {
  const body = `
    <p style="margin:0 0 14px;font-size:14px;">Hi ${esc(v.firstName)},</p>
    <p style="margin:0 0 14px;font-size:14px;">We have received your payment. Thank you.</p>
    ${section("Payment confirmed", [
      ["Service", v.description],
      ["Amount", v.amount],
      ["Reference", v.requestId],
      ["Date", v.paidOn],
    ])}
    <p style="margin:18px 0 14px;font-size:14px;">We will follow up on the next steps for your support shortly. Keep this email as your record of payment.</p>
    <p style="margin:0;font-size:14px;">CIPD Guidance</p>`;
  return shell("Payment confirmed", "RECEIPT", body);
}

export type PaymentAdminAlertView = {
  requestId: string;
  leadId: string;
  amount: string;
  live: boolean;
  channel: string | null;
  description: string;
};

export function paymentAdminAlertSubject(v: PaymentAdminAlertView): string {
  return `${v.live ? "" : "[TEST] "}Payment verified — ${v.amount} — ${v.requestId}`;
}

export function paymentAdminAlertHtml(v: PaymentAdminAlertView): string {
  const body = `
    <p style="margin:0 0 14px;font-size:14px;">A payment was verified via Paystack.</p>
    ${section("Verified payment", [
      ["Amount", v.amount],
      ["Mode", v.live ? "LIVE" : "TEST (not revenue)"],
      ["Channel", v.channel ?? "unknown"],
      ["Request", v.requestId],
      ["Lead", v.leadId],
      ["Service", v.description],
    ])}
    <p style="margin:18px 0 0;font-size:14px;"><a href="${esc(absoluteUrl(`/admin/leads/${v.leadId}`))}" style="color:${GOLD};font-weight:600;">Open lead ${esc(v.leadId)} in the dashboard</a></p>`;
  return shell("Payment verified", v.live ? "PAYMENT" : "TEST PAYMENT", body);
}
