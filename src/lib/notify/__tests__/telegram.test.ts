/**
 * Telegram transport + composition tests (Phase 6): configuration gating,
 * API mapping, bounded failure handling, token never leaked in logs, and
 * the content rules (metadata only, EAT timestamps, resubmission label,
 * HTML escaping, no link previews).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  digestAlertText,
  escTg,
  leadAlertText,
  ownerTimeLabel,
  sendTelegram,
  telegramConfigured,
} from "@/lib/notify/telegram";

const TOKEN = "123456:TEST-TOKEN-VALUE";

beforeEach(() => {
  process.env.TELEGRAM_BOT_TOKEN = TOKEN;
  process.env.TELEGRAM_CHAT_ID = "987654321";
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete process.env.TELEGRAM_BOT_TOKEN;
  delete process.env.TELEGRAM_CHAT_ID;
});

describe("configuration gating", () => {
  it("requires BOTH token and chat id; missing creds fail safely", async () => {
    expect(telegramConfigured()).toBe(true);
    delete process.env.TELEGRAM_CHAT_ID;
    expect(telegramConfigured()).toBe(false);
    expect(await sendTelegram({ text: "x" })).toEqual({ ok: false, error: "unconfigured" });
    process.env.TELEGRAM_CHAT_ID = "987654321";
    delete process.env.TELEGRAM_BOT_TOKEN;
    expect(telegramConfigured()).toBe(false);
    expect(await sendTelegram({ text: "x" })).toEqual({ ok: false, error: "unconfigured" });
  });
});

describe("sendTelegram", () => {
  it("posts to sendMessage with HTML mode, previews disabled and the inline button", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ ok: true, result: { message_id: 42 } }), { status: 200 })
    );
    vi.stubGlobal("fetch", fetchMock);

    const res = await sendTelegram({
      text: "hello",
      button: { label: "Open CG-ABC123 in admin", url: "https://www.cipdguidance.com/admin/leads/CG-ABC123" },
    });
    expect(res).toEqual({ ok: true, id: "42" });

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`https://api.telegram.org/bot${TOKEN}/sendMessage`);
    const body = JSON.parse(String(init.body));
    expect(body.chat_id).toBe("987654321");
    expect(body.parse_mode).toBe("HTML");
    expect(body.disable_web_page_preview).toBe(true);
    expect(body.reply_markup.inline_keyboard[0][0]).toEqual({
      text: "Open CG-ABC123 in admin",
      url: "https://www.cipdguidance.com/admin/leads/CG-ABC123",
    });
  });

  it("maps HTTP errors, API ok:false, and network/timeout to send_failed WITHOUT leaking the token", async () => {
    const logged: string[] = [];
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(" "));
    });

    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 429 })));
    expect(await sendTelegram({ text: "x" })).toEqual({ ok: false, error: "send_failed" });

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ ok: false }), { status: 200 }))
    );
    expect(await sendTelegram({ text: "x" })).toEqual({ ok: false, error: "send_failed" });

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error(`fetch failed for https://api.telegram.org/bot${TOKEN}/sendMessage`);
      })
    );
    expect(await sendTelegram({ text: "x" })).toEqual({ ok: false, error: "send_failed" });

    // The token must appear in NO log line, whatever failed.
    for (const line of logged) expect(line).not.toContain(TOKEN);
    expect(logged.length).toBeGreaterThanOrEqual(3);
  });
});

describe("content rules", () => {
  const view = {
    id: "CG-JPQEMS",
    level: "3",
    unitCode: "3co01",
    supportType: "Assessment guidance",
    submissionType: "first" as string | null,
    classification: "HIGH_INTENT",
    deadline: null,
    wordCount: null,
    createdAt: new Date("2026-11-19T20:08:08Z"),
  };

  it("renders the November 19 case with EAT timestamp and no sensitive fields", () => {
    const text = leadAlertText(view, "Africa/Nairobi");
    expect(text).toContain("NEW HIGH-INTENT CIPD ENQUIRY");
    expect(text).toContain("CG-JPQEMS");
    expect(text).toContain("Level: Level 3");
    expect(text).toContain("Unit: 3CO01");
    expect(text).toContain("Support: Assessment guidance");
    expect(text).toContain("Deadline: Not specified");
    // 20:08 UTC = 23:08 EAT, labelled with the zone (ICU renders the
    // Nairobi zone as "EAT" or "GMT+3" depending on the data version).
    expect(text).toContain("19 November, 23:08");
    expect(text).toMatch(/EAT|GMT\+3/);
    expect(text).toContain("Status: New");
    expect(text).toContain("Type: New enquiry");
  });

  it("labels resubmissions distinctly and includes word count when present", () => {
    const text = leadAlertText(
      { ...view, submissionType: "resubmission", wordCount: 3900, classification: "STANDARD" },
      "Africa/Nairobi"
    );
    expect(text).toContain("Type: Resubmission");
    expect(text).toContain("Words: 3,900");
    expect(text).toContain("NEW CIPD ENQUIRY");
    expect(text).not.toContain("HIGH-INTENT");
  });

  it("escapes user-influenced values so markup cannot break the message", () => {
    const text = leadAlertText(
      { ...view, unitCode: "<b>3CO01</b>" },
      "Africa/Nairobi"
    );
    expect(text).toContain("&lt;B&gt;3CO01&lt;/B&gt;");
    expect(escTg("<&>")).toBe("&lt;&amp;&gt;");
  });

  it("never includes name, email or phone fields by construction", () => {
    // The view type has no such fields; this pins the composed output too.
    const text = leadAlertText(view, "Africa/Nairobi");
    expect(text).not.toMatch(/@/);
    expect(text).not.toMatch(/\+\d{6,}/);
  });

  it("digest text lists references with ages and counts the rest", () => {
    const text = digestAlertText(
      "Tuesday 25 November",
      [{ id: "CG-JPQEMS", level: "3", status: "NEW", ageLabel: "5d" }],
      2
    );
    expect(text).toContain("1 uncontacted enquiry");
    expect(text).toContain("CG-JPQEMS — L3 — NEW — 5d");
    expect(text).toContain("2 other items in the email digest.");
  });

  it("ownerTimeLabel formats in the owner timezone", () => {
    expect(ownerTimeLabel(new Date("2026-11-19T20:08:00Z"), "Africa/Nairobi")).toContain("23:08");
  });
});
