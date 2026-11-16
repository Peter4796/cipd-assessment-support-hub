/**
 * Payment requests panel (Paystack P5) — server component rendered inside
 * the lead detail page (behind Basic Auth). Lists every request with its
 * attempts, exposes the /pay link for WhatsApp, and offers create, replace,
 * cancel and email actions. Amounts render from minor units; nothing here
 * ever converts currencies or writes the legacy leads.paid_* fields.
 */

import { CopyField } from "@/components/admin/CopyField";
import { listPaymentsForLead } from "@/lib/db/payments";
import { paymentLinkUrl } from "@/lib/payments/emails";
import { canCancel, canSupersede, effectiveRequestStatus } from "@/lib/payments/operations";
import { paystackConfigured, paystackMode } from "@/lib/payments/paystack";
import { formatMinor, PAYMENT_CURRENCIES, PAYMENT_LINK_TTL_DAYS } from "@/lib/payments/types";
import type { PaymentRequestRow, PaymentTransactionRow } from "@/lib/db/schema";
import {
  cancelPaymentRequestAction,
  createPaymentRequestAction,
  emailPaymentRequestAction,
} from "./actions";

const inputCls =
  "w-full rounded-xl border border-mist-300 bg-white px-3 py-2 text-sm text-navy-900 placeholder:text-navy-400 focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/20";

function fmtDate(d: Date): string {
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}

const STATUS_STYLES: Record<string, string> = {
  pending: "bg-amber-50 text-amber-700 border-amber-200",
  paid: "bg-teal-50 text-teal-700 border-teal-200",
  cancelled: "bg-mist-100 text-navy-500 border-mist-300",
  expired: "bg-mist-100 text-navy-500 border-mist-300",
  refunded: "bg-red-50 text-red-700 border-red-200",
};

function RequestStatusBadge({ status }: { status: string }) {
  return (
    <span
      className={`rounded-full border px-2.5 py-0.5 text-xs font-semibold uppercase ${STATUS_STYLES[status] ?? "bg-mist-100 text-navy-500 border-mist-300"}`}
    >
      {status}
    </span>
  );
}

function TxLine({ tx }: { tx: PaymentTransactionRow }) {
  const mode = tx.live == null ? "" : tx.live ? " · LIVE" : " · TEST";
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-navy-500">
      <span className="font-mono">{tx.reference}</span>
      <span className={tx.status === "success" ? "font-semibold text-teal-700" : tx.status === "mismatch" ? "font-semibold text-red-600" : undefined}>
        {tx.status}
        {mode}
      </span>
      {tx.paymentChannel && <span>{tx.paymentChannel}</span>}
      {tx.status === "mismatch" && tx.gatewayCode && <span>({tx.gatewayCode})</span>}
      {tx.receivedMinor != null && tx.status === "success" && (
        <span>{formatMinor(tx.receivedMinor, tx.currency)} received</span>
      )}
      <span>{fmtDate(tx.createdAt)}</span>
    </li>
  );
}

function RequestCard({
  leadIdValue,
  request,
  transactions,
  now,
}: {
  leadIdValue: string;
  request: PaymentRequestRow;
  transactions: PaymentTransactionRow[];
  now: Date;
}) {
  const status = effectiveRequestStatus(request, now);
  const view = { ...request, status };
  return (
    <div className="rounded-xl border border-mist-200 bg-white p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-mono text-sm font-semibold text-navy-600">{request.id}</span>
          <RequestStatusBadge status={status} />
          <span className="text-xs uppercase text-navy-400">{request.kind}</span>
        </div>
        <p className="text-lg font-bold text-navy-900">
          {formatMinor(request.amountMinor, request.currency)}
        </p>
      </div>
      <p className="mt-1 text-sm text-navy-700">{request.description}</p>
      <p className="mt-1 text-xs text-navy-400">
        Created {fmtDate(request.createdAt)} · expires {fmtDate(request.expiresAt)}
        {request.supersededBy && ` · replaced by ${request.supersededBy}`}
        {request.paidAt && ` · paid ${fmtDate(request.paidAt)}`}
      </p>

      {status === "pending" && (
        <div className="mt-3">
          <CopyField value={paymentLinkUrl(request.token)} label={`Payment link ${request.id}`} />
        </div>
      )}

      {transactions.length > 0 && (
        <ul className="mt-3 space-y-1 border-t border-mist-100 pt-2">
          {transactions.map((tx) => (
            <TxLine key={tx.id} tx={tx} />
          ))}
        </ul>
      )}

      {(status === "pending" || canCancel(view)) && (
        <div className="mt-3 flex flex-wrap gap-2">
          {status === "pending" && (
            <form action={emailPaymentRequestAction}>
              <input type="hidden" name="leadId" value={leadIdValue} />
              <input type="hidden" name="requestId" value={request.id} />
              <button type="submit" className="btn-navy px-4 py-1.5 text-xs">
                Email link to client
              </button>
            </form>
          )}
          {canCancel(view) && (
            <form action={cancelPaymentRequestAction}>
              <input type="hidden" name="leadId" value={leadIdValue} />
              <input type="hidden" name="requestId" value={request.id} />
              <button
                type="submit"
                className="rounded-full border border-mist-300 px-4 py-1.5 text-xs font-semibold text-navy-600 hover:border-red-300 hover:text-red-600"
              >
                Cancel request
              </button>
            </form>
          )}
        </div>
      )}
    </div>
  );
}

