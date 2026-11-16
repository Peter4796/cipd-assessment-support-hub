/**
 * Shared verified-payment processing (P5) — the single path through which a
 * Paystack reference becomes recorded state, used by BOTH the webhook and
 * the customer's return/callback page so neither can drift from the other.
 *
 * TRUST MODEL: the inbound trigger (webhook payload or redirect query) only
 * names a reference. Everything that matters — status, amount, currency,
 * test/live domain — is re-fetched from Paystack's verify endpoint
 * server-side. A redirect or a signed-but-stale payload is never believed
 * on its own, and a mismatched charge is quarantined as "mismatch", never
 * revenue, never a paid request.
 */

import {
  applyVerifiedSuccess,
  getTransactionByReference,
  recordTransactionOutcome,
} from "@/lib/db/payments";
import { planVerifiedOutcome } from "@/lib/payments/operations";
import { verifyTransaction } from "@/lib/payments/paystack";

export type ProcessResult =
  | { kind: "success"; applied: boolean; requestId: string; live: boolean; channel: string | null }
  | { kind: "mismatch"; code: "amount_mismatch" | "currency_mismatch" }
  | { kind: "not_success"; code: "charge_failed" | "charge_abandoned" | "charge_pending" }
  | { kind: "unknown_reference" }
  | { kind: "verify_unavailable" };

export async function processReference(reference: string): Promise<ProcessResult> {
  const found = await getTransactionByReference(reference);
  if (!found) return { kind: "unknown_reference" };

  const verified = await verifyTransaction(reference);
  if (!verified.ok) {
    // Including not_found: a reference we initialized that Paystack cannot
    // verify is a transient inconsistency, not evidence of anything.
    return { kind: "verify_unavailable" };
  }

  const outcome = planVerifiedOutcome(found.request, {
    status: verified.tx.status,
    amountMinor: verified.tx.amountMinor,
    currency: verified.tx.currency,
  });

  if (outcome.kind === "success") {
    const { applied, requestId } = await applyVerifiedSuccess({
      reference,
      paystackId: verified.tx.paystackId,
      receivedMinor: verified.tx.amountMinor,
      live: verified.tx.domain === "live",
      channel: verified.tx.channel,
      paystackPaidAt: verified.tx.paidAt,
    });
    return {
      kind: "success",
      applied,
      requestId: requestId ?? found.request.id,
      live: verified.tx.domain === "live",
      channel: verified.tx.channel,
    };
  }

  if (outcome.kind === "mismatch") {
    console.error(`[payments] verified charge mismatch code=${outcome.code} ref=${reference}`);
    await recordTransactionOutcome(reference, "mismatch", outcome.code);
    return { kind: "mismatch", code: outcome.code };
  }

  // Terminal non-successes are persisted; a still-pending charge stays
  // "initialized" so a later success can land normally.
  if (outcome.code === "charge_failed") {
    await recordTransactionOutcome(reference, "failed", outcome.code);
  } else if (outcome.code === "charge_abandoned") {
    await recordTransactionOutcome(reference, "abandoned", outcome.code);
  }
  return { kind: "not_success", code: outcome.code };
}
