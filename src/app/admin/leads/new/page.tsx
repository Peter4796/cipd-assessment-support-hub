/**
 * Record a lead manually (Phase 4 C1) — for WhatsApp (and other off-form)
 * conversations, so they enter the same pipeline as funnel leads. Creates
 * the row + a provenance note, then hands over to the existing lead detail
 * page for status, quote and payment recording.
 */

import Link from "next/link";
import { isDbConfigured } from "@/lib/db/client";
import { CIPD_LEVELS, SUPPORT_TYPES } from "@/lib/leads/types";
import { createManualLead } from "./actions";

export const dynamic = "force-dynamic";

const inputCls =
  "w-full rounded-xl border border-mist-300 bg-white px-3 py-2 text-sm text-navy-900 placeholder:text-navy-400 focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/20";
const labelCls = "block text-xs font-semibold uppercase tracking-wider text-navy-500";

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className={labelCls}>{label}</span>
      <div className="mt-1.5">{children}</div>
    </label>
  );
}

export default function RecordLeadPage() {
  if (!isDbConfigured()) {
    return (
      <div className="rounded-3xl border border-mist-200 bg-white p-10 text-center">
        <h1 className="text-lg font-bold text-navy-900">Database not configured</h1>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-2xl">
      <Link
        href="/admin"
        className="inline-flex items-center gap-1.5 text-sm font-semibold text-navy-600 hover:text-gold-600"
      >
        ← All leads
      </Link>
      <h1 className="mt-4 text-2xl font-bold text-navy-900">Record a lead</h1>
      <p className="mt-1 text-sm text-navy-600">
        For enquiries that arrived outside the website form (WhatsApp). The lead joins the normal
        pipeline: set status, quote and payment on its detail page afterwards. Landing page comes
        from the visitor&apos;s &ldquo;Page I&apos;m reading&rdquo; WhatsApp message; leave the
        original acquisition source unknown rather than guessing.
      </p>

      <form action={createManualLead} className="mt-6 space-y-5 rounded-3xl border border-mist-200 bg-white p-6 shadow-soft">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Name *">
            <input name="name" required maxLength={120} className={inputCls} />
          </Field>
          <Field label="Email *">
            <input name="email" type="email" required maxLength={254} className={inputCls} />
          </Field>
          <Field label="WhatsApp number">
            <input name="whatsapp" maxLength={32} placeholder="+2547…" className={inputCls} />
          </Field>
          <Field label="Country">
            <input name="country" maxLength={56} className={inputCls} />
          </Field>
          <Field label="CIPD level *">
            <select name="level" required className={inputCls} defaultValue="">
              <option value="" disabled>Select…</option>
              {CIPD_LEVELS.map((l) => (
                <option key={l} value={l}>Level {l}</option>
              ))}
            </select>
          </Field>
          <Field label="Unit code">
            <input name="unitCode" maxLength={10} placeholder="3CO04" className={inputCls} />
          </Field>
          <Field label="Support type *">
            <select name="supportType" required className={inputCls} defaultValue="">
              <option value="" disabled>Select…</option>
              {Object.entries(SUPPORT_TYPES).map(([k, v]) => (
                <option key={k} value={k}>{v}</option>
              ))}
            </select>
          </Field>
          <Field label="Submission">
            <select name="submissionType" className={inputCls} defaultValue="">
              <option value="">Unknown</option>
              <option value="first">First submission</option>
              <option value="resubmission">Resubmission</option>
            </select>
          </Field>
          <Field label="Word count">
            <input name="wordCount" inputMode="numeric" placeholder="6050" className={inputCls} />
          </Field>
          <Field label="Deadline">
            <input name="deadline" type="date" className={inputCls} />
          </Field>
          <Field label="First contact date">
            <input name="receivedDate" type="date" className={inputCls} />
          </Field>
          <Field label="Landing page (from their WhatsApp message)">
            <input name="landingPage" maxLength={300} placeholder="/blog/3co04-complete-guide" className={inputCls} />
          </Field>
        </div>
        <Field label="Conversation summary / requirements">
          <textarea name="message" rows={4} maxLength={2000} className={inputCls} placeholder="What they asked for, scope discussed…" />
        </Field>
        <button type="submit" className="btn-primary px-6 py-2.5 text-sm">
          Record lead
        </button>
        <p className="text-xs text-navy-400">
          No emails are sent: the client is already in conversation with you, and manual leads
          never trigger acknowledgements or escalations.
        </p>
      </form>
    </div>
  );
}