export async function PaymentPanel({ leadIdValue }: { leadIdValue: string }) {
  const configured = paystackConfigured();
  const { requests, transactions } = await listPaymentsForLead(leadIdValue);
  const now = new Date();
  const mode = paystackMode();
  const replaceable = requests.find((r) => canSupersede(r) && r.status !== "cancelled");

  return (
    <section className="rounded-2xl border border-mist-200 bg-white p-6 shadow-soft">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold uppercase tracking-wider text-gold-600">
          Payment requests (Paystack)
        </h2>
        {mode === "test" && (
          <span className="rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 text-xs font-semibold uppercase text-amber-700">
            Test mode
          </span>
        )}
      </div>

      {!configured && (
        <p className="mt-3 text-sm text-navy-500">
          Paystack is not configured in this environment. Links cannot be created here.
        </p>
      )}

      <div className="mt-4 space-y-3">
        {requests.length === 0 && configured && (
          <p className="text-sm text-navy-500">
            No payment requests yet. Create one below once the quote is agreed; copy the link
            into WhatsApp or email it from here.
          </p>
        )}
        {requests.map((r) => (
          <RequestCard
            key={r.id}
            leadIdValue={leadIdValue}
            request={r}
            transactions={transactions.filter((t) => t.requestId === r.id)}
            now={now}
          />
        ))}
      </div>

      {configured && (
        <form action={createPaymentRequestAction} className="mt-5 grid gap-3 border-t border-mist-200 pt-4">
          <input type="hidden" name="leadId" value={leadIdValue} />
          <div className="flex flex-wrap gap-3">
            <input
              name="amount"
              inputMode="numeric"
              placeholder="Amount (whole KES)"
              aria-label="Payment amount in whole currency units"
              className={`${inputCls} w-44 flex-none`}
              required
            />
            <select name="currency" defaultValue="KES" aria-label="Payment currency" className={`${inputCls} w-28 flex-none`}>
              {PAYMENT_CURRENCIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
            <select name="kind" defaultValue="full" aria-label="Payment kind" className={`${inputCls} w-36 flex-none`}>
              <option value="full">Full payment</option>
              <option value="deposit">Deposit</option>
            </select>
          </div>
          <input
            name="description"
            maxLength={300}
            placeholder="Service description the client will see, e.g. 3CO04 draft review (6,050 words)"
            aria-label="Service description"
            className={inputCls}
            required
          />
          {replaceable && (
            <label className="flex items-center gap-2 text-xs text-navy-600">
              <input type="checkbox" name="replaces" value={replaceable.id} className="h-4 w-4 rounded border-mist-300" />
              Replace {replaceable.id} (cancels its link so only the new one works)
            </label>
          )}
          <div>
            <button type="submit" className="btn-primary px-5 py-2 text-sm">
              Create payment link
            </button>
          </div>
          <p className="text-xs text-navy-400">
            The link is valid for {PAYMENT_LINK_TTL_DAYS} days and charges exactly this amount;
            the client cannot change it. Payment confirmation is verified with Paystack
            server-side before anything is recorded. The manual &ldquo;Payment received&rdquo;
            field above stays for off-Paystack payments only.
          </p>
        </form>
      )}
    </section>
  );
}
