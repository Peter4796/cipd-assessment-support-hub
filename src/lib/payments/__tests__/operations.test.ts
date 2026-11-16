/**
 * Pure payment lifecycle tests (P5) — the whole decision contract with
 * frozen clocks: request states, immutability of paid requests, and the
 * verified-charge outcome matrix (amount/currency mismatches, non-success).
 */

import { describe, expect, it } from "vitest";
import {
  canCancel,
  canInitialize,
  canSupersede,
  effectiveRequestStatus,
  newPaymentRequestId,
  newPaymentToken,
  newTransactionReference,
  planVerifiedOutcome,
} from "@/lib/payments/operations";

const NOW = new Date("2026-11-16T12:00:00Z");
const FUTURE = new Date("2026-11-20T12:00:00Z");
const PAST = new Date("2026-11-10T12:00:00Z");

describe("identifiers", () => {
  it("mints well-formed, high-entropy identifiers", () => {
    expect(newPaymentRequestId()).toMatch(/^PR-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6}$/);
    expect(newTransactionReference()).toMatch(/^CGP-[0-9A-F]{24}$/);
    const token = newPaymentToken();
    expect(token).toMatch(/^[A-Za-z0-9_-]{32}$/); // 24 bytes base64url
    expect(newPaymentToken()).not.toBe(token);
  });
});

describe("effectiveRequestStatus / canInitialize", () => {
  it("a pending request before expiry is payable", () => {
    const row = { status: "pending", expiresAt: FUTURE };
    expect(effectiveRequestStatus(row, NOW)).toBe("pending");
    expect(canInitialize(row, NOW)).toBe(true);
  });

  it("a pending request past expiry reads expired and refuses checkout", () => {
    const row = { status: "pending", expiresAt: PAST };
    expect(effectiveRequestStatus(row, NOW)).toBe("expired");
    expect(canInitialize(row, NOW)).toBe(false);
  });

  it("paid/cancelled/expired/refunded never re-open for checkout", () => {
    for (const status of ["paid", "cancelled", "expired", "refunded"]) {
      expect(canInitialize({ status, expiresAt: FUTURE }, NOW)).toBe(false);
    }
  });
});

describe("cancel / supersede guards", () => {
  it("unpaid, unreplaced requests can be cancelled and replaced", () => {
    const row = { status: "pending", supersededBy: null };
    expect(canCancel(row)).toBe(true);
    expect(canSupersede(row)).toBe(true);
  });

  it("a paid request is immutable", () => {
    const row = { status: "paid", supersededBy: null };
    expect(canCancel(row)).toBe(false);
    expect(canSupersede(row)).toBe(false);
  });

  it("an already-replaced request cannot be acted on again", () => {
    const row = { status: "cancelled", supersededBy: "PR-NEW123" };
    expect(canCancel(row)).toBe(false);
    expect(canSupersede(row)).toBe(false);
  });

  it("a cancelled (unreplaced) request can still be replaced, not cancelled", () => {
    const row = { status: "cancelled", supersededBy: null };
    expect(canCancel(row)).toBe(false);
    expect(canSupersede(row)).toBe(true);
  });
});

describe("planVerifiedOutcome — Paystack's verified record vs the request", () => {
  const request = { amountMinor: 850000, currency: "KES" };

  it("exact amount and currency match is the only success", () => {
    expect(
      planVerifiedOutcome(request, { status: "success", amountMinor: 850000, currency: "KES" })
    ).toEqual({ kind: "success" });
  });

  it("an incorrect amount is a mismatch, never revenue", () => {
    expect(
      planVerifiedOutcome(request, { status: "success", amountMinor: 850001, currency: "KES" })
    ).toEqual({ kind: "mismatch", code: "amount_mismatch" });
    expect(
      planVerifiedOutcome(request, { status: "success", amountMinor: 8500, currency: "KES" })
    ).toEqual({ kind: "mismatch", code: "amount_mismatch" });
  });

  it("an incorrect currency is a mismatch even when the number matches", () => {
    expect(
      planVerifiedOutcome(request, { status: "success", amountMinor: 850000, currency: "USD" })
    ).toEqual({ kind: "mismatch", code: "currency_mismatch" });
  });

  it("currency comparison is case-insensitive, never converted", () => {
    expect(
      planVerifiedOutcome(request, { status: "success", amountMinor: 850000, currency: "kes" })
    ).toEqual({ kind: "success" });
  });

  it("failed and abandoned charges are not successes and skip mismatch checks", () => {
    expect(
      planVerifiedOutcome(request, { status: "failed", amountMinor: 0, currency: "KES" })
    ).toEqual({ kind: "not_success", code: "charge_failed" });
    expect(
      planVerifiedOutcome(request, { status: "abandoned", amountMinor: 0, currency: "" })
    ).toEqual({ kind: "not_success", code: "charge_abandoned" });
  });

  it("unknown charge states are conservatively pending", () => {
    expect(
      planVerifiedOutcome(request, { status: "ongoing", amountMinor: 850000, currency: "KES" })
    ).toEqual({ kind: "not_success", code: "charge_pending" });
  });
});
