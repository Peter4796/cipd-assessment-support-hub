"use server";

/**
 * Checkout initialization (P5) — the ONLY write a customer can trigger, and
 * everything about it is server-determined: the amount, currency and email
 * come from the administrator-approved request row (the form carries no
 * values), the reference is minted here, and the redirect goes to
 * Paystack's hosted checkout. Token possession is the authorization;
 * rate-limited per token + fail-closed on anything unexpected.
 */

import { redirect } from "next/navigation";
import { isDbConfigured } from "@/lib/db/client";
import {
  getRequestByToken,
  insertTransaction,
  persistExpiryIfDue,
  recordTransactionOutcome,
} from "@/lib/db/payments";
import { rateLimit } from "@/lib/leads/rate-limit";
import { canInitialize, newTransactionReference } from "@/lib/payments/operations";
import { initializeTransaction, paystackConfigured } from "@/lib/payments/paystack";
import { absoluteUrl } from "@/lib/urls";

const TOKEN_RE = /^[A-Za-z0-9_-]{20,64}$/;

export async function startCheckout(formData: FormData): Promise<void> {
  const raw = formData.get("token");
  const token = typeof raw === "string" ? raw.trim() : "";
  if (!TOKEN_RE.test(token)) redirect("/");

  if (!isDbConfigured() || !paystackConfigured()) {
    redirect(`/pay/${token}?error=unavailable`);
  }
  if (!rateLimit(`pay:${token}`).allowed) {
    redirect(`/pay/${token}?error=rate_limited`);
  }

  const found = await getRequestByToken(token);
  if (!found) redirect("/");
  const { request, lead } = found;

  const now = new Date();
  if (!canInitialize(request, now)) {
    await persistExpiryIfDue(request.id, now);
    // The page renders the honest state (expired/cancelled/paid).
    redirect(`/pay/${token}`);
  }

  const reference = newTransactionReference();
  await insertTransaction({
    requestId: request.id,
    reference,
    amountMinor: request.amountMinor,
    currency: request.currency,
    now,
  });

  const init = await initializeTransaction({
    email: lead.email,
    amountMinor: request.amountMinor,
    currency: request.currency,
    reference,
    callbackUrl: absoluteUrl(`/pay/${token}/complete`),
  });

  if (!init.ok) {
    await recordTransactionOutcome(reference, "failed", "init_failed", now);
    redirect(`/pay/${token}?error=init`);
  }

  redirect(init.authorizationUrl);
}
