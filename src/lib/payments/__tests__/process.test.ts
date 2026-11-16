/**
 * Shared processing tests (P5): the verify-first trust model. The webhook
 * payload/redirect only ever names a reference; what gets recorded comes
 * from the (mocked) verify endpoint, with mismatches quarantined and
 * replays left to the repository CAS.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db/payments", () => ({
  getTransactionByReference: vi.fn(),
  applyVerifiedSuccess: vi.fn(async () => ({ applied: true, requestId: "PR-TEST01" })),
  recordTransactionOutcome: vi.fn(async () => undefined),
}));
vi.mock("@/lib/payments/paystack", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  verifyTransaction: vi.fn(),
}));

import { processReference } from "@/lib/payments/process";
import {
  applyVerifiedSuccess,
  getTransactionByReference,
  recordTransactionOutcome,
} from "@/lib/db/payments";
import { verifyTransaction } from "@/lib/payments/paystack";

const REQUEST = { id: "PR-TEST01", amountMinor: 850000, currency: "KES" };
const TX = { reference: "CGP-REF1", status: "initialized" };

function verified(over: Partial<Record<string, unknown>> = {}) {
  return {
    ok: true as const,
    tx: {
      status: "success",
      reference: "CGP-REF1",
      amountMinor: 850000,
      currency: "KES",
      domain: "test",
      channel: "card",
      paystackId: "409",
      paidAt: new Date("2026-11-16T10:00:00Z"),
      ...over,
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getTransactionByReference).mockResolvedValue({
    transaction: TX,
    request: REQUEST,
  } as never);
  vi.mocked(applyVerifiedSuccess).mockResolvedValue({ applied: true, requestId: "PR-TEST01" });
});

describe("processReference", () => {
  it("unknown reference: nothing verified, nothing written", async () => {
    vi.mocked(getTransactionByReference).mockResolvedValue(null);
    expect(await processReference("CGP-NOPE")).toEqual({ kind: "unknown_reference" });
    expect(verifyTransaction).not.toHaveBeenCalled();
    expect(applyVerifiedSuccess).not.toHaveBeenCalled();
  });

  it("verified success: applied once with Paystack's own domain/channel/amount", async () => {
    vi.mocked(verifyTransaction).mockResolvedValue(verified());
    const res = await processReference("CGP-REF1");
    expect(res).toEqual({
      kind: "success",
      applied: true,
      requestId: "PR-TEST01",
      live: false,
      channel: "card",
    });
    expect(applyVerifiedSuccess).toHaveBeenCalledWith(
      expect.objectContaining({
        reference: "CGP-REF1",
        receivedMinor: 850000,
        live: false,
        channel: "card",
        paystackId: "409",
      })
    );
  });

  it("live domain maps to live=true", async () => {
    vi.mocked(verifyTransaction).mockResolvedValue(verified({ domain: "live" }));
    const res = await processReference("CGP-REF1");
    expect(res).toMatchObject({ kind: "success", live: true });
    expect(applyVerifiedSuccess).toHaveBeenCalledWith(expect.objectContaining({ live: true }));
  });

  it("replay: CAS consumed, reported applied=false, never errors", async () => {
    vi.mocked(verifyTransaction).mockResolvedValue(verified());
    vi.mocked(applyVerifiedSuccess).mockResolvedValue({ applied: false, requestId: "PR-TEST01" });
    expect(await processReference("CGP-REF1")).toMatchObject({ kind: "success", applied: false });
  });

  it("amount mismatch: quarantined, request never paid", async () => {
    vi.mocked(verifyTransaction).mockResolvedValue(verified({ amountMinor: 100 }));
    expect(await processReference("CGP-REF1")).toEqual({
      kind: "mismatch",
      code: "amount_mismatch",
    });
    expect(recordTransactionOutcome).toHaveBeenCalledWith("CGP-REF1", "mismatch", "amount_mismatch");
    expect(applyVerifiedSuccess).not.toHaveBeenCalled();
  });

  it("currency mismatch: quarantined even when the number matches", async () => {
    vi.mocked(verifyTransaction).mockResolvedValue(verified({ currency: "USD" }));
    expect(await processReference("CGP-REF1")).toEqual({
      kind: "mismatch",
      code: "currency_mismatch",
    });
    expect(applyVerifiedSuccess).not.toHaveBeenCalled();
  });

  it("failed and abandoned charges persist their terminal status only", async () => {
    vi.mocked(verifyTransaction).mockResolvedValue(verified({ status: "failed", amountMinor: 0 }));
    expect(await processReference("CGP-REF1")).toEqual({
      kind: "not_success",
      code: "charge_failed",
    });
    expect(recordTransactionOutcome).toHaveBeenCalledWith("CGP-REF1", "failed", "charge_failed");

    vi.mocked(verifyTransaction).mockResolvedValue(verified({ status: "abandoned", amountMinor: 0 }));
    expect(await processReference("CGP-REF1")).toEqual({
      kind: "not_success",
      code: "charge_abandoned",
    });
    expect(applyVerifiedSuccess).not.toHaveBeenCalled();
  });

  it("verify endpoint down: transient, nothing recorded", async () => {
    vi.mocked(verifyTransaction).mockResolvedValue({ ok: false, error: "verify_failed" });
    expect(await processReference("CGP-REF1")).toEqual({ kind: "verify_unavailable" });
    expect(applyVerifiedSuccess).not.toHaveBeenCalled();
    expect(recordTransactionOutcome).not.toHaveBeenCalled();
  });
});
