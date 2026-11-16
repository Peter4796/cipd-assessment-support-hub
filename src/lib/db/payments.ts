/**
 * Payments repository (Paystack P5) — the only module that queries
 * payment_requests / payment_transactions, mirroring the leads repository
 * discipline. All decisions are planned in src/lib/payments/operations.ts;
 * this module applies them with single-statement atomicity (the Neon HTTP
 * driver has no interactive transactions) plus db().batch where two writes
 * must land together.
 *
 * IDEMPOTENCY: a verified success is applied through a CAS on the UNIQUE
 * transaction reference (status <> 'success' guard), so webhook replays and
 * the callback page can race freely. The request→paid promotion is a
 * separately guarded, RERUNNABLE statement, so a crash between the two
 * statements self-heals on the next delivery.
 */

import { and, desc, eq, inArray, ne, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import {
  leads,
  paymentRequests,
  paymentTransactions,
  type PaymentRequestRow,
  type PaymentTransactionRow,
} from "@/lib/db/schema";
import {
  newPaymentRequestId,
  newPaymentToken,
} from "@/lib/payments/operations";
import { PAYMENT_LINK_TTL_DAYS } from "@/lib/payments/types";

export type CreateRequestInput = {
  leadId: string;
  amountMinor: number;
  currency: string;
  description: string;
  kind: string;
  now?: Date;
};

/** Create a pending request; mints id + capability token. */
export async function createPaymentRequest(
  input: CreateRequestInput
): Promise<PaymentRequestRow> {
  const now = input.now ?? new Date();
  const row = {
    id: newPaymentRequestId(),
    leadId: input.leadId,
    token: newPaymentToken(),
    amountMinor: input.amountMinor,
    currency: input.currency,
    description: input.description,
    kind: input.kind,
    status: "pending",
    expiresAt: new Date(now.getTime() + PAYMENT_LINK_TTL_DAYS * 24 * 60 * 60 * 1000),
    createdAt: now,
    updatedAt: now,
  };
  const inserted = await db().insert(paymentRequests).values(row).returning();
  return inserted[0];
}

/**
 * Replace an unpaid request: insert the new one and retire the old in one
 * batch. The WHERE guard re-checks the old request is still replaceable so
 * a racing payment can never be orphaned; if the guard misses, the batch
 * still commits the new request, and the old one simply remains active —
 * callers must check canSupersede first for the honest UI path.
 */
export async function replacePaymentRequest(
  oldId: string,
  input: CreateRequestInput
): Promise<PaymentRequestRow> {
  const now = input.now ?? new Date();
  const client = db();
  const row = {
    id: newPaymentRequestId(),
    leadId: input.leadId,
    token: newPaymentToken(),
    amountMinor: input.amountMinor,
    currency: input.currency,
    description: input.description,
    kind: input.kind,
    status: "pending",
    expiresAt: new Date(now.getTime() + PAYMENT_LINK_TTL_DAYS * 24 * 60 * 60 * 1000),
    createdAt: now,
    updatedAt: now,
  };
  const [inserted] = await client.batch([
    client.insert(paymentRequests).values(row).returning(),
    client
      .update(paymentRequests)
      .set({ status: "cancelled", supersededBy: row.id, updatedAt: now })
      .where(
        and(
          eq(paymentRequests.id, oldId),
          inArray(paymentRequests.status, ["pending", "expired", "cancelled"])
        )
      ),
  ]);
  return inserted[0];
}

/** Owner cancellation of an unpaid request (guarded). */
export async function cancelPaymentRequest(id: string): Promise<void> {
  await db()
    .update(paymentRequests)
    .set({ status: "cancelled", updatedAt: new Date() })
    .where(
      and(eq(paymentRequests.id, id), inArray(paymentRequests.status, ["pending", "expired"]))
    );
}

/** Lazy expiry persistence: pending + past expiry → expired. */
export async function persistExpiryIfDue(id: string, now: Date = new Date()): Promise<void> {
  await db()
    .update(paymentRequests)
    .set({ status: "expired", updatedAt: now })
    .where(
      and(
        eq(paymentRequests.id, id),
        eq(paymentRequests.status, "pending"),
        sql`${paymentRequests.expiresAt} <= ${now}`
      )
    );
}

export type RequestWithLead = {
  request: PaymentRequestRow;
  lead: { id: string; name: string; email: string };
};

/** Customer-facing lookup by capability token. */
export async function getRequestByToken(token: string): Promise<RequestWithLead | null> {
  const rows = await db()
    .select({
      request: paymentRequests,
      leadId: leads.id,
      leadName: leads.name,
      leadEmail: leads.email,
    })
    .from(paymentRequests)
    .innerJoin(leads, eq(paymentRequests.leadId, leads.id))
    .where(eq(paymentRequests.token, token))
    .limit(1);
  const r = rows[0];
  if (!r) return null;
  return { request: r.request, lead: { id: r.leadId, name: r.leadName, email: r.leadEmail } };
}

export async function getRequestById(id: string): Promise<PaymentRequestRow | null> {
  const rows = await db().select().from(paymentRequests).where(eq(paymentRequests.id, id)).limit(1);
  return rows[0] ?? null;
}

/** Request + client identity for transactional emails. */
export async function getRequestWithLeadById(id: string): Promise<RequestWithLead | null> {
  const rows = await db()
    .select({
      request: paymentRequests,
      leadId: leads.id,
      leadName: leads.name,
      leadEmail: leads.email,
    })
    .from(paymentRequests)
    .innerJoin(leads, eq(paymentRequests.leadId, leads.id))
    .where(eq(paymentRequests.id, id))
    .limit(1);
  const r = rows[0];
  if (!r) return null;
  return { request: r.request, lead: { id: r.leadId, name: r.leadName, email: r.leadEmail } };
}

/** Admin detail view: all requests for a lead with their attempts. */
export async function listPaymentsForLead(leadId: string): Promise<{
  requests: PaymentRequestRow[];
  transactions: PaymentTransactionRow[];
}> {
  const requests = await db()
    .select()
    .from(paymentRequests)
    .where(eq(paymentRequests.leadId, leadId))
    .orderBy(desc(paymentRequests.createdAt));
  if (requests.length === 0) return { requests, transactions: [] };
  const transactions = await db()
    .select()
    .from(paymentTransactions)
    .where(
      inArray(
        paymentTransactions.requestId,
        requests.map((r) => r.id)
      )
    )
    .orderBy(desc(paymentTransactions.createdAt));
  return { requests, transactions };
}

// ─── Transactions ───

export async function insertTransaction(input: {
  requestId: string;
  reference: string;
  amountMinor: number;
  currency: string;
  now?: Date;
}): Promise<void> {
  const now = input.now ?? new Date();
  await db().insert(paymentTransactions).values({
    requestId: input.requestId,
    reference: input.reference,
    status: "initialized",
    amountMinor: input.amountMinor,
    currency: input.currency,
    createdAt: now,
    updatedAt: now,
  });
}

export type TransactionWithRequest = {
  transaction: PaymentTransactionRow;
  request: PaymentRequestRow;
};

export async function getTransactionByReference(
  reference: string
): Promise<TransactionWithRequest | null> {
  const rows = await db()
    .select({ transaction: paymentTransactions, request: paymentRequests })
    .from(paymentTransactions)
    .innerJoin(paymentRequests, eq(paymentTransactions.requestId, paymentRequests.id))
    .where(eq(paymentTransactions.reference, reference))
    .limit(1);
  return rows[0] ?? null;
}

/**
 * Record a Paystack-verified SUCCESS exactly once. Returns applied=false on
 * replay (CAS consumed). The request promotion runs regardless — it is
 * guarded and rerunnable, healing any crash between the two statements.
 */
export async function applyVerifiedSuccess(input: {
  reference: string;
  paystackId: string | null;
  receivedMinor: number;
  live: boolean;
  channel: string | null;
  paystackPaidAt: Date | null;
  now?: Date;
}): Promise<{ applied: boolean; requestId: string | null }> {
  const now = input.now ?? new Date();
  const updated = await db()
    .update(paymentTransactions)
    .set({
      status: "success",
      paystackId: input.paystackId,
      receivedMinor: input.receivedMinor,
      live: input.live,
      paymentChannel: input.channel,
      gatewayCode: null,
      verifiedAt: now,
      paystackPaidAt: input.paystackPaidAt,
      updatedAt: now,
    })
    .where(
      and(
        eq(paymentTransactions.reference, input.reference),
        ne(paymentTransactions.status, "success")
      )
    )
    .returning({ requestId: paymentTransactions.requestId });

  // Resolve the request id even on replay so promotion can self-heal.
  let requestId = updated[0]?.requestId ?? null;
  if (!requestId) {
    const existing = await db()
      .select({ requestId: paymentTransactions.requestId })
      .from(paymentTransactions)
      .where(eq(paymentTransactions.reference, input.reference))
      .limit(1);
    requestId = existing[0]?.requestId ?? null;
  }

  if (requestId) {
    await db()
      .update(paymentRequests)
      .set({
        status: "paid",
        paidAt: sql`coalesce(${paymentRequests.paidAt}, ${input.paystackPaidAt ?? now})`,
        updatedAt: now,
      })
      .where(
        and(
          eq(paymentRequests.id, requestId),
          inArray(paymentRequests.status, ["pending", "expired", "cancelled"])
        )
      );
  }

  return { applied: updated.length > 0, requestId };
}

/**
 * Record a terminal non-success outcome for an attempt. Guarded so a late
 * or malformed event can never downgrade a recorded success.
 */
export async function recordTransactionOutcome(
  reference: string,
  status: "failed" | "abandoned" | "mismatch",
  gatewayCode: string,
  now: Date = new Date()
): Promise<void> {
  await db()
    .update(paymentTransactions)
    .set({ status, gatewayCode, verifiedAt: now, updatedAt: now })
    .where(
      and(
        eq(paymentTransactions.reference, reference),
        eq(paymentTransactions.status, "initialized")
      )
    );
}

// ─── Reporting (insights) ───

/** Raw rows for render-time aggregation, matching the insights convention. */
export async function listPaymentReporting(): Promise<{
  requests: Pick<
    PaymentRequestRow,
    "id" | "leadId" | "status" | "kind" | "amountMinor" | "currency" | "expiresAt"
  >[];
  transactions: Pick<
    PaymentTransactionRow,
    "requestId" | "status" | "receivedMinor" | "amountMinor" | "currency" | "live"
  >[];
}> {
  const requests = await db()
    .select({
      id: paymentRequests.id,
      leadId: paymentRequests.leadId,
      status: paymentRequests.status,
      kind: paymentRequests.kind,
      amountMinor: paymentRequests.amountMinor,
      currency: paymentRequests.currency,
      expiresAt: paymentRequests.expiresAt,
    })
    .from(paymentRequests);
  const transactions = await db()
    .select({
      requestId: paymentTransactions.requestId,
      status: paymentTransactions.status,
      receivedMinor: paymentTransactions.receivedMinor,
      amountMinor: paymentTransactions.amountMinor,
      currency: paymentTransactions.currency,
      live: paymentTransactions.live,
    })
    .from(paymentTransactions);
  return { requests, transactions };
}
