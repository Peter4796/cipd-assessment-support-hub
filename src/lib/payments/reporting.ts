/**
 * Payment reporting aggregation (P5) — pure, render-time, in the insights
 * convention: raw rows in, per-currency maps out, no stored aggregates.
 *
 * REVENUE RULES (approved):
 *  - revenue = verified successful transactions with live=true, summed once
 *    each (the UNIQUE reference guarantees a charge appears once; a deposit
 *    and its balance are separate requests with separate charges, so
 *    neither is ever counted twice);
 *  - test-mode successes are tallied separately and NEVER join revenue;
 *  - pending request value is exposure, not revenue;
 *  - refunded requests subtract nothing here (their charges stay visible);
 *    they are counted so the owner sees them;
 *  - the legacy manual leads.paid_* stream is NOT in these inputs at all —
 *    it is reported alongside, never merged, never converted.
 */

import { effectiveRequestStatus } from "@/lib/payments/operations";

type RequestInput = {
  id: string;
  status: string;
  kind: string;
  amountMinor: number;
  currency: string;
  expiresAt: Date;
};

type TransactionInput = {
  requestId: string;
  status: string;
  amountMinor: number;
  receivedMinor: number | null;
  currency: string;
  live: boolean | null;
};

export type PaymentsSummary = {
  /** Verified live revenue (minor units) per currency. */
  revenueMinor: Map<string, number>;
  revenueCount: number;
  /** Verified TEST successes per currency — excluded from revenue. */
  testMinor: Map<string, number>;
  testCount: number;
  /** Open pending requests (unexpired) per currency. */
  pendingMinor: Map<string, number>;
  pendingCount: number;
  /** Quarantined mismatched charges needing manual review. */
  mismatchCount: number;
  refundedCount: number;
};

function add(map: Map<string, number>, currency: string, amountMinor: number): void {
  map.set(currency, (map.get(currency) ?? 0) + amountMinor);
}

export function summarisePayments(
  requests: RequestInput[],
  transactions: TransactionInput[],
  now: Date
): PaymentsSummary {
  const summary: PaymentsSummary = {
    revenueMinor: new Map(),
    revenueCount: 0,
    testMinor: new Map(),
    testCount: 0,
    pendingMinor: new Map(),
    pendingCount: 0,
    mismatchCount: 0,
    refundedCount: 0,
  };

  for (const r of requests) {
    if (effectiveRequestStatus(r, now) === "pending") {
      summary.pendingCount += 1;
      add(summary.pendingMinor, r.currency, r.amountMinor);
    }
    if (r.status === "refunded") summary.refundedCount += 1;
  }

  for (const t of transactions) {
    if (t.status === "mismatch") summary.mismatchCount += 1;
    if (t.status !== "success") continue;
    const amount = t.receivedMinor ?? t.amountMinor;
    if (t.live === true) {
      summary.revenueCount += 1;
      add(summary.revenueMinor, t.currency, amount);
    } else {
      // false AND null-but-success (should not occur) both stay out of revenue.
      summary.testCount += 1;
      add(summary.testMinor, t.currency, amount);
    }
  }

  return summary;
}
