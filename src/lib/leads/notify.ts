/**
 * Notification service — the single place API routes call to deliver
 * operational notifications. Composes templates (src/lib/email/templates.ts)
 * with the transport (src/lib/email/resend.ts).
 *
 * Future notification kinds (visitor acknowledgement, quote sent, status
 * update) are added here as new functions — routes and components never
 * assemble emails themselves.
 */

import type { Lead, Subscriber } from "@/lib/leads/types";
import { emailConfigured, notifyRecipient, sendEmail, type SendResult } from "@/lib/email/resend";
import {
  acknowledgementHtml,
  acknowledgementSubject,
  leadNotificationHtml,
  leadNotificationSubject,
  subscriberNotificationHtml,
  subscriberNotificationSubject,
} from "@/lib/email/templates";
import { channelFor } from "@/lib/notify/channels";
import { leadAlertText, sendTelegram, telegramConfigured } from "@/lib/notify/telegram";
import { getAutomationCutover, getOwnerTimeZone } from "@/lib/leads/operations";
import { claimNotification, completeNotification } from "@/lib/db/notifications";
import { SUPPORT_TYPES } from "@/lib/leads/types";
import { absoluteUrl } from "@/lib/urls";

export { emailConfigured };

/**
 * Deliver the internal lead notification.
 *
 * P2 CONTRACT: the database is the system of record and this email is the
 * operational alert. When the lead row is safely persisted, a failed send is
 * recorded on the row (admin badge + retry) and never fails the request.
 * When persistence itself failed, the email falls back to being the record
 * for that one lead — the subject carries a [NOT PERSISTED] marker so the
 * owner knows no admin row exists — and only if BOTH channels fail does the
 * API report failure so the client can use a direct channel.
 */
export async function notifyLead(
  lead: Lead,
  options?: { persisted?: boolean }
): Promise<SendResult> {
  const to = notifyRecipient();
  if (!to) return { ok: false, error: "unconfigured" };
  const marker = options?.persisted === false ? "[NOT PERSISTED] " : "";
  return sendEmail({
    to,
    subject: `${marker}${leadNotificationSubject(lead)}`,
    html: leadNotificationHtml(lead),
    replyTo: lead.email, // reply lands directly with the client
  });
}

/**
 * Deliver the internal subscriber notification (nurture stage, low priority).
 * Volume is currently low enough that one email per download is acceptable;
 * revisit with a digest or dashboard once volume grows.
 */
export async function notifySubscriber(sub: Subscriber): Promise<SendResult> {
  const to = notifyRecipient();
  if (!to) return { ok: false, error: "unconfigured" };
  return sendEmail({
    to,
    subject: subscriberNotificationSubject(sub),
    html: subscriberNotificationHtml(sub),
    replyTo: sub.email,
  });
}

/**
 * Immediate owner push (Phase 6): Telegram alert for a newly PERSISTED
 * public enquiry. Supplements the email alert — the two channels are
 * attempted independently and either failing never affects the other or
 * the capture response.
 *
 *  - Called only from the public capture route after successful
 *    persistence; the admin's manual WhatsApp entry (C1) never calls it,
 *    so historical/manual records cannot fire misleading "new prospect"
 *    pushes.
 *  - Ledger-deduped per lead ("<id>:telegram_new"): the fingerprint dedup
 *    already collapses accidental duplicate submissions to the original
 *    reference, and the ledger makes the send idempotent under retries. A
 *    genuine resubmission (different fingerprint) is a NEW lead with its
 *    own reference and alert, labelled "Resubmission" in the message.
 *  - Unconfigured Telegram skips silently WITHOUT claiming, so enabling
 *    the feature later never replays old leads.
 *  - Content: operational metadata only (composition in
 *    src/lib/notify/telegram.ts); the admin link stays behind Basic Auth.
 */
export async function sendOwnerTelegramAlert(lead: Lead): Promise<void> {
  if (!telegramConfigured()) return;

  const claim = await claimNotification({
    dedupeKey: `${lead.id}:telegram_new`,
    leadId: lead.id,
    kind: "telegram_new",
    channel: "telegram",
  });
  if (!claim) return; // already pushed (or in flight)

  const text = leadAlertText(
    {
      id: lead.id,
      level: lead.level,
      unitCode: lead.unitCode ?? null,
      supportType: SUPPORT_TYPES[lead.supportType] ?? lead.supportType,
      submissionType: lead.submissionType ?? null,
      classification: lead.classification,
      deadline: lead.deadline ?? null,
      wordCount: lead.wordCount ?? null,
      createdAt: new Date(lead.createdAt),
    },
    getOwnerTimeZone()
  );
  const sent = await sendTelegram({
    text,
    button: { label: `Open ${lead.id} in admin`, url: absoluteUrl(`/admin/leads/${lead.id}`) },
  });
  await completeNotification(claim, sent);
  if (!sent.ok) console.error(`[leads] telegram alert failed (${sent.error}) ref=${lead.id}`);
}

/**
 * Client acknowledgement (Escalation P1, owner-approved wording §7):
 * transactional receipt of the enquiry, sent ONLY after successful
 * persistence, best-effort, ledger-recorded, and gated by the automation
 * cutover (unset cutover or a pre-cutover lead sends nothing — the §13
 * historical-lead protection). Never adds the client to any audience;
 * reply-to is the owner's notify address so replies land operationally.
 * A failure here must never affect the capture response — callers wrap.
 */
export async function sendClientAcknowledgement(lead: Lead): Promise<void> {
  const cutover = getAutomationCutover();
  if (!cutover || new Date(lead.createdAt) < cutover) return;
  const email = channelFor("email");
  if (!email.configured()) return;

  const claim = await claimNotification({
    dedupeKey: `${lead.id}:ack`,
    leadId: lead.id,
    kind: "ack",
    channel: "email",
  });
  if (!claim) return; // already acknowledged (or in flight)

  const firstName = lead.name.trim().split(/\s+/)[0] || "there";
  const sent = await email.send({
    to: lead.email,
    subject: acknowledgementSubject(lead.id),
    html: acknowledgementHtml(firstName, lead.id),
    replyTo: notifyRecipient(),
  });
  await completeNotification(claim, sent);
  if (!sent.ok) console.error(`[leads] acknowledgement failed (${sent.error}) ref=${lead.id}`);
}
