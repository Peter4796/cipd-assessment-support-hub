/**
 * Pure payment lifecycle decisions (Paystack P5) — every judgement the
 * routes, actions and webhook make is planned here with injected time, in
 * the style of src/lib/leads/operations.ts, so the whole contract is
 * unit-testable without a database or network.
 *
 * SECURITY PROPERTIES ENFORCED HERE:
 *  - a customer can never pay against anything but a pending, unexpired
 *    request (canInitialize);
 *  - a paid request is immutable: it cannot be cancelled, replaced or
 *    re-opened for checkout;
 *  - a verified charge only counts when Paystack's own record matches the
 *    request's amount AND currency exactly (planVerifiedOutcome) — the
 *    redirect, the webhook payload and the customer are never trusted.
 */

import { randomBytes } from "node:crypto";
import type { PaymentRequestRow } from "@/lib/db/schema";

// ─── Identifiers ───

/** Owner-facing request reference, same unambiguous alphabet as CG- leads. */
export function newPaymentRequestId(): string {
  const alphabet = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
  const bytes = randomBytes(6);
  let out = "";
  for (let i = 0; i < 6; i++) out += alphabet[bytes[i] % alphabet.length];
  return `PR-${out}`;
}

/** Capability token for /pay/<token>: 192 bits, URL-safe, unguessable. */
export function newPaymentToken(): string {
  return randomBytes(24).toString("base64url");
}

/**
 * Unique Paystack transaction reference (ours). Paystack permits
 * alphanumeric plus -.= ; 96 random bits is far beyond collision range and
 * the UNIQUE column arbitrates regardless.
 */
export function newTransactionReference(): string {
  return `CGP-${randomBytes(12).toString("hex").toUpperCase()}`;
}

// ─── Request state ───

/**
 * The status to display/act on now: a pending request past its expiry is
 * "expired" even before the lazy persistence pass catches up.
 */
export function effectiveRequestStatus(
  row: Pick<PaymentRequestRow, "status" | "expiresAt">,
  now: Date
): string {
  if (row.status === "pending" && now.getTime() >= row.expiresAt.getTime()) return "expired";
  return row.status;
}

/** Checkout may start only on a live pending request. */
export function canInitialize(
  row: Pick<PaymentRequestRow, "status" | "expiresAt">,
  now: Date
): boolean {
  return effectiveRequestStatus(row, now) === "pending";
}

/** Owner may cancel anything unpaid and unreplaced. */
export function canCancel(row: Pick<PaymentRequestRow, "status" | "supersededBy">): boolean {
  return (row.status === "pending" || row.status === "expired") && !row.supersededBy;
}

/**
 * Owner may replace (new amount/description, old link dies) anything that
 * never got paid. A paid request is immutable; issue a separate request
 * (e.g. the balance after a deposit) instead.
 */
export function canSupersede(row: Pick<PaymentRequestRow, "status" | "supersededBy">): boolean {
  return row.status !== "paid" && row.status !== "refunded" && !row.supersededBy;
}

// ─── Verified-charge outcome ───

export type VerifiedCharge = {
  /** Paystack's transaction status, e.g. "success" | "failed" | "abandoned". */
  status: string;
  amountMinor: number;
  currency: string;
};

export type VerifiedOutcome =
  | { kind: "success" }
  | { kind: "not_success"; code: "charge_failed" | "charge_abandoned" | "charge_pending" }
  | { kind: "mismatch"; code: "amount_mismatch" | "currency_mismatch" };

/**
 * Decide what a Paystack-verified charge means for its request. Order
 * matters: a non-success never reaches the mismatch checks (an abandoned
 * charge legitimately reports amount 0).
 */
export function planVerifiedOutcome(
  request: Pick<PaymentRequestRow, "amountMinor" | "currency">,
  charge: VerifiedCharge
): VerifiedOutcome {
  if (charge.status !== "success") {
    if (charge.status === "failed") return { kind: "not_success", code: "charge_failed" };
    if (charge.status === "abandoned") return { kind: "not_success", code: "charge_abandoned" };
    return { kind: "not_success", code: "charge_pending" };
  }
  if (charge.currency.toUpperCase() !== request.currency.toUpperCase()) {
    return { kind: "mismatch", code: "currency_mismatch" };
  }
  if (charge.amountMinor !== request.amountMinor) {
    return { kind: "mismatch", code: "amount_mismatch" };
  }
  return { kind: "success" };
}
