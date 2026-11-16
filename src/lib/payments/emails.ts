/**
 * Payment emails (P5) — composition + dispatch for the three payment
 * messages, reusing the Resend transport and, for the post-verification
 * pair, the notifications ledger so Paystack webhook replays and the racing
 * customer return page can never double-send.
 *
 *  - payment REQUEST email: owner-triggered from admin, no ledger (an
 *    explicit resend is a legitimate owner action); the admin action records
 *    a lead note as the audit trail.
 *  - payment RECEIPT + ADMIN ALERT: sent only after server-side
 *    verification marks the request paid, each claimed through the ledger.
 *
 * Content rules: client emails carry the service description, amount and PR
 * reference only — never scores, quotes vs. recommendations, lead internals
 * or assessment content.
 */

import { getRequestWithLeadById, type RequestWithLead } from "@/lib/db/payments";
import { claimNotification, completeNotification } from "@/lib/db/notifications";
import { notifyRecipient, sendEmail, type SendResult } from "@/lib/email/resend";
import {
  paymentAdminAlertHtml,
  paymentAdminAlertSubject,
  paymentReceiptHtml,
  paymentReceiptSubject,
  paymentRequestHtml,
  paymentRequestSubject,
} from "@/lib/email/templates";
import { formatMinor } from "@/lib/payments/types";
import { absoluteUrl } from "@/lib/urls";

function firstNameOf(fullName: string): string {
  return fullName.trim().split(/\s+/)[0] || "there";
}

function humanDate(d: Date): string {
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
}

export function paymentLinkUrl(token: string): string {
  return absoluteUrl(`/pay/${token}`);
}

/** Owner-triggered: email the secure payment link to the client. */
export async function sendPaymentRequestEmail(requestId: string): Promise<SendResult> {
  const found = await getRequestWithLeadById(requestId);
  if (!found) return { ok: false, error: "send_failed" };
  const { request, lead } = found;
  if (request.status !== "pending") return { ok: false, error: "send_failed" };

  const view = {
    firstName: firstNameOf(lead.name),
    requestId: request.id,
    description: request.description,
    amount: formatMinor(request.amountMinor, request.currency),
    kind: request.kind,
    payUrl: paymentLinkUrl(request.token),
    expiresOn: humanDate(request.expiresAt),
  };
  return sendEmail({
    to: lead.email,
    subject: paymentRequestSubject(view),
    html: paymentRequestHtml(view),
    replyTo: notifyRecipient(),
  });
}

async function sendLedgered(
  dedupeKey: string,
  kind: "payment_receipt" | "payment_admin",
  leadId: string,
  compose: () => { to: string | undefined; subject: string; html: string; replyTo?: string }
): Promise<void> {
  const claim = await claimNotification({ dedupeKey, leadId, kind, channel: "email" });
  if (!claim) return; // already sent / in flight / capped
  const msg = compose();
  const result: SendResult = msg.to
    ? await sendEmail({ to: msg.to, subject: msg.subject, html: msg.html, replyTo: msg.replyTo })
    : { ok: false, error: "unconfigured" };
  await completeNotification(claim, result);
}

/**
 * Post-verification confirmations: client receipt + owner alert. Safe to
 * call from every delivery of every success event — the ledger dedupes.
 * Only a PAID request sends anything (a mismatch never confirms).
 */
export async function sendPaymentConfirmations(
  requestId: string,
  charge: { live: boolean; channel: string | null },
  preloaded?: RequestWithLead
): Promise<void> {
  const found = preloaded ?? (await getRequestWithLeadById(requestId));
  if (!found || found.request.status !== "paid") return;
  const { request, lead } = found;
  const amount = formatMinor(request.amountMinor, request.currency);
  const paidOn = humanDate(request.paidAt ?? new Date());

  await sendLedgered(`${request.id}:payment_receipt`, "payment_receipt", lead.id, () => ({
    to: lead.email,
    subject: paymentReceiptSubject({
      firstName: firstNameOf(lead.name),
      requestId: request.id,
      description: request.description,
      amount,
      paidOn,
    }),
    html: paymentReceiptHtml({
      firstName: firstNameOf(lead.name),
      requestId: request.id,
      description: request.description,
      amount,
      paidOn,
    }),
    replyTo: notifyRecipient(),
  }));

  await sendLedgered(`${request.id}:payment_admin`, "payment_admin", lead.id, () => ({
    to: notifyRecipient(),
    subject: paymentAdminAlertSubject({
      requestId: request.id,
      leadId: lead.id,
      amount,
      live: charge.live,
      channel: charge.channel,
      description: request.description,
    }),
    html: paymentAdminAlertHtml({
      requestId: request.id,
      leadId: lead.id,
      amount,
      live: charge.live,
      channel: charge.channel,
      description: request.description,
    }),
  }));
}
