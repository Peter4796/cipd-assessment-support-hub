"use server";

/**
 * Admin lead operations (P2.4) — server actions for the detail page.
 *
 * ACCESS CONTROL: server actions POST to this /admin/leads/[id] route, so
 * the Basic Auth middleware authenticates every invocation before it runs
 * (same gate as the pages). No separate API surface exists.
 *
 * Input handling: values come from the owner's own authenticated forms, but
 * are still validated/capped server-side; malformed input is rejected with
 * a machine code, never persisted.
 */

import { revalidatePath } from "next/cache";
import { isDbConfigured } from "@/lib/db/client";
import { addLeadNote, getLeadDetail, savePayment, saveQuote, updateLeadStatus } from "@/lib/db/leads";
import { recommendQuoteForLead } from "@/lib/admin/quote";
import type { CipdLevel, SupportType } from "@/lib/leads/types";
import {
  cancelPaymentRequest,
  createPaymentRequest,
  getRequestById,
  replacePaymentRequest,
} from "@/lib/db/payments";
import { canCancel, canSupersede } from "@/lib/payments/operations";
import { sendPaymentRequestEmail } from "@/lib/payments/emails";
import { MINOR_PER_MAJOR, PAYMENT_CURRENCIES } from "@/lib/payments/types";
import { paystackConfigured } from "@/lib/payments/paystack";

const LEAD_ID_RE = /^CG-[0-9A-Z]{6}$/;

const QUOTE_CURRENCIES = ["USD", "GBP", "AED"] as const;

function cleanText(raw: FormDataEntryValue | null, max: number): string {
  if (typeof raw !== "string") return "";
  return raw
    .replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, "")
    .trim()
    .slice(0, max);
}

function leadId(formData: FormData): string | null {
  const id = cleanText(formData.get("leadId"), 12);
  return LEAD_ID_RE.test(id) ? id : null;
}

export async function changeLeadStatus(formData: FormData): Promise<void> {
  if (!isDbConfigured()) return;
  const id = leadId(formData);
  if (!id) return;
  const to = cleanText(formData.get("to"), 30);
  const reopen = formData.get("reopen") === "1";
  const lostReason = cleanText(formData.get("lostReason"), 300) || undefined;

  const result = await updateLeadStatus(id, to, { reopen, lostReason });
  if (!result.ok && result.error !== "same_status") {
    console.error(`[admin] status change rejected (${result.error}) ref=${id}`);
  }
  revalidatePath(`/admin/leads/${id}`);
  revalidatePath("/admin");
}

export async function addNote(formData: FormData): Promise<void> {
  if (!isDbConfigured()) return;
  const id = leadId(formData);
  if (!id) return;
  const body = cleanText(formData.get("body"), 5000);
  if (!body) return;
  await addLeadNote(id, body);
  revalidatePath(`/admin/leads/${id}`);
}

export async function recordQuote(formData: FormData): Promise<void> {
  if (!isDbConfigured()) return;
  const id = leadId(formData);
  if (!id) return;

  // Tolerate thousands separators/spaces, but REJECT anything else — a
  // minus sign must never sanitise into a valid amount.
  const amountRaw = cleanText(formData.get("amount"), 12).replace(/[,\s]/g, "");
  if (!/^\d+$/.test(amountRaw)) return;
  const amount = parseInt(amountRaw, 10);
  if (amount < 1 || amount > 100000) return;

  const currencyRaw = cleanText(formData.get("currency"), 3);
  const currency = (QUOTE_CURRENCIES as readonly string[]).includes(currencyRaw)
    ? currencyRaw
    : "USD";
  const notes = cleanText(formData.get("notes"), 2000) || undefined;

  // Recommendation snapshot is recomputed server-side from the stored lead —
  // never trusted from the form.
  const detail = await getLeadDetail(id);
  if (!detail) return;
  const recommendation = recommendQuoteForLead({
    level: detail.lead.level as CipdLevel,
    supportType: detail.lead.supportType as SupportType,
    wordCount: detail.lead.wordCount,
    deadline: detail.lead.deadline,
  });

  await saveQuote(id, { amount, currency, notes, recommendedMid: recommendation.mid });
  revalidatePath(`/admin/leads/${id}`);
  revalidatePath("/admin");
}

export async function recordPayment(formData: FormData): Promise<void> {
  if (!isDbConfigured()) return;
  const id = leadId(formData);
  if (!id) return;

  // Same hardening as recordQuote: separators tolerated, anything else
  // rejected; a minus sign must never sanitise into a valid amount.
  const amountRaw = cleanText(formData.get("amount"), 12).replace(/[,\s]/g, "");
  if (!/^\d+$/.test(amountRaw)) return;
  const amount = parseInt(amountRaw, 10);
  if (amount < 1 || amount > 100000) return;

  const currencyRaw = cleanText(formData.get("currency"), 3);
  const currency = (QUOTE_CURRENCIES as readonly string[]).includes(currencyRaw)
    ? currencyRaw
    : "USD";

  await savePayment(id, { amount, currency });
  revalidatePath(`/admin/leads/${id}`);
  revalidatePath("/admin");
}

