/**
 * Customer payment page (P5) — /pay/<token>. Shows exactly what the
 * administrator approved: service description, amount, currency, reference.
 * The customer cannot change any of it; the only action is Paystack's
 * hosted checkout. Invalid tokens 404; expired, cancelled, replaced and
 * already-paid requests render honest terminal states instead of a
 * checkout. Never exposes lead ids, quotes, scores or any internals.
 */

import { notFound } from "next/navigation";
import { isDbConfigured } from "@/lib/db/client";
import { getRequestByToken, persistExpiryIfDue } from "@/lib/db/payments";
import { effectiveRequestStatus } from "@/lib/payments/operations";
import { paystackConfigured, paystackMode } from "@/lib/payments/paystack";
import { formatMinor } from "@/lib/payments/types";
import { startCheckout } from "./actions";

export const dynamic = "force-dynamic";

const ERROR_COPY: Record<string, string> = {
  init: "We could not start the payment just now. Please try again in a moment.",
  rate_limited: "Too many attempts in a short time. Please wait a few minutes and try again.",
  unavailable: "Payments are temporarily unavailable. Please try again later or reply to our message.",
};

function Card({ children }: { children: React.ReactNode }) {
  return (
    <div className="rounded-3xl border border-mist-200 bg-white p-7 shadow-soft">{children}</div>
  );
}

function TerminalState({ title, body }: { title: string; body: string }) {
  return (
    <Card>
      <h1 className="text-xl font-bold text-navy-900">{title}</h1>
      <p className="mt-3 text-sm leading-relaxed text-navy-600">{body}</p>
    </Card>
  );
}

export default async function PayPage({
  params,
  searchParams,
}: {
  params: { token: string };
  searchParams: { error?: string };
}) {
  if (!isDbConfigured()) notFound();
  const found = await getRequestByToken(params.token);
  if (!found) notFound();
  const { request, lead } = found;

  const now = new Date();
  const status = effectiveRequestStatus(request, now);
  if (status === "expired" && request.status === "pending") {
    await persistExpiryIfDue(request.id, now);
  }

  if (status === "paid") {
    return (
      <TerminalState
        title="This payment is complete"
        body="We have already received and confirmed this payment. A receipt was sent to your email. Nothing more to do here, thank you."
      />
    );
  }
  if (status === "cancelled" || status === "refunded") {
    return (
      <TerminalState
        title="This payment link is no longer active"
        body="This link has been withdrawn. If you were expecting to pay, reply to our WhatsApp or email conversation and we will send you a current link."
      />
    );
  }
  if (status === "expired") {
    return (
      <TerminalState
        title="This payment link has expired"
        body="For security, payment links are valid for a limited time. Reply to our WhatsApp or email conversation and we will send you a fresh link right away."
      />
    );
  }

  const firstName = lead.name.trim().split(/\s+/)[0];
  const error = searchParams.error ? ERROR_COPY[searchParams.error] : undefined;
  const payable = paystackConfigured();

  return (
    <Card>
      {paystackMode() === "test" && (
        <p className="mb-4 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-800">
          Test mode: no real money moves on this page.
        </p>
      )}
      <h1 className="text-xl font-bold text-navy-900">Payment request for {firstName}</h1>
      <p className="mt-2 text-sm text-navy-500">
        As agreed with CIPD Guidance. Reference {request.id}.
      </p>

      <dl className="mt-5 space-y-3 border-y border-mist-200 py-5">
        <div className="flex items-start justify-between gap-4">
          <dt className="text-sm text-navy-500">Service</dt>
          <dd className="text-right text-sm font-semibold text-navy-900">{request.description}</dd>
        </div>
        {request.kind === "deposit" && (
          <div className="flex items-start justify-between gap-4">
            <dt className="text-sm text-navy-500">Payment type</dt>
            <dd className="text-right text-sm font-semibold text-navy-900">
              Deposit (balance requested separately)
            </dd>
          </div>
        )}
        <div className="flex items-start justify-between gap-4">
          <dt className="text-sm text-navy-500">Amount</dt>
          <dd className="text-right text-2xl font-bold text-navy-900">
            {formatMinor(request.amountMinor, request.currency)}
          </dd>
        </div>
      </dl>

      {error && (
        <p className="mt-4 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
          {error}
        </p>
      )}

      {payable ? (
        <form action={startCheckout} className="mt-6">
          <input type="hidden" name="token" value={params.token} />
          <button type="submit" className="btn-primary w-full px-6 py-3 text-base">
            Pay securely with Paystack
          </button>
        </form>
      ) : (
        <p className="mt-6 rounded-xl border border-mist-200 bg-mist-50 px-3 py-2 text-sm text-navy-600">
          Online payment is temporarily unavailable. Please reply to our message and we will
          arrange it with you directly.
        </p>
      )}

      <p className="mt-4 text-xs leading-relaxed text-navy-400">
        You will be taken to Paystack&apos;s secure checkout to pay by card or M-Pesa. The amount
        is fixed to what was agreed; your payment is verified with Paystack before anything is
        confirmed. This link expires on{" "}
        {request.expiresAt.toLocaleDateString("en-GB", {
          day: "numeric",
          month: "long",
          year: "numeric",
        })}
        .
      </p>
    </Card>
  );
}
