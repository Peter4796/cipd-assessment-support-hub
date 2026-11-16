/**
 * Paystack client tests (P5): key-mode gating (live refused without the
 * explicit approval switch), initialization success/failure mapping,
 * verification field mapping, and the webhook signature contract
 * (HMAC-SHA512 over RAW bytes, constant-time, fail-closed).
 */

import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  initializeTransaction,
  paystackConfigured,
  paystackMode,
  verifyTransaction,
  verifyWebhookSignature,
} from "@/lib/payments/paystack";

const TEST_KEY = "sk_test_abcdef123456";

beforeEach(() => {
  process.env.PAYSTACK_SECRET_KEY = TEST_KEY;
  delete process.env.PAYSTACK_LIVE_APPROVED;
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.PAYSTACK_SECRET_KEY;
  delete process.env.PAYSTACK_LIVE_APPROVED;
});

describe("key-mode gating", () => {
  it("test key: configured, mode test", () => {
    expect(paystackConfigured()).toBe(true);
    expect(paystackMode()).toBe("test");
  });

  it("no key or unrecognised prefix: unconfigured, operations fail closed", async () => {
    delete process.env.PAYSTACK_SECRET_KEY;
    expect(paystackConfigured()).toBe(false);
    expect(paystackMode()).toBeNull();
    process.env.PAYSTACK_SECRET_KEY = "pk_test_not_a_secret";
    expect(paystackConfigured()).toBe(false);
    const init = await initializeTransaction({
      email: "c@example.com",
      amountMinor: 100,
      currency: "KES",
      reference: "CGP-X",
      callbackUrl: "https://www.cipdguidance.com/pay/t/complete",
    });
    expect(init).toEqual({ ok: false, error: "unconfigured" });
  });

  it("LIVE key is refused unless PAYSTACK_LIVE_APPROVED=true (dormant-safe deploy)", () => {
    process.env.PAYSTACK_SECRET_KEY = "sk_live_abcdef123456";
    expect(paystackConfigured()).toBe(false);
    expect(paystackMode()).toBeNull();
    process.env.PAYSTACK_LIVE_APPROVED = "true";
    expect(paystackConfigured()).toBe(true);
    expect(paystackMode()).toBe("live");
  });
});

describe("initializeTransaction", () => {
  it("sends minor units + reference and maps the authorization URL", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          status: true,
          data: { authorization_url: "https://checkout.paystack.com/abc", access_code: "abc" },
        }),
        { status: 200 }
      )
    );
    vi.stubGlobal("fetch", fetchMock);

    const res = await initializeTransaction({
      email: "client@example.com",
      amountMinor: 850000,
      currency: "KES",
      reference: "CGP-REF1",
      callbackUrl: "https://www.cipdguidance.com/pay/tok/complete",
    });
    expect(res).toEqual({
      ok: true,
      authorizationUrl: "https://checkout.paystack.com/abc",
      accessCode: "abc",
    });

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.paystack.co/transaction/initialize");
    const body = JSON.parse(String(init.body));
    expect(body).toEqual({
      email: "client@example.com",
      amount: 850000,
      currency: "KES",
      reference: "CGP-REF1",
      callback_url: "https://www.cipdguidance.com/pay/tok/complete",
    });
    expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${TEST_KEY}`);
  });

  it("maps HTTP errors, API status:false and network failures to init_failed", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 400 })));
    expect(
      (await initializeTransaction({
        email: "c@e.com",
        amountMinor: 1,
        currency: "KES",
        reference: "r",
        callbackUrl: "https://x/c",
      })).ok
    ).toBe(false);

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ status: false }), { status: 200 }))
    );
    expect(
      (await initializeTransaction({
        email: "c@e.com",
        amountMinor: 1,
        currency: "KES",
        reference: "r",
        callbackUrl: "https://x/c",
      })).ok
    ).toBe(false);

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("network");
      })
    );
    const res = await initializeTransaction({
      email: "c@e.com",
      amountMinor: 1,
      currency: "KES",
      reference: "r",
      callbackUrl: "https://x/c",
    });
    expect(res).toEqual({ ok: false, error: "init_failed" });
  });
});

describe("verifyTransaction", () => {
  it("maps the verified subset including domain (test/live) and paid_at", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            status: true,
            data: {
              status: "success",
              reference: "CGP-REF1",
              amount: 850000,
              currency: "KES",
              domain: "test",
              channel: "mobile_money",
              id: 4099260516,
              paid_at: "2026-11-16T10:00:00.000Z",
            },
          }),
          { status: 200 }
        )
      )
    );
    const res = await verifyTransaction("CGP-REF1");
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.tx).toEqual({
      status: "success",
      reference: "CGP-REF1",
      amountMinor: 850000,
      currency: "KES",
      domain: "test",
      channel: "mobile_money",
      paystackId: "4099260516",
      paidAt: new Date("2026-11-16T10:00:00.000Z"),
    });
  });

  it("distinguishes unknown references from transport failures", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 404 })));
    expect(await verifyTransaction("CGP-NOPE")).toEqual({ ok: false, error: "not_found" });

    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 500 })));
    expect(await verifyTransaction("CGP-REF1")).toEqual({ ok: false, error: "verify_failed" });
  });
});

describe("verifyWebhookSignature", () => {
  const body = JSON.stringify({ event: "charge.success", data: { reference: "CGP-REF1" } });
  const sign = (payload: string, key: string) =>
    createHmac("sha512", key).update(payload, "utf8").digest("hex");

  it("accepts the correct HMAC-SHA512 hex signature of the raw body", () => {
    expect(verifyWebhookSignature(body, sign(body, TEST_KEY), TEST_KEY)).toBe(true);
  });

  it("rejects a signature made with a different key", () => {
    expect(verifyWebhookSignature(body, sign(body, "sk_test_other"), TEST_KEY)).toBe(false);
  });

  it("rejects when the bytes differ from what was signed (re-serialization trap)", () => {
    const sig = sign(body, TEST_KEY);
    // Same JSON value, different bytes (trailing space): must fail — the
    // contract is over RAW bytes, not the parsed value.
    expect(verifyWebhookSignature(`${body} `, sig, TEST_KEY)).toBe(false);
    const tampered = body.replace("CGP-REF1", "CGP-EVIL");
    expect(verifyWebhookSignature(tampered, sig, TEST_KEY)).toBe(false);
  });

  it("fails closed on missing/malformed signatures and missing secret", () => {
    expect(verifyWebhookSignature(body, null, TEST_KEY)).toBe(false);
    expect(verifyWebhookSignature(body, "", TEST_KEY)).toBe(false);
    expect(verifyWebhookSignature(body, "zzzz-not-hex", TEST_KEY)).toBe(false);
    expect(verifyWebhookSignature(body, "deadbeef", TEST_KEY)).toBe(false); // wrong length
    expect(verifyWebhookSignature(body, sign(body, TEST_KEY), null)).toBe(false);
  });
});
