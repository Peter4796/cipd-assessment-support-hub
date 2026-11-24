/**
 * sendOwnerTelegramAlert tests (Phase 6): ledger-deduped, skip-without-
 * claim when unconfigured (enabling later never replays old leads),
 * outcome bookkeeping, and the admin deep link.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db/notifications", () => ({
  claimNotification: vi.fn(async () => ({ id: 7 })),
  completeNotification: vi.fn(async () => undefined),
}));
vi.mock("@/lib/notify/telegram", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  sendTelegram: vi.fn(async () => ({ ok: true, id: "42" })),
}));

import { sendOwnerTelegramAlert } from "@/lib/leads/notify";
import { claimNotification, completeNotification } from "@/lib/db/notifications";
import { sendTelegram } from "@/lib/notify/telegram";
import type { Lead } from "@/lib/leads/types";

const lead = {
  id: "CG-JPQEMS",
  createdAt: "2026-11-19T20:08:08.693Z",
  name: "Private Person",
  email: "private@example.com",
  whatsapp: "+254700000001",
  level: "3",
  unitCode: "3CO01",
  supportType: "assessment_guidance",
  submissionType: "first",
  classification: "HIGH_INTENT",
  deadline: undefined,
  wordCount: undefined,
} as unknown as Lead;

beforeEach(() => {
  vi.clearAllMocks();
  process.env.TELEGRAM_BOT_TOKEN = "123:abc";
  process.env.TELEGRAM_CHAT_ID = "999";
  vi.mocked(claimNotification).mockResolvedValue({ id: 7 });
  vi.mocked(sendTelegram).mockResolvedValue({ ok: true, id: "42" });
});

describe("sendOwnerTelegramAlert", () => {
  it("claims '<id>:telegram_new', sends metadata only, records success", async () => {
    await sendOwnerTelegramAlert(lead);
    expect(claimNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        dedupeKey: "CG-JPQEMS:telegram_new",
        kind: "telegram_new",
        channel: "telegram",
        leadId: "CG-JPQEMS",
      })
    );
    const [params] = vi.mocked(sendTelegram).mock.calls[0];
    expect(params.text).toContain("CG-JPQEMS");
    expect(params.text).toContain("Assessment guidance");
    // Sensitive fields must never reach the message.
    expect(params.text).not.toContain("Private Person");
    expect(params.text).not.toContain("private@example.com");
    expect(params.text).not.toContain("254700000001");
    expect(params.button?.url).toContain("/admin/leads/CG-JPQEMS");
    expect(completeNotification).toHaveBeenCalledWith({ id: 7 }, { ok: true, id: "42" });
  });

  it("unconfigured: returns without claiming, so enabling later never replays", async () => {
    delete process.env.TELEGRAM_BOT_TOKEN;
    await sendOwnerTelegramAlert(lead);
    expect(claimNotification).not.toHaveBeenCalled();
    expect(sendTelegram).not.toHaveBeenCalled();
  });

  it("ledger refusal (already pushed / in flight) sends nothing", async () => {
    vi.mocked(claimNotification).mockResolvedValue(null);
    await sendOwnerTelegramAlert(lead);
    expect(sendTelegram).not.toHaveBeenCalled();
    expect(completeNotification).not.toHaveBeenCalled();
  });

  it("a failed send is recorded failed (cron retries via takeover) and never throws", async () => {
    vi.mocked(sendTelegram).mockResolvedValue({ ok: false, error: "send_failed" });
    await expect(sendOwnerTelegramAlert(lead)).resolves.toBeUndefined();
    expect(completeNotification).toHaveBeenCalledWith(
      { id: 7 },
      { ok: false, error: "send_failed" }
    );
  });
});
