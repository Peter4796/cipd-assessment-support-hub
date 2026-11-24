"use server";

/**
 * Admin dashboard actions (Phase 6). Reached only through the Basic
 * Auth-protected /admin route, like every other admin server action.
 */

import { redirect } from "next/navigation";
import { ownerTimeLabel, sendTelegram, telegramConfigured } from "@/lib/notify/telegram";
import { getOwnerTimeZone } from "@/lib/leads/operations";
import { absoluteUrl } from "@/lib/urls";

/**
 * Send a test Telegram notification so the owner can verify the bot setup
 * end to end on their phone. Creates NO lead, touches NO revenue, writes
 * nothing to the ledger (tests are repeatable by design), and messages
 * only the configured owner chat.
 */
export async function sendTelegramTestAction(): Promise<void> {
  if (!telegramConfigured()) {
    redirect("/admin?telegram_test=unconfigured");
  }
  const sent = await sendTelegram({
    text: [
      "✅ <b>Test notification — CIPD Guidance</b>",
      "",
      "Your Telegram lead alerts are configured correctly.",
      `Sent: ${ownerTimeLabel(new Date(), getOwnerTimeZone())}`,
    ].join("\n"),
    button: { label: "Open admin dashboard", url: absoluteUrl("/admin") },
  });
  redirect(`/admin?telegram_test=${sent.ok ? "sent" : "failed"}`);
}
