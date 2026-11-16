/**
 * Payment-request action tests (P5). Route-level authorization is the
 * /admin Basic Auth middleware (fails closed; verified live) — these tests
 * pin the second layer: the actions themselves refuse unconfigured
 * environments, malformed input, cross-lead tampering and ineligible
 * replacement targets, and convert major-unit input to minor units exactly.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/db/client", () => ({ isDbConfigured: vi.fn(() => true) }));
vi.mock("@/lib/db/leads", () => ({
  addLeadNote: vi.fn(async () => undefined),
  getLeadDetail: vi.fn(async () => ({ lead: { id: "CG-AAAAAA" } })),
  savePayment: vi.fn(),
  saveQuote: vi.fn(),
  updateLeadStatus: vi.fn(),
}));
vi.mock("@/lib/admin/quote", () => ({ recommendQuoteForLead: vi.fn(() => ({ mid: 100 })) }));
vi.mock("@/lib/db/payments", () => ({
  cancelPaymentRequest: vi.fn(async () => undefined),
  createPaymentRequest: vi.fn(async () => ({ id: "PR-NEW111" })),
  getRequestById: vi.fn(),
  replacePaymentRequest: vi.fn(async () => ({ id: "PR-NEW222" })),
}));
vi.mock("@/lib/payments/emails", () => ({
  sendPaymentRequestEmail: vi.fn(async () => ({ ok: true, id: "prov" })),
}));
vi.mock("@/lib/payments/paystack", () => ({ paystackConfigured: vi.fn(() => true) }));

import {
  cancelPaymentRequestAction,
  createPaymentRequestAction,
  emailPaymentRequestAction,
} from "@/app/admin/leads/[id]/actions";
import { isDbConfigured } from "@/lib/db/client";
import {
  cancelPaymentRequest,
  createPaymentRequest,
  getRequestById,
  replacePaymentRequest,
} from "@/lib/db/payments";
import { sendPaymentRequestEmail } from "@/lib/payments/emails";
import { paystackConfigured } from "@/lib/payments/paystack";

function form(entries: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(entries)) fd.set(k, v);
  return fd;
}

const VALID = {
  leadId: "CG-AAAAAA",
  amount: "8500",
  currency: "KES",
  kind: "full",
  description: "3CO04 draft review (6,050 words)",
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(isDbConfigured).mockReturnValue(true);
  vi.mocked(paystackConfigured).mockReturnValue(true);
});

describe("createPaymentRequestAction", () => {
  it("creates with exact minor-unit conversion (8500 KES -> 850000)", async () => {
    await createPaymentRequestAction(form(VALID));
    expect(createPaymentRequest).toHaveBeenCalledWith({
      leadId: "CG-AAAAAA",
      amountMinor: 850000,
      currency: "KES",
      description: "3CO04 draft review (6,050 words)",
      kind: "full",
    });
  });

  it("refuses when the database or Paystack is unconfigured", async () => {
    vi.mocked(paystackConfigured).mockReturnValue(false);
    await createPaymentRequestAction(form(VALID));
    vi.mocked(paystackConfigured).mockReturnValue(true);
    vi.mocked(isDbConfigured).mockReturnValue(false);
    await createPaymentRequestAction(form(VALID));
    expect(createPaymentRequest).not.toHaveBeenCalled();
  });

  it("rejects malformed amounts: negative, zero, decimal, huge, garbage", async () => {
    for (const amount of ["-8500", "0", "85.50", "2000001", "85e2", "amount"]) {
      await createPaymentRequestAction(form({ ...VALID, amount }));
    }
    expect(createPaymentRequest).not.toHaveBeenCalled();
  });

  it("rejects non-allowlisted currencies and kinds (USD is a seam, not live)", async () => {
    await createPaymentRequestAction(form({ ...VALID, currency: "USD" }));
    await createPaymentRequestAction(form({ ...VALID, currency: "NGN" }));
    await createPaymentRequestAction(form({ ...VALID, kind: "partial" }));
    expect(createPaymentRequest).not.toHaveBeenCalled();
  });

  it("rejects a too-short description and a malformed lead id", async () => {
    await createPaymentRequestAction(form({ ...VALID, description: "ok" }));
    await createPaymentRequestAction(form({ ...VALID, leadId: "CG-x" }));
    expect(createPaymentRequest).not.toHaveBeenCalled();
  });

  it("replace path: supersedes only an eligible request belonging to the same lead", async () => {
    vi.mocked(getRequestById).mockResolvedValue({
      id: "PR-OLD111",
      leadId: "CG-AAAAAA",
      status: "pending",
      supersededBy: null,
    } as never);
    await createPaymentRequestAction(form({ ...VALID, replaces: "PR-OLD111" }));
    expect(replacePaymentRequest).toHaveBeenCalledWith(
      "PR-OLD111",
      expect.objectContaining({ amountMinor: 850000 })
    );
    expect(createPaymentRequest).not.toHaveBeenCalled();
  });

  it("replace path refuses a PAID request and another lead's request", async () => {
    vi.mocked(getRequestById).mockResolvedValue({
      id: "PR-OLD111",
      leadId: "CG-AAAAAA",
      status: "paid",
      supersededBy: null,
    } as never);
    await createPaymentRequestAction(form({ ...VALID, replaces: "PR-OLD111" }));
    vi.mocked(getRequestById).mockResolvedValue({
      id: "PR-OLD111",
      leadId: "CG-OTHER1",
      status: "pending",
      supersededBy: null,
    } as never);
    await createPaymentRequestAction(form({ ...VALID, replaces: "PR-OLD111" }));
    expect(replacePaymentRequest).not.toHaveBeenCalled();
    expect(createPaymentRequest).not.toHaveBeenCalled();
  });
});

describe("cancel / email actions resolve through the lead", () => {
  it("cancels only a cancellable request of the named lead", async () => {
    vi.mocked(getRequestById).mockResolvedValue({
      id: "PR-OLD111",
      leadId: "CG-AAAAAA",
      status: "pending",
      supersededBy: null,
    } as never);
    await cancelPaymentRequestAction(form({ leadId: "CG-AAAAAA", requestId: "PR-OLD111" }));
    expect(cancelPaymentRequest).toHaveBeenCalledWith("PR-OLD111");
  });

  it("refuses to cancel across leads or a paid request", async () => {
    vi.mocked(getRequestById).mockResolvedValue({
      id: "PR-OLD111",
      leadId: "CG-OTHER1",
      status: "pending",
      supersededBy: null,
    } as never);
    await cancelPaymentRequestAction(form({ leadId: "CG-AAAAAA", requestId: "PR-OLD111" }));
    vi.mocked(getRequestById).mockResolvedValue({
      id: "PR-OLD111",
      leadId: "CG-AAAAAA",
      status: "paid",
      supersededBy: null,
    } as never);
    await cancelPaymentRequestAction(form({ leadId: "CG-AAAAAA", requestId: "PR-OLD111" }));
    expect(cancelPaymentRequest).not.toHaveBeenCalled();
  });

  it("emails only a request of the named lead", async () => {
    vi.mocked(getRequestById).mockResolvedValue({
      id: "PR-OLD111",
      leadId: "CG-OTHER1",
      status: "pending",
      supersededBy: null,
    } as never);
    await emailPaymentRequestAction(form({ leadId: "CG-AAAAAA", requestId: "PR-OLD111" }));
    expect(sendPaymentRequestEmail).not.toHaveBeenCalled();

    vi.mocked(getRequestById).mockResolvedValue({
      id: "PR-OLD111",
      leadId: "CG-AAAAAA",
      status: "pending",
      supersededBy: null,
    } as never);
    await emailPaymentRequestAction(form({ leadId: "CG-AAAAAA", requestId: "PR-OLD111" }));
    expect(sendPaymentRequestEmail).toHaveBeenCalledWith("PR-OLD111");
  });
});
