/**
 * Paystack webhook (P5) — POST only, authenticated exclusively by the
 * HMAC-SHA512 signature over the RAW body (this route sits outside the
 * /admin Basic Auth boundary by design).
 *
 * SAFETY CONTRACT:
 *  - fails closed: unconfigured → 503, bad/missing signature → 401;
 *  - the payload is only ever used to learn WHICH reference to verify;
 *    recording happens from Paystack's verify endpoint via the shared
 *    processReference path (same as the customer return page);
 *  - idempotent under replays and duplicate deliveries (UNIQUE-reference
 *    CAS in the repository; email dedupe via the notifications ledger);
 *  - unknown references and unrecognised/malformed events are acknowledged
 *    with 200 and logged by code — they must never 5xx into a retry storm
 *    or write anything;
 *  - verify-endpoint unavailability returns 500 so Paystack retries later.
 */

import { NextResponse } from "next/server";
import { isDbConfigured } from "@/lib/db/client";
import { processReference } from "@/lib/payments/process";
import { paystackConfigured, verifyWebhookSignature } from "@/lib/payments/paystack";
import { sendPaymentConfirmations } from "@/lib/payments/emails";

export const dynamic = "force-dynamic";

export async function POST(req: Request): Promise<NextResponse> {
  if (!paystackConfigured() || !isDbConfigured()) {
    return NextResponse.json({ error: "unconfigured" }, { status: 503 });
  }

  const raw = await req.text();
  const signature = req.headers.get("x-paystack-signature");
  if (!verifyWebhookSignature(raw, signature)) {
    console.error("[paystack] webhook rejected: bad signature");
    return NextResponse.json({ error: "invalid_signature" }, { status: 401 });
  }

  let event: unknown;
  try {
    event = JSON.parse(raw);
  } catch {
    console.error("[paystack] webhook rejected: malformed body");
    return NextResponse.json({ received: true, ignored: "malformed" }, { status: 200 });
  }

  const type =
    typeof (event as { event?: unknown })?.event === "string"
      ? ((event as { event: string }).event)
      : null;
  const reference =
    typeof (event as { data?: { reference?: unknown } })?.data?.reference === "string"
      ? ((event as { data: { reference: string } }).data.reference)
      : null;

  if (type !== "charge.success" || !reference) {
    console.log(`[paystack] webhook ignored event=${type ?? "unknown"}`);
    return NextResponse.json({ received: true, ignored: type ?? "unknown" }, { status: 200 });
  }

  const result = await processReference(reference);

  if (result.kind === "verify_unavailable") {
    // Honest transient failure: Paystack will redeliver.
    return NextResponse.json({ error: "verify_unavailable" }, { status: 500 });
  }

  if (result.kind === "unknown_reference") {
    console.log("[paystack] webhook for unknown reference ignored");
    return NextResponse.json({ received: true, ignored: "unknown_reference" }, { status: 200 });
  }

  if (result.kind === "success") {
    // Ledger-deduped: replays and the racing callback page cannot double-send.
    await sendPaymentConfirmations(result.requestId, {
      live: result.live,
      channel: result.channel,
    });
  }

  return NextResponse.json({ received: true, result: result.kind }, { status: 200 });
}
