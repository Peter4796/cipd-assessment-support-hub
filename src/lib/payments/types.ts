/**
 * Payment domain constants (Paystack P5) — the app-layer validation source
 * for the text status columns in payment_requests / payment_transactions,
 * matching the lead-pipeline convention (no pg enums).
 *
 * CURRENCY POLICY (owner-approved Stage A): KES only at launch. Paystack
 * Kenya charges KES (cards + M-Pesa); USD exists on some Kenyan accounts but
 * is unconfirmed for this merchant, so it is a seam, not an assumption —
 * enable by adding it here once Paystack confirms. NEVER convert between
 * currencies anywhere in this module: an amount is minted in one currency
 * and compared, stored and reported in that currency only.
 */

export const PAYMENT_CURRENCIES = ["KES"] as const;
export type PaymentCurrency = (typeof PAYMENT_CURRENCIES)[number];

/** Minor units per major unit. Every supported currency is exponent-2. */
export const MINOR_PER_MAJOR = 100;

/** Payment links expire this many days after creation (owner-approved). */
export const PAYMENT_LINK_TTL_DAYS = 7;

/**
 * Request lifecycle. "draft" is deliberately absent: creating a request IS
 * the administrator's approval (it always starts from an admin-entered
 * amount on an existing lead), so a half-state would only add surface.
 * "refunded" is reachable only by future refund handling; nothing sets it
 * yet, but reporting already treats it as non-revenue.
 */
export const REQUEST_STATUSES = [
  "pending",
  "paid",
  "cancelled",
  "expired",
  "refunded",
] as const;
export type RequestStatus = (typeof REQUEST_STATUSES)[number];

export const REQUEST_KINDS = ["full", "deposit"] as const;
export type RequestKind = (typeof REQUEST_KINDS)[number];

/**
 * Per-attempt lifecycle. "mismatch" marks a Paystack-verified charge whose
 * amount or currency did not match the request: it is never revenue and
 * never marks the request paid; it is surfaced for manual resolution.
 */
export const TRANSACTION_STATUSES = [
  "initialized",
  "success",
  "failed",
  "abandoned",
  "mismatch",
] as const;
export type TransactionStatus = (typeof TRANSACTION_STATUSES)[number];

/** Render minor units as a human amount, e.g. 850000 KES -> "KES 8,500". */
export function formatMinor(amountMinor: number, currency: string): string {
  const major = amountMinor / MINOR_PER_MAJOR;
  const rendered = Number.isInteger(major)
    ? major.toLocaleString("en-US")
    : major.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${currency} ${rendered}`;
}
