/**
 * Phase 6 regression pin: manually recording a historical WhatsApp lead
 * must NEVER fire "new prospect" notifications — no Telegram push, no
 * owner alert email, no client acknowledgement. The action creates the
 * row + provenance note and nothing else.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  redirect: vi.fn((to: string) => {
    throw new Error(`REDIRECT:${to}`);
  }),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/db/client", () => ({ isDbConfigured: vi.fn(() => true) }));
vi.mock("@/lib/db/leads", () => ({
  insertLead: vi.fn(async () => undefined),
  addLeadNote: vi.fn(async () => undefined),
}));
vi.mock("@/lib/leads/notify", () => ({
  notifyLead: vi.fn(),
  sendClientAcknowledgement: vi.fn(),
  sendOwnerTelegramAlert: vi.fn(),
}));
vi.mock("@/lib/notify/telegram", () => ({
  sendTelegram: vi.fn(),
  telegramConfigured: vi.fn(() => true),
}));

import { createManualLead } from "@/app/admin/leads/new/actions";
import { insertLead } from "@/lib/db/leads";
import {
  notifyLead,
  sendClientAcknowledgement,
  sendOwnerTelegramAlert,
} from "@/lib/leads/notify";
import { sendTelegram } from "@/lib/notify/telegram";

function form(): FormData {
  const fd = new FormData();
  fd.set("name", "Historical Client");
  fd.set("email", "historical@example.com");
  fd.set("level", "3");
  fd.set("supportType", "draft_review");
  fd.set("receivedDate", "2026-11-10");
  return fd;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("createManualLead (C1) under Phase 6", () => {
  it("records the lead but fires NO notifications of any kind", async () => {
    await expect(createManualLead(form())).rejects.toThrow(/^REDIRECT:\/admin\/leads\/CG-/);
    expect(insertLead).toHaveBeenCalledTimes(1);
    const [leadArg] = vi.mocked(insertLead).mock.calls[0];
    expect(leadArg.channel).toBe("whatsapp");
    expect(sendOwnerTelegramAlert).not.toHaveBeenCalled();
    expect(sendTelegram).not.toHaveBeenCalled();
    expect(notifyLead).not.toHaveBeenCalled();
    expect(sendClientAcknowledgement).not.toHaveBeenCalled();
  });
});
