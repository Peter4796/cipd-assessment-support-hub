/**
 * Paystack API client (P5) — thin fetch wrapper in the style of
 * src/lib/email/resend.ts: no SDK dependency, typed subset of the response,
 * machine error codes only. Nothing outside src/lib/payments talks to
 * Paystack directly.
 *
 * KEY HANDLING:
 *  - PAYSTACK_SECRET_KEY is server-only; it is never logged, echoed in
 *    errors, or referenced from client code.
 *  - DORMANT-SAFE DEPLOYMENT (approved §12): a live key (sk_live_…) is
 *    REFUSED unless PAYSTACK_LIVE_APPROVED="true" is also set, so shipping
 *    this code can never silently start charging real cards. Until Paystack
 *    approves the account, only sk_test_ keys exist anyway.
 *  - Webhook authenticity: x-paystack-signature is hex HMAC-SHA512 of the
 *    RAW request body keyed with the secret key, compared constant-time.
 */

import { createHmac, timingSafeEqual } from "node:crypto";

const PAYSTACK_API = "https://api.paystack.co";

export type PaystackMode = "test" | "live";

/** The usable secret key, or null when unconfigured or live-but-unapproved. */
function activeSecretKey(): string | null {
  const key = process.env.PAYSTACK_SECRET_KEY?.trim();
  if (!key) return null;
  if (key.startsWith("sk_test_")) return key;
  if (key.startsWith("sk_live_")) {
    if (process.env.PAYSTACK_LIVE_APPROVED === "true") return key;
    // Deliberately treated as unconfigured: live collection requires the
    // explicit second switch. Logged once per instance, code only.
    if (!liveRefusalLogged) {
      liveRefusalLogged = true;
      console.error("[paystack] live key present without PAYSTACK_LIVE_APPROVED — payments disabled");
    }
    return null;
  }
  return null; // unrecognised prefix: fail closed
}
let liveRefusalLogged = false;

export function paystackConfigured(): boolean {
  return activeSecretKey() !== null;
}

export function paystackMode(): PaystackMode | null {
  const key = activeSecretKey();
  if (!key) return null;
  return key.startsWith("sk_live_") ? "live" : "test";
}

// ─── Transaction initialization ───

export type InitializeResult =
  | { ok: true; authorizationUrl: string; accessCode: string }
  | { ok: false; error: "unconfigured" | "init_failed" };

export async function initializeTransaction(params: {
  email: string;
  amountMinor: number;
  currency: string;
  reference: string;
  callbackUrl: string;
}): Promise<InitializeResult> {
  const key = activeSecretKey();
  if (!key) return { ok: false, error: "unconfigured" };

  try {
    const res = await fetch(`${PAYSTACK_API}/transaction/initialize`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
      },
      cache: "no-store",
      body: JSON.stringify({
        email: params.email,
        amount: params.amountMinor,
        currency: params.currency,
        reference: params.reference,
        callback_url: params.callbackUrl,
      }),
    });
    if (!res.ok) {
      console.error(`[paystack] initialize failed status=${res.status}`);
      return { ok: false, error: "init_failed" };
    }
    const json = (await res.json()) as {
      status?: boolean;
      data?: { authorization_url?: string; access_code?: string };
    };
    const url = json.data?.authorization_url;
    const code = json.data?.access_code;
    if (!json.status || !url || !code) return { ok: false, error: "init_failed" };
    return { ok: true, authorizationUrl: url, accessCode: code };
  } catch {
    console.error("[paystack] initialize request error");
    return { ok: false, error: "init_failed" };
  }
}

// ─── Transaction verification (the only source of payment truth) ───

export type VerifiedTransaction = {
  status: string; // "success" | "failed" | "abandoned" | others
  reference: string;
  amountMinor: number;
  currency: string;
  /** Paystack's environment for the charge: "test" | "live". */
  domain: string;
  channel: string | null;
  paystackId: string | null;
  paidAt: Date | null;
};

export type VerifyResult =
  | { ok: true; tx: VerifiedTransaction }
  | { ok: false; error: "unconfigured" | "verify_failed" | "not_found" };

export async function verifyTransaction(reference: string): Promise<VerifyResult> {
  const key = activeSecretKey();
  if (!key) return { ok: false, error: "unconfigured" };

  try {
    const res = await fetch(
      `${PAYSTACK_API}/transaction/verify/${encodeURIComponent(reference)}`,
      {
        headers: { Authorization: `Bearer ${key}` },
        cache: "no-store",
      }
    );
    if (res.status === 404) return { ok: false, error: "not_found" };
    if (!res.ok) {
      console.error(`[paystack] verify failed status=${res.status}`);
      return { ok: false, error: "verify_failed" };
    }
    const json = (await res.json()) as {
      status?: boolean;
      data?: {
        status?: string;
        reference?: string;
        amount?: number;
        currency?: string;
        domain?: string;
        channel?: string;
        id?: number;
        paid_at?: string | null;
      };
    };
    const d = json.data;
    if (!json.status || !d?.reference || typeof d.amount !== "number" || !d.currency) {
      return { ok: false, error: "verify_failed" };
    }
    return {
      ok: true,
      tx: {
        status: d.status ?? "unknown",
        reference: d.reference,
        amountMinor: d.amount,
        currency: d.currency,
        domain: d.domain ?? "test",
        channel: d.channel ?? null,
        paystackId: d.id != null ? String(d.id) : null,
        paidAt: d.paid_at ? new Date(d.paid_at) : null,
      },
    };
  } catch {
    console.error("[paystack] verify request error");
    return { ok: false, error: "verify_failed" };
  }
}

// ─── Webhook signature ───

/**
 * Constant-time check of x-paystack-signature over the RAW body bytes.
 * Exposed with an injectable secret for tests; production callers use the
 * active key. Returns false (never throws) on any malformed input.
 */
export function verifyWebhookSignature(
  rawBody: string,
  signature: string | null | undefined,
  secret: string | null = activeSecretKey()
): boolean {
  if (!secret || !signature) return false;
  try {
    const expected = createHmac("sha512", secret).update(rawBody, "utf8").digest();
    const provided = Buffer.from(signature, "hex");
    if (provided.length !== expected.length) return false;
    return timingSafeEqual(provided, expected);
  } catch {
    return false;
  }
}