// ─── Payment requests (Paystack P5) ───
// Same access model as everything above: these actions POST to the Basic
// Auth-protected /admin route, so only the owner can mint, cancel, replace
// or email a payment request. Amounts are entered in MAJOR units (whole
// KES) and stored in minor units; the currency is allowlisted.

const REQUEST_ID_RE = /^PR-[0-9A-Z]{6}$/;
/** Whole major units, 1 .. 2,000,000 (KES). */
const MAX_MAJOR = 2_000_000;

function parseMajorAmount(raw: FormDataEntryValue | null): number | null {
  const cleaned = cleanText(raw, 12).replace(/[,\s]/g, "");
  if (!/^\d+$/.test(cleaned)) return null;
  const major = parseInt(cleaned, 10);
  if (major < 1 || major > MAX_MAJOR) return null;
  return major;
}

export async function createPaymentRequestAction(formData: FormData): Promise<void> {
  if (!isDbConfigured() || !paystackConfigured()) return;
  const id = leadId(formData);
  if (!id) return;

  const major = parseMajorAmount(formData.get("amount"));
  if (major == null) return;
  const currencyRaw = cleanText(formData.get("currency"), 3);
  if (!(PAYMENT_CURRENCIES as readonly string[]).includes(currencyRaw)) return;
  const description = cleanText(formData.get("description"), 300);
  if (description.length < 5) return;
  const kind = cleanText(formData.get("kind"), 10);
  if (kind !== "full" && kind !== "deposit") return;

  const detail = await getLeadDetail(id);
  if (!detail) return;

  const replaces = cleanText(formData.get("replaces"), 12);
  if (replaces && REQUEST_ID_RE.test(replaces)) {
    const old = await getRequestById(replaces);
    if (!old || old.leadId !== id || !canSupersede(old)) return;
    await replacePaymentRequest(replaces, {
      leadId: id,
      amountMinor: major * MINOR_PER_MAJOR,
      currency: currencyRaw,
      description,
      kind,
    });
  } else {
    await createPaymentRequest({
      leadId: id,
      amountMinor: major * MINOR_PER_MAJOR,
      currency: currencyRaw,
      description,
      kind,
    });
  }
  revalidatePath(`/admin/leads/${id}`);
}

export async function cancelPaymentRequestAction(formData: FormData): Promise<void> {
  if (!isDbConfigured()) return;
  const id = leadId(formData);
  const requestId = cleanText(formData.get("requestId"), 12);
  if (!id || !REQUEST_ID_RE.test(requestId)) return;
  // Resolve through the lead so a tampered id can't touch another lead's request.
  const request = await getRequestById(requestId);
  if (!request || request.leadId !== id || !canCancel(request)) return;
  await cancelPaymentRequest(requestId);
  revalidatePath(`/admin/leads/${id}`);
}

export async function emailPaymentRequestAction(formData: FormData): Promise<void> {
  if (!isDbConfigured()) return;
  const id = leadId(formData);
  const requestId = cleanText(formData.get("requestId"), 12);
  if (!id || !REQUEST_ID_RE.test(requestId)) return;
  const request = await getRequestById(requestId);
  if (!request || request.leadId !== id) return;

  const result = await sendPaymentRequestEmail(requestId);
  await addLeadNote(
    id,
    result.ok
      ? `Payment request ${requestId} emailed to the client.`
      : `Payment request ${requestId} email FAILED (${result.error}).`
  );
  revalidatePath(`/admin/leads/${id}`);
}

export async function deleteAttachmentNow(formData: FormData): Promise<void> {
  if (!isDbConfigured()) return;
  const id = leadId(formData);
  if (!id) return;
  const attachmentId = parseInt(cleanText(formData.get("attachmentId"), 12), 10);
  if (!Number.isInteger(attachmentId) || attachmentId < 1) return;

  // Resolve through the lead so a tampered attachmentId can never delete
  // another lead's file.
  const detail = await getLeadDetail(id);
  const attachment = detail?.attachments.find((a) => a.id === attachmentId);
  if (!attachment || attachment.deletedAt) return;

  try {
    const { del } = await import("@vercel/blob");
    await del(attachment.pathname);
    const { markAttachmentDeleted } = await import("@/lib/db/leads");
    await markAttachmentDeleted(attachmentId, "owner_request");
  } catch {
    console.error(`[admin] manual attachment delete failed att=${attachmentId}`);
    const { recordAttachmentDeleteFailure } = await import("@/lib/db/leads");
    await recordAttachmentDeleteFailure(attachmentId, "blob_delete_failed").catch(() => undefined);
  }
  revalidatePath(`/admin/leads/${id}`);
}
