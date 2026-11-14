import Link from "next/link";
import { Icon } from "@/components/Icon";
import { enquiryUrl } from "@/lib/leads/context";
import { site, whatsappLink } from "@/lib/site";

/**
 * Unit review conversion block (Phase 4 C2) — shown below the body of
 * allowlisted unit hub guides. Built from the first paying client's actual
 * journey (reading the 3CO04 guide with a finished 6,050-word draft, wanting
 * a review before submission): it answers what she had to ask on WhatsApp —
 * is support paid, what happens next, what do you need from me.
 *
 * ROLLOUT IS ALLOWLIST-GATED: additional unit guides are added here only on
 * Search Console evidence (approved §12 — not every article is monetised
 * identically). Strictly additive to the article; no popups, no banners.
 */

export const REVIEW_CTA_SLUGS = new Set(["3co04-complete-guide"]);

const steps = [
  "Share your brief and current draft (any stage is fine)",
  "We review the scope and send a clear quote — requesting one is free",
  "On your go-ahead, you get a detailed review against the assessment criteria",
];

export function UnitReviewCta({ unit, level, slug }: { unit: string; level: string; slug: string }) {
  const waMessage = `Hi, I've completed my ${unit} assessment and would like a review before submission.\n\nPage I'm reading: ${site.url}/blog/${slug}`;
  return (
    <aside className="mt-10 rounded-3xl border border-gold-300 bg-navy-900 p-7 text-white">
      <span className="text-xs font-bold uppercase tracking-wider text-gold-400">
        {unit} assessment support
      </span>
      <h2 className="mt-2 text-2xl font-bold">
        Completed your {unit} assessment? Get it reviewed before you submit.
      </h2>
      <p className="mt-3 text-sm leading-relaxed text-mist-200">
        A detailed, paid review against the {unit} assessment criteria: gaps and weaknesses
        identified, tables and scoring checked for consistency, referencing verified, and your own
        writing style preserved throughout. Your work stays yours.
      </p>
      <ol className="mt-5 space-y-2">
        {steps.map((s, i) => (
          <li key={s} className="flex items-start gap-3 text-sm text-mist-100">
            <span className="mt-0.5 flex h-5 w-5 flex-none items-center justify-center rounded-full bg-gold-500 text-xs font-bold text-navy-900">
              {i + 1}
            </span>
            {s}
          </li>
        ))}
      </ol>
      <div className="mt-6 flex flex-col gap-3 sm:flex-row">
        <Link
          href={enquiryUrl({ unit, level: level as "3" | "5" | "7", support: "draft_review", cta: "mid_page" })}
          className="btn-primary inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm"
        >
          Send your draft for a quote <Icon name="arrow" className="h-4 w-4" />
        </Link>
        <a
          href={whatsappLink(waMessage)}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center justify-center gap-2 rounded-full border border-mist-500 px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:border-gold-400 hover:text-gold-300"
        >
          <Icon name="whatsapp" className="h-4 w-4" /> Ask on WhatsApp
        </a>
      </div>
    </aside>
  );
}
