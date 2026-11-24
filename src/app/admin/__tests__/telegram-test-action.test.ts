/**
 * Admin test-notification action (Phase 6). Route-level authorization is
 * the /admin Basic Auth middleware (fails closed; verified live). These
 * tests pin the action itself: unconfigured fails safely, a real send
 * reports its outcome, and it never writes to the ledger or the database.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  redirect: vi.fn((to: string) => {
    throw new Error(`REDIRECT:${to}`);
  }),
}));
vi.mock("@/lib/notify/telegram", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  sendTelegram: vi.fn(async () => ({ ok: true, id: "42" })),
}));
vi.mock("@/lib/db/notifications", () => ({
  claimNotification: vi.fn(),
  completeNotification: vi.fn(),
}));

import { sendTelegramTestAction } from "@/app/admin/actions";
import { claimNotification } from "@/lib/db/notifications";
import { sendTelegram } from "@/lib/notify/telegram";

beforeEach(() => {
  vi.clearAllMocks();
  process.env.TELEGRAM_BOT_TOKEN = "123:abc";
  process.env.TELEGRAM_CHAT_ID = "999";
  vi.mocked(sendTelegram).mockResolvedValue({ ok: true, id: "42" });
});

describe("sendTelegramTestAction", () => {
  it("sends a clearly-labelled test message and reports success", async () => {
    await expect(sendTelegramTestAction()).rejects.toThrow("REDIRECT:/admin?telegram_test=sent");
    const [params] = vi.mocked(sendTelegram).mock.calls[0];
    expect(params.text).toContain("Test notification");
    // No lead, no ledger row, no revenue: nothing but the one message.
    expect(claimNotification).not.toHaveBeenCalled();
  });

  it("reports failure honestly when the API send fails", async () => {
    vi.mocked(sendTelegram).mockResolvedValue({ ok: false, error: "send_failed" });
    await expect(sendTelegramTestAction()).rejects.toThrow("REDIRECT:/admin?telegram_test=failed");
  });

  it("fails safely when credentials are missing", async () => {
    delete process.env.TELEGRAM_BOT_TOKEN;
    await expect(sendTelegramTestAction()).rejects.toThrow(
      "REDIRECT:/admin?telegram_test=unconfigured"
    );
    expect(sendTelegram).not.toHaveBeenCalled();
  });
});
