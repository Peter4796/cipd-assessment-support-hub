/**
 * Payment reporting tests (P5): test money never counts as revenue,
 * deposits and balances each count exactly once, pending is exposure not
 * revenue, mismatches are surfaced, currencies never mix.
 */

import { describe, expect, it } from "vitest";
import { summarisePayments } from "@/lib/payments/reporting";

const NOW = new Date("2026-11-16T12:00:00Z");
const FUTURE = new Date("2026-11-20T12:00:00Z");
const PAST = new Date("2026-11-10T12:00:00Z");

const req = (over: Partial<Parameters<typeof summarisePayments>[0][number]> = {}) => ({
  id: "PR-A",
  status: "pending",
  kind: "full",
  amountMinor: 850000,
  currency: "KES",
  expiresAt: FUTURE,
  ...over,
});

const tx = (over: Partial<Parameters<typeof summarisePayments>[1][number]> = {}) => ({
  requestId: "PR-A",
  status: "success",
  amountMinor: 850000,
  receivedMinor: 850000,
  currency: "KES",
  live: true,
  ...over,
});

describe("summarisePayments", () => {
  it("TEST successes are tallied separately and never join revenue", () => {
    const s = summarisePayments(
      [req({ status: "paid" })],
      [tx({ live: false })],
      NOW
    );
    expect(s.revenueCount).toBe(0);
    expect(s.revenueMinor.size).toBe(0);
    expect(s.testCount).toBe(1);
    expect(s.testMinor.get("KES")).toBe(850000);
  });

  it("an unverified-mode success (live=null) conservatively stays out of revenue", () => {
    const s = summarisePayments([], [tx({ live: null })], NOW);
    expect(s.revenueCount).toBe(0);
    expect(s.testCount).toBe(1);
  });

  it("deposit + balance: two requests, two live charges, each counted once", () => {
    const s = summarisePayments(
      [
        req({ id: "PR-DEP", status: "paid", kind: "deposit", amountMinor: 300000 }),
        req({ id: "PR-BAL", status: "paid", kind: "full", amountMinor: 550000 }),
      ],
      [
        tx({ requestId: "PR-DEP", amountMinor: 300000, receivedMinor: 300000 }),
        tx({ requestId: "PR-BAL", amountMinor: 550000, receivedMinor: 550000 }),
      ],
      NOW
    );
    expect(s.revenueCount).toBe(2);
    expect(s.revenueMinor.get("KES")).toBe(850000); // 3000 + 5500 KES, once each
    expect(s.pendingCount).toBe(0);
  });

  it("pending is exposure, not revenue; expired pending drops out", () => {
    const s = summarisePayments(
      [req(), req({ id: "PR-OLD", expiresAt: PAST })],
      [],
      NOW
    );
    expect(s.pendingCount).toBe(1);
    expect(s.pendingMinor.get("KES")).toBe(850000);
    expect(s.revenueCount).toBe(0);
  });

  it("failed/abandoned/initialized attempts contribute nothing; mismatches are counted", () => {
    const s = summarisePayments(
      [req()],
      [
        tx({ status: "failed" }),
        tx({ status: "abandoned" }),
        tx({ status: "initialized" }),
        tx({ status: "mismatch" }),
      ],
      NOW
    );
    expect(s.revenueCount).toBe(0);
    expect(s.testCount).toBe(0);
    expect(s.mismatchCount).toBe(1);
  });

  it("currencies accumulate separately, never converted or merged", () => {
    const s = summarisePayments(
      [],
      [tx(), tx({ requestId: "PR-B", currency: "USD", amountMinor: 9000, receivedMinor: 9000 })],
      NOW
    );
    expect(s.revenueMinor.get("KES")).toBe(850000);
    expect(s.revenueMinor.get("USD")).toBe(9000);
    expect(s.revenueMinor.size).toBe(2);
  });

  it("verified received amount wins over the initialized amount", () => {
    const s = summarisePayments([], [tx({ receivedMinor: 850001 })], NOW);
    expect(s.revenueMinor.get("KES")).toBe(850001);
  });
});
