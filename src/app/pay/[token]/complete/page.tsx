/**
 * Payment return page (P5) — where Paystack sends the customer back. The
 * redirect proves NOTHING: the reference in the query is only a hint for
 * which transaction to verify server-side through the same shared
 * processReference path as the webhook (so localhost dev, webhook delays
 * and replays all converge on identical state). Renders the honest
 * verified outcome, never an assumed one.
 */

import Link from "next/link";
import { notFound } from "next/navigation";
import { isDbConfigured } from "@/lib/db/client";
import { getRequestByToken, getTransactionByReference } from "@/lib/db/payments";
import { sendPaymentConfirmations } from "@/lib/payments/emails";
import { processReference, type ProcessResult } from "@/lib/payments/process";
import { formatMinor } from "@/lib/payments/types";

export const dynamic = "force-dynamic";

function Card({ tone, title, children }: { tone: "ok" | "warn" | "info"; title: string; children: React.ReactNode }) {
  const toneCls =
    tone === "ok"
      ? "border-teal-200 bg-teal-50"
      : tone === "warn"
        ? "border-amber-200 bg-amber-50"
        : "border-mist-200 bg-white";
  return (
    <div className={`rounded-3xl border p-7 shadow-soft ${toneCls}`}>
      <h1 className="text-xl font-bold text-navy-900">{title}</h1>
      {children}
    </div>
  );
}

export default async function PayCompletePage({
  params,
  searchParams,
}: {
  params: { token: string };
  searchParams: { reference?: string; trxref?: string };
}) {
  if (!isDbConfigured()) notFound();
  const found = await getRequestByToken(params.token);
  if (!found) notFound();
  const { request } = found;
  const amount = formatMinor(request.amountMinor, request.currency);

  // Verify the referenced attempt — only if it belongs to THIS request.
  const refParam = searchParams.reference ?? searchParams.trxref;
  let result: ProcessResult | null = null;
  if (typeof refParam === "string" && /^[A-Za-z0-9=.\-]{6,64}$/.test(refParam)) {
    const tx = await getTransactionByReference(refParam);
    if (tx && tx.request.id === request.id) {
      result = await processReference(refParam);
      if (result.kind === "success") {
        await sendPaymentConfirmations(request.id, {
          live: result.live,
          channel: result.channel,
        });
      }
    }
  }

  const paid = result?.kind === "success" || request.status === "paid";

  if (paid) {
    return (
      <Card tone="ok" title="Payment confirmed, thank you">
        <p className="mt-3 text-sm leading-relaxed text-navy-700">
          Your payment of <strong>{amount}</strong> for {request.description} is confirmed
          (reference {request.id}). A receipt is on its way to your email, and we will follow up
          on the next steps shortly.
        </p>
      </Card>
    );
  }

  if (result?.kind === "mismatch") {
    return (
      <Card tone="warn" title="Payment received, under review">
        <p className="mt-3 text-sm leading-relaxed text-navy-700">
          We received a payment, but it needs a quick manual check before we can confirm it.
          No action is needed from you; we will be in touch shortly.
        </p>
      </Card>
    );
  }

  if (result?.kind === "not_success" && result.code !== "charge_pending") {
    return (
      <Card tone="warn" title="Payment not completed">
        <p className="mt-3 text-sm leading-relaxed text-navy-700">
          The payment did not go through, and you have not been charged for it. You can try
          again whenever you are ready.
        </p>
        <Link
          href={`/pay/${params.token}`}
          className="btn-primary mt-5 inline-block px-6 py-2.5 text-sm"
        >
          Try again
        </Link>
      </Card>
    );
  }

  // Pending, verify temporarily unavailable, or arrived without a usable
  // reference: honest in-between state. The webhook will settle it.
  return (
    <Card tone="info" title="Confirming your payment">
      <p className="mt-3 text-sm leading-relaxed text-navy-700">
        We are confirming your payment with Paystack. This usually takes a moment. You will
        receive an email receipt as soon as it is confirmed; you can also refresh this page.
      </p>
      <Link
        href={`/pay/${params.token}/complete${refParam ? `?reference=${encodeURIComponent(refParam)}` : ""}`}
        className="btn-navy mt-5 inline-block px-6 py-2.5 text-sm"
      >
        Refresh status
      </Link>
    </Card>
  );
}
