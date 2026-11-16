/**
 * Customer payment area (Paystack P5) — a deliberately minimal, branded
 * shell OUTSIDE the marketing layout: no nav, no footer links competing
 * with the one action, no analytics-worthy content. Pages here are
 * reachable only by capability token, are never indexed, and are excluded
 * from the sitemap and robots.
 */

import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: "Payment | CIPD Guidance",
  robots: { index: false, follow: false },
};

export default function PayLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col bg-mist-50">
      <header className="border-b border-mist-200 bg-navy-900 px-4 py-4">
        <div className="mx-auto flex max-w-xl items-center justify-between">
          <span className="text-sm font-bold uppercase tracking-wider text-gold-400">
            CIPD Guidance
          </span>
          <span className="text-xs text-mist-300">Secure payment</span>
        </div>
      </header>
      <main className="mx-auto w-full max-w-xl flex-1 px-4 py-10">{children}</main>
      <footer className="border-t border-mist-200 px-4 py-6 text-center text-xs text-navy-400">
        <p>
          Payments are processed by Paystack on a secure checkout page. CIPD Guidance never sees
          or stores your card or M-Pesa details.
        </p>
        <p className="mt-2">
          <Link href="/" className="font-semibold text-navy-600 hover:text-gold-600">
            www.cipdguidance.com
          </Link>
        </p>
      </footer>
    </div>
  );
}
