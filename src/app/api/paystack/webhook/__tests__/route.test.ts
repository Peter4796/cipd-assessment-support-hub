/**
 * Webhook route tests (P5): signature-gated, fails closed, idempotent under
 * duplicate deliveries, acknowledges junk without writing, and 500s only on
 * transient verify unavailability (so Paystack redelivers).
 */

import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db/client", () => ({ isDbConfigured: vi.fn(() => true) }));
vi.mock("@/lib/payments/process", () => ({ processReference: vi.fn() }));
vi.mock("@/lib/payments/emails", () => ({ sendPaymentConfirmations: vi.fn(async () => undefined) }));

import { POST } from "@/app/api/paystack/webhook/route";
import { isDbConfigured } from "@/lib/db/client";
import { processReference } from "@/lib/payments/process";
import { sendPaymentConfirmations } from "@/lib/payments/emails";

const KEY = "sk_test_webhook_key";

function signed(body: string, key = KEY): Request {
  const sig = createHmac("sha512", key).update(body, "utf8").digest("hex");
  return new Request("http://test/api/paystack/webhook", {
    method: "POST",
    headers: { "x-paystack-signature": sig, "content-type": "application/json" },
    body,
  });
}

const SUCCESS_EVENT = JSON.stringify({
  event: "charge.success",
  data: { reference: "CGP-REF1", amount: 850000 },
});

beforeEach(() => {
  vi.clearAllMocks();
  process.env.PAYSTACK_SECRET_KEY = KEY;
  vi.mocked(isDbConfigured).mockReturnValue(true);
  vi.mocked(processReference).mockResolvedValue({
    kind: "success",
    applied: true,
    requestId: "PR-TEST01",
    live: false,
    channel: "card",
  });
});

afterEach(() => {
  delete process.env.PAYSTACK_SECRET_KEY;
});

describe("auth — fails closed", () => {
  it("503 when Paystack or the database is unconfigured", async () => {
    delete process.env.PAYSTACK_SECRET_KEY;
    expect((await POST(signed(SUCCESS_EVENT))).status).toBe(503);
    process.env.PAYSTACK_SECRET_KEY = KEY;
    vi.mocked(isDbConfigured).mockReturnValue(false);
    expect((await POST(signed(SUCCESS_EVENT))).status).toBe(503);
  });

  it("401 on a missing signature; nothing processed", async () => {
    const res = await POST(
      new Request("http://test/api/paystack/webhook", { method: "POST", body: SUCCESS_EVENT })
    );
    expect(res.status).toBe(401);
    expect(processReference).not.toHaveBeenCalled();
  });

  it("401 on a signature from the wrong key (invalid signature test)", async () => {
    const res = await POST(signed(SUCCESS_EVENT, "sk_test_wrong_key"));
    expect(res.status).toBe(401);
    expect(processReference).not.toHaveBeenCalled();
  });

  it("401 when the body was tampered after signing", async () => {
    const good = signed(SUCCESS_EVENT);
    const tampered = new Request("http://test/api/paystack/webhook", {
      method: "POST",
      headers: { "x-paystack-signature": good.headers.get("x-paystack-signature")! },
      body: SUCCESS_EVENT.replace("CGP-REF1", "CGP-EVIL"),
    });
    expect((await POST(tampered)).status).toBe(401);
  });
});

describe("event handling", () => {
  it("charge.success: verifies via the shared path and confirms with charge mode", async () => {
    const res = await POST(signed(SUCCESS_EVENT));
    expect(res.status).toBe(200);
    expect(processReference).toHaveBeenCalledWith("CGP-REF1");
    expect(sendPaymentConfirmations).toHaveBeenCalledWith("PR-TEST01", {
      live: false,
      channel: "card",
    });
  });

  it("duplicate delivery: replay is acknowledged 200, emails stay ledger-deduped", async () => {
    vi.mocked(processReference).mockResolvedValue({
      kind: "success",
      applied: false,
      requestId: "PR-TEST01",
      live: false,
      channel: "card",
    });
    const res = await POST(signed(SUCCESS_EVENT));
    expect(res.status).toBe(200);
    // Confirmations may be invoked; the notifications ledger guarantees
    // at-most-once sending, so the route does not special-case replays.
    expect(sendPaymentConfirmations).toHaveBeenCalled();
  });

  it("other events are acknowledged and never processed", async () => {
    const res = await POST(
      signed(JSON.stringify({ event: "transfer.success", data: { reference: "CGP-REF1" } }))
    );
    expect(res.status).toBe(200);
    expect(processReference).not.toHaveBeenCalled();
  });

  it("malformed and structurally alien bodies are acknowledged without writes", async () => {
    expect((await POST(signed("not json {"))).status).toBe(200);
    expect((await POST(signed(JSON.stringify({ hello: 1 })))).status).toBe(200);
    expect(processReference).not.toHaveBeenCalled();
  });

  it("unknown reference: acknowledged, no retry storm", async () => {
    vi.mocked(processReference).mockResolvedValue({ kind: "unknown_reference" });
    expect((await POST(signed(SUCCESS_EVENT))).status).toBe(200);
    expect(sendPaymentConfirmations).not.toHaveBeenCalled();
  });

  it("mismatched charge: acknowledged, never confirmed to anyone", async () => {
    vi.mocked(processReference).mockResolvedValue({ kind: "mismatch", code: "amount_mismatch" });
    expect((await POST(signed(SUCCESS_EVENT))).status).toBe(200);
    expect(sendPaymentConfirmations).not.toHaveBeenCalled();
  });

  it("verify unavailable: 500 so Paystack redelivers later", async () => {
    vi.mocked(processReference).mockResolvedValue({ kind: "verify_unavailable" });
    expect((await POST(signed(SUCCESS_EVENT))).status).toBe(500);
    expect(sendPaymentConfirmations).not.toHaveBeenCalled();
  });
});
