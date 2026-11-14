"use server";

/**
 * Manual lead recording (Phase 4 C1) — brings WhatsApp (and other off-form)
 * conversations into the existing lead pipeline so quotes, payments and
 * insights reflect reality. Deliberately minimal: it creates a normal lead
 * row (channel: "whatsapp") plus a provenance note, then the existing
 * detail-page flows (status, quote, payment) take over.
 *
 * Honesty rules: landing page is recorded only as supplied by the owner
 * (e.g. from the WhatsApp page-context message); utm/referrer are NEVER
 * invented, so the derived acquisition source stays "unknown" unless real
 * evidence exists. No alert email (the owner is the one typing), no client
 * acknowledgement (they are already in conversation), no escalations (the
 * provenance note marks the lead as touched by design).
 */

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { isDbConfigured } from "@/lib/db/client";
import { addLeadNote, insertLead } from "@/lib/db/leads";
import { leadFingerprint } from "@/lib/leads/fingerprint";
import { scoreLead } from "@/lib/leads/scoring";
import { derivePageType } from "@/lib/leads/context";
import { newReference } from "@/lib/leads/reference";
import {
  CIPD_LEVELS,
  SUPPORT_TYPES,
  type CipdLevel,
  type Lead,
  type SupportType,
} from "@/lib/leads/types";

const clean = (v: FormDataEntryValue | null, max: number) =>
  typeof v === "string" ? v.trim().slice(0, max) : "";

export async function createManualLead(formData: FormData): Promise<void> {
  if (!isDbConfigured()) redirect(`/admin/leads/new?error=db_unconfigured`);

  const name = clean(formData.get("name"), 120);
  const email = clean(formData.get("email"), 254).toLowerCase();
  const level = clean(formData.get("level"), 1) as CipdLevel;
  const supportType = clean(formData.get("supportType"), 40) as SupportType;
  if (!name || !/.+@.+\..+/.test(email)) redirect(`/admin/leads/new?error=invalid_contact`);
  if (!(CIPD_LEVELS as readonly string[]).includes(level)) redirect(`/admin/leads/new?error=invalid_level`);
  if (!(supportType in SUPPORT_TYPES)) redirect(`/admin/leads/new?error=invalid_support`);

  const whatsapp = clean(formData.get("whatsapp"), 32) || undefined;
  const country = clean(formData.get("country"), 56) || undefined;
  const unitRaw = clean(formData.get("unitCode"), 10).toUpperCase();
  const unitCode = /^[357][A-Z]{2}\d{2}$/.test(unitRaw) ? unitRaw : undefined;
  const submissionRaw = clean(formData.get("submissionType"), 20);
  const submissionType =
    submissionRaw === "resubmission" || submissionRaw === "first"
      ? (submissionRaw as "first" | "resubmission")
      : undefined;
  const wordCountRaw = clean(formData.get("wordCount"), 12).replace(/[,\s]/g, "");
  const wordCount = /^\d{2,6}$/.test(wordCountRaw) ? parseInt(wordCountRaw, 10) : undefined;
  const deadlineRaw = clean(formData.get("deadline"), 10);
  const deadline = /^\d{4}-\d{2}-\d{2}$/.test(deadlineRaw) ? deadlineRaw : undefined;
  const receivedRaw = clean(formData.get("receivedDate"), 10);
  const createdAt = /^\d{4}-\d{2}-\d{2}$/.test(receivedRaw)
    ? new Date(`${receivedRaw}T12:00:00Z`).toISOString()
    : new Date().toISOString();
  const landingRaw = clean(formData.get("landingPage"), 300);
  const landingPage = landingRaw.startsWith("/") ? landingRaw.split("?")[0] : undefined;
  const message = clean(formData.get("message"), 2000) || undefined;

  const { score, classification } = scoreLead({
    level,
    supportType,
    unitCode,
    submissionType,
    wordCount,
    deadline,
    message,
    whatsapp,
    attachmentCategories: [],
  });

  const lead: Lead = {
    id: newReference(),
    createdAt,
    name,
    email,
    whatsapp,
    country,
    level,
    unitCode,
    supportType,
    submissionType,
    wordCount,
    deadline,
    message,
    channel: "whatsapp",
    acquisition: {
      // The page they were reading doubles as source and landing page;
      // original acquisition channel stays honestly unrecorded.
      sourcePage: landingPage ?? "/",
      landingPage,
      sourcePageType: derivePageType(landingPage ?? "/"),
    },
    score,
    classification,
    schemaVersion: 2,
  };

  try {
    const fingerprint = leadFingerprint({
      name,
      email,
      level,
      supportType,
      unitCode,
      submissionType,
      deadline,
      wordCount,
      message,
      attachments: [],
    } as never);
    await insertLead(lead, fingerprint);
    await addLeadNote(
      lead.id,
      `Recorded manually: WhatsApp conversation${landingPage ? ` started from ${landingPage}` : ""}. Original acquisition source unknown.`
    );
  } catch {
    console.error(`[admin] manual lead insert failed`);
    redirect(`/admin/leads/new?error=insert_failed`);
  }

  revalidatePath("/admin");
  redirect(`/admin/leads/${lead.id}`);
}
