/**
 * Lead repository — the only module that runs queries against the lead
 * tables. API routes and admin pages call these functions; they never build
 * queries themselves. Grows with each P2 phase (P2.2 persistence, P2.3 admin
 * reads, P2.4 operations, P2.5 retention).
 *
 * ATOMICITY: the Neon HTTP driver has no interactive transactions, so
 * multi-statement writes use db().batch(...), which Neon executes as a single
 * transaction — the lead row, its attachment rows and the initial status
 * event either all commit or none do.
 */

import { and, asc, desc, eq, gt, gte, ilike, inArray, isNotNull, isNull, lt, lte, notInArray, or, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import {
  leadAttachments,
  leadNotes,
  leads,
  leadStatusEvents,
  type LeadAttachmentRow,
  type LeadNoteRow,
  type LeadRow,
  type LeadStatusEventRow,
} from "@/lib/db/schema";
import { planStatusChange, type StatusChangeError } from "@/lib/leads/status";
import { attachmentRowsForLead, leadToRow, rowToLead } from "@/lib/db/mappers";
import { urgencyDeadlineRange, type LeadListFilters } from "@/lib/admin/filters";
import { TERMINAL_LEAD_STATUSES, type Lead } from "@/lib/leads/types";
import type { SendResult } from "@/lib/email/resend";

/**
 * Persist a freshly captured lead atomically: lead row + attachment rows +
 * the initial status event. Throws on failure — the caller (/api/leads)
 * decides the degradation path; persistence itself never half-commits.
 */
export async function insertLead(lead: Lead, fingerprint: string): Promise<void> {
  const client = db();
  const row = { ...leadToRow(lead), fingerprint };
  const attachments = attachmentRowsForLead(lead);

  const initialEvent = client.insert(leadStatusEvents).values({
    leadId: lead.id,
    at: row.createdAt,
    fromStatus: null,
    toStatus: row.status ?? "NEW",
  });

  if (attachments.length > 0) {
    await client.batch([
      client.insert(leads).values(row),
      client.insert(leadAttachments).values(attachments),
      initialEvent,
    ]);
  } else {
    await client.batch([client.insert(leads).values(row), initialEvent]);
  }
}

/**
 * Dedup lookup: the id of a lead with the same submission fingerprint
 * captured after `since`, or null. Conservative window handled by caller.
 */
export async function findRecentLeadIdByFingerprint(
  fingerprint: string,
  since: Date
): Promise<string | null> {
  const rows = await db()
    .select({ id: leads.id })
    .from(leads)
    .where(and(eq(leads.fingerprint, fingerprint), gte(leads.createdAt, since)))
    .limit(1);
  return rows[0]?.id ?? null;
}

/**
 * Record the outcome of the notification attempt on the lead row. Email is
 * an alert, not the record: failures are stored (for the admin badge and the
 * P2.5 retry job), never propagated as a request failure.
 */
// ─── Admin reads (P2.3) ───

/** Columns the admin list needs — never the full row over the wire. */
export type LeadListItem = {
  id: string;
  createdAt: Date;
  name: string;
  email: string;
  level: string;
  unitCode: string | null;
  supportType: string;
  submissionType: string | null;
  classification: string;
  score: number;
  status: string;
  deadline: string | null;
  country: string | null;
  notifyError: string | null;
  archivedAt: Date | null;
};

export const LEAD_LIST_LIMIT = 100;

/**
 * Filtered, sorted admin list. Filters arrive pre-validated from
 * parseLeadFilters(); user search text is parameterised by Drizzle.
 */
export async function listLeads(
  filters: LeadListFilters,
  today: Date = new Date()
): Promise<LeadListItem[]> {
  const conditions = [];
  if (filters.status) conditions.push(eq(leads.status, filters.status));
  if (filters.classification) conditions.push(eq(leads.classification, filters.classification));
  if (filters.level) conditions.push(eq(leads.level, filters.level));
  if (filters.urgency) {
    const range = urgencyDeadlineRange(filters.urgency, today);
    conditions.push(isNotNull(leads.deadline));
    if (range.before) conditions.push(lt(leads.deadline, range.before));
    if (range.from) conditions.push(gte(leads.deadline, range.from));
    if (range.to) conditions.push(lte(leads.deadline, range.to));
    if (range.after) conditions.push(gt(leads.deadline, range.after));
  }
  if (filters.q) {
    const like = `%${filters.q}%`;
    conditions.push(
      or(
        ilike(leads.id, like),
        ilike(leads.name, like),
        ilike(leads.email, like),
        ilike(leads.unitCode, like)
      )
    );
  }

  return db()
    .select({
      id: leads.id,
      createdAt: leads.createdAt,
      name: leads.name,
      email: leads.email,
      level: leads.level,
      unitCode: leads.unitCode,
      supportType: leads.supportType,
      submissionType: leads.submissionType,
      classification: leads.classification,
      score: leads.score,
      status: leads.status,
      deadline: leads.deadline,
      country: leads.country,
      notifyError: leads.notifyError,
      archivedAt: leads.archivedAt,
    })
    .from(leads)
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(
      ...(filters.sort === "deadline"
        ? [sql`${leads.deadline} asc nulls last`, desc(leads.createdAt)]
        : [desc(leads.createdAt)])
    )
    .limit(LEAD_LIST_LIMIT);
}

/** Status → lead count, for the dashboard pills. */
export async function statusCounts(): Promise<Record<string, number>> {
  const rows = await db()
    .select({ status: leads.status, count: sql<number>`count(*)::int` })
    .from(leads)
    .groupBy(leads.status);
  return Object.fromEntries(rows.map((r) => [r.status, r.count]));
}

export type LeadDetail = {
  /** Raw row — operational fields (notify state, timestamps, quote). */
  row: LeadRow;
  /** Reconstructed domain lead (attachments included). */
  lead: Lead;
  attachments: LeadAttachmentRow[];
  events: LeadStatusEventRow[];
  notes: LeadNoteRow[];
};

export async function getLeadDetail(id: string): Promise<LeadDetail | null> {
  const [row] = await db().select().from(leads).where(eq(leads.id, id)).limit(1);
  if (!row) return null;
  const [attachments, events, notes] = await Promise.all([
    db()
      .select()
      .from(leadAttachments)
      .where(eq(leadAttachments.leadId, id))
      .orderBy(asc(leadAttachments.id)),
    db()
      .select()
      .from(leadStatusEvents)
      .where(eq(leadStatusEvents.leadId, id))
      .orderBy(desc(leadStatusEvents.at), desc(leadStatusEvents.id)),
    db()
      .select()
      .from(leadNotes)
      .where(eq(leadNotes.leadId, id))
      .orderBy(desc(leadNotes.createdAt), desc(leadNotes.id)),
  ]);
  return { row, lead: rowToLead(row, attachments), attachments, events, notes };
}

// ─── Admin operations (P2.4) ───

/**
 * Change a lead's status: plans the transition (pure logic in
 * src/lib/leads/status.ts — first-entry milestone stamps, terminal reopen
 * guard), then atomically updates the row and appends the history event.
 */
export async function updateLeadStatus(
  id: string,
  to: string,
  opts: { reopen?: boolean; lostReason?: string } = {}
): Promise<{ ok: true } | { ok: false; error: StatusChangeError | "not_found" }> {
  const client = db();
  const [row] = await client.select().from(leads).where(eq(leads.id, id)).limit(1);
  if (!row) return { ok: false, error: "not_found" };

  const now = new Date();
  const plan = planStatusChange(row, to, now, opts);
  if (!plan.ok) return plan;

  await client.batch([
    client
      .update(leads)
      .set({ ...plan.set, updatedAt: now })
      .where(eq(leads.id, id)),
    client.insert(leadStatusEvents).values({
      leadId: id,
      at: now,
      fromStatus: row.status,
      toStatus: plan.set.status,
    }),
  ]);
  return { ok: true };
}

export async function addLeadNote(id: string, body: string): Promise<void> {
  const client = db();
  await client.batch([
    client.insert(leadNotes).values({ leadId: id, body }),
    client.update(leads).set({ updatedAt: new Date() }).where(eq(leads.id, id)),
  ]);
}

/**
 * Record the actual quote (owner decision 4): the manually chosen amount,
 * currency and notes, alongside a snapshot of the internal recommendation
 * at that moment — recommendation and actual stay permanently
 * distinguishable. quoted_at reflects the latest save.
 */
export async function saveQuote(
  id: string,
  quote: { amount: number; currency: string; notes?: string; recommendedMid: number }
): Promise<void> {
  await db()
    .update(leads)
    .set({
      quotedAmount: quote.amount,
      quoteCurrency: quote.currency,
      quoteNotes: quote.notes || null,
      quoteRecommendedMid: quote.recommendedMid,
      quotedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(leads.id, id));
}

/** Realised revenue (P0.4): manual today; automation writes the same fields. */
export async function savePayment(
  id: string,
  payment: { amount: number; currency: string }
): Promise<void> {
  await db()
    .update(leads)
    .set({
      paidAmount: payment.amount,
      paidCurrency: payment.currency,
      paidAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(leads.id, id));
}

/**
 * Operational sweep inputs (Escalation P1): every non-terminal, non-archived
 * lead with its status-event history, note count and last-event instant —
 * exactly what the pure planner (src/lib/leads/operations.ts) consumes for
 * escalations, the digest and Needs Attention. Three bounded queries.
 */
export type OperationalLead = {
  row: LeadRow;
  eventStatuses: string[];
  notesCount: number;
  lastEventAt: Date;
};

export async function listOperationalLeads(cap = 200): Promise<OperationalLead[]> {
  const rows = await db()
    .select()
    .from(leads)
    .where(
      and(
        isNull(leads.archivedAt),
        notInArray(leads.status, [...TERMINAL_LEAD_STATUSES])
      )
    )
    .orderBy(desc(leads.createdAt))
    .limit(cap);
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const events = await db()
    .select({
      leadId: leadStatusEvents.leadId,
      toStatus: leadStatusEvents.toStatus,
      at: leadStatusEvents.at,
    })
    .from(leadStatusEvents)
    .where(inArray(leadStatusEvents.leadId, ids));
  const notes = await db()
    .select({ leadId: leadNotes.leadId, n: sql<number>`count(*)::int` })
    .from(leadNotes)
    .where(inArray(leadNotes.leadId, ids))
    .groupBy(leadNotes.leadId);
  const noteCount = new Map(notes.map((n) => [n.leadId, n.n]));
  return rows.map((row) => {
    const evs = events.filter((e) => e.leadId === row.id);
    const lastEventAt = evs.reduce(
      (max, e) => (e.at > max ? e.at : max),
      row.createdAt
    );
    return {
      row,
      eventStatuses: evs.map((e) => e.toStatus),
      notesCount: noteCount.get(row.id) ?? 0,
      lastEventAt,
    };
  });
}

/** Insights rollup input (AI Discovery P0): every lead incl. terminal. */
export async function listLeadAcquisition() {
  return db()
    .select({
      utmSource: leads.utmSource,
      utmMedium: leads.utmMedium,
      referrer: leads.referrer,
      channel: leads.channel,
      landingPage: leads.landingPage,
      classification: leads.classification,
      status: leads.status,
      quotedAmount: leads.quotedAmount,
      quoteCurrency: leads.quoteCurrency,
      paidAmount: leads.paidAmount,
      paidCurrency: leads.paidCurrency,
      paymentConfirmedAt: leads.paymentConfirmedAt,
    })
    .from(leads);
}

export async function recordNotifyResult(leadId: string, result: SendResult): Promise<void> {
  await db()
    .update(leads)
    .set(
      result.ok
        ? {
            notifiedAt: new Date(),
            notifyError: null,
            notifyAttempts: sql`${leads.notifyAttempts} + 1`,
            updatedAt: new Date(),
          }
        : {
            notifyError: result.error,
            notifyAttempts: sql`${leads.notifyAttempts} + 1`,
            updatedAt: new Date(),
          }
    )
    .where(eq(leads.id, leadId));
}

// ─── Retention + alert retry (P2.5) ───

export type RetentionCandidate = {
  attachmentId: number;
  pathname: string;
  deleteAttempts: number;
  deletedAt: Date | null;
  leadId: string;
  status: string;
  createdAt: Date;
  lostAt: Date | null;
  completedAt: Date | null;
};

/**
 * Attachments whose leads are in retention-relevant statuses and whose blobs
 * still exist (deleted_at null, attempts below cap). Final eligibility is
 * decided by the pure policy in src/lib/leads/retention.ts.
 */
export async function listRetentionCandidates(limit = 200): Promise<RetentionCandidate[]> {
  const rows = await db()
    .select({
      attachmentId: leadAttachments.id,
      pathname: leadAttachments.pathname,
      deleteAttempts: leadAttachments.deleteAttempts,
      deletedAt: leadAttachments.deletedAt,
      leadId: leads.id,
      status: leads.status,
      createdAt: leads.createdAt,
      lostAt: leads.lostAt,
      completedAt: leads.completedAt,
    })
    .from(leadAttachments)
    .innerJoin(leads, eq(leadAttachments.leadId, leads.id))
    .where(sql`${leadAttachments.deletedAt} is null`)
    .limit(limit);
  return rows;
}

/** Mark a blob as deleted (called ONLY after the storage deletion succeeded). */
export async function markAttachmentDeleted(
  attachmentId: number,
  reason: string
): Promise<void> {
  await db()
    .update(leadAttachments)
    .set({
      deletedAt: new Date(),
      deletionReason: reason,
      lastDeleteAttemptAt: new Date(),
      lastDeleteError: null,
    })
    .where(eq(leadAttachments.id, attachmentId));
}

/** Record a failed deletion attempt (machine code only) for the next run's retry. */
export async function recordAttachmentDeleteFailure(
  attachmentId: number,
  errorCode: string
): Promise<void> {
  await db()
    .update(leadAttachments)
    .set({
      deleteAttempts: sql`${leadAttachments.deleteAttempts} + 1`,
      lastDeleteAttemptAt: new Date(),
      lastDeleteError: errorCode.slice(0, 100),
    })
    .where(eq(leadAttachments.id, attachmentId));
}

/** Every pathname the database knows about — tracked blobs are never orphans. */
export async function allKnownPathnames(): Promise<Set<string>> {
  const rows = await db().select({ pathname: leadAttachments.pathname }).from(leadAttachments);
  return new Set(rows.map((r) => r.pathname));
}

/** Leads whose alert email failed recently and is worth retrying. */
export async function listUnnotifiedLeads(hours = 48, maxAttempts = 5): Promise<LeadRow[]> {
  const since = new Date(Date.now() - hours * 60 * 60 * 1000);
  return db()
    .select()
    .from(leads)
    .where(
      and(
        sql`${leads.notifiedAt} is null`,
        sql`${leads.notifyError} is not null`,
        lt(leads.notifyAttempts, maxAttempts),
        gte(leads.createdAt, since)
      )
    )
    .limit(10);
}
