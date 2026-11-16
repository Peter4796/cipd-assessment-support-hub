# Payments — Paystack integration (Phase 5)

**Status: TEST MODE ONLY.** Built and verified end-to-end 2026-11-16 against
Paystack test keys while the merchant account (Kenyan Starter Business) is
Awaiting Review. Live collection is double-locked off (see §6). Nothing on
the public site mentions online payment; the system is dormant until the
owner activates it.

## 1. What it is

Quotation-based payment requests, not a shop. The flow:

1. Owner agrees scope and price with the client (WhatsApp/email, as today).
2. On the lead's admin page, owner creates a **payment request**: amount in
   whole KES, service description, full payment or deposit. This mints an
   unguessable link `https://www.cipdguidance.com/pay/<token>`.
3. Owner copies the link into WhatsApp, or emails it from the same panel
   (audited as a lead note).
4. Client sees a branded page with exactly the agreed description and
   amount, and pays on **Paystack's hosted checkout** (card or M-Pesa).
   They can never change the amount; we never see card or M-Pesa details.
5. The application confirms the payment ONLY by calling Paystack's verify
   endpoint server-side (never the redirect, never the raw webhook body),
   requiring exact amount AND currency match.
6. Recorded exactly once in Neon; receipt emailed to the client and an
   alert to the owner (both deduped through the notifications ledger).
7. The lead pipeline is NOT advanced automatically: payment is money, not
   service completion.

## 2. Data model (migration 0006, additive)

- `payment_requests` — one row per approved ask. Integer **minor units**
  (KES cents) + explicit currency. Status: pending → paid | cancelled |
  expired (refunded reserved). Links expire after 7 days. Replacement goes
  through `superseded_by` (old link dies, new one issued); a paid request
  is immutable.
- `payment_transactions` — one row per checkout attempt. UNIQUE `reference`
  is the idempotency contract; `live` records Paystack's own test/live
  domain for the charge; `mismatch` quarantines a verified charge whose
  amount/currency differs from the request (never revenue, surfaced in
  admin and insights).
- The legacy manual `leads.paid_*` fields (major units) remain the record
  for off-Paystack payments (e.g. the first client's $60) and are NEVER
  written by this system. Insights reports the two streams side by side,
  never merged, never currency-converted.

## 3. Code map

| Piece | Where |
|---|---|
| Lifecycle decisions (pure, tested) | `src/lib/payments/operations.ts` |
| Paystack API client + webhook signature | `src/lib/payments/paystack.ts` |
| Verify-first processing (webhook + return page share it) | `src/lib/payments/process.ts` |
| Repository (only module that queries payment tables) | `src/lib/db/payments.ts` |
| Emails (ledger-deduped receipt/alert, owner-triggered request) | `src/lib/payments/emails.ts`, templates in `src/lib/email/templates.ts` |
| Reporting aggregation (pure, tested) | `src/lib/payments/reporting.ts` |
| Webhook route | `src/app/api/paystack/webhook/route.ts` |
| Customer pages | `src/app/pay/[token]/…` (noindex, robots-disallowed, outside marketing layout) |
| Admin panel + actions | `src/app/admin/leads/[id]/PaymentPanel.tsx` + `actions.ts` |
| Insights section | `src/app/admin/insights/page.tsx` |

Security properties, each tested: webhook fails closed (503 unconfigured /
401 bad HMAC-SHA512-of-raw-body signature, constant-time); amounts and
currency validated against Paystack's verified record; replays and the
racing return page converge on a single-statement CAS over the UNIQUE
reference (verified live: 3 success deliveries → exactly 1 recorded
success); customer links carry only the token (no lead ids); admin actions
resolve every id through the lead; secret key is server-only and never
logged. Test transactions NEVER count as revenue (`live=false` bucket).

## 4. Environment variables

| Variable | Purpose |
|---|---|
| `PAYSTACK_SECRET_KEY` | Server-only. `sk_test_…` today. Also keys the webhook signature. |
| `PAYSTACK_LIVE_APPROVED` | Unset today. A `sk_live_` key is **refused** unless this is exactly `true`. |

`NEXT_PUBLIC_PAYSTACK_PUBLIC_KEY` is in `.env.local` but **unused**: hosted
checkout needs no client-side key. Safe to leave or remove.

Local note: in dev, `absoluteUrl()` resolves callback/links to the
canonical production origin (by design). For local end-to-end tests, open
`http://localhost:3001/pay/<token>/complete?reference=<ref>` manually after
checkout, and send signed webhooks at localhost (see §7).

## 5. Production deployment checklist (when the owner approves deploying)

1. Push `main` (owner's explicit word) — migration 0006 is already applied
   to Neon; the tables are empty and the code is dormant for customers.
2. Set `PAYSTACK_SECRET_KEY` (test key) in Vercel → Production. Do NOT set
   `PAYSTACK_LIVE_APPROVED`.
3. In the Paystack dashboard (Settings → API Keys & Webhooks), set the
   **Test Webhook URL** to `https://www.cipdguidance.com/api/paystack/webhook`.
4. Verify: `/pay/anything` → 404; webhook POST without signature → 401;
   a full test-mode payment on a disposable lead if desired (then archive
   or delete it).

Until step 2, production simply renders "payments unavailable" states and
the webhook returns 503. Nothing customer-visible changes either way.

## 6. Live Mode activation checklist (ONLY after Paystack approves the account)

1. Owner confirms with Paystack: account approved; which currencies are
   enabled (KES confirmed; **USD only if Paystack confirms it** — then add
   it to `PAYMENT_CURRENCIES` in `src/lib/payments/types.ts`, one line).
2. Owner checks merchant identity on a live-mode test: what business name
   appears on checkout, receipts and bank statements (dashboard →
   Settings → Business profile / "Business name"). In test mode the
   checkout showed NO personal name, address or phone — only a placeholder
   logo, the payer's email, amount and TEST badge. Confirm the approved
   account shows "CIPD Guidance" (or the registered trading name) and ask
   Paystack Support what appears on card statements before going live.
3. Set `PAYSTACK_SECRET_KEY` to the `sk_live_` key AND
   `PAYSTACK_LIVE_APPROVED=true` in Vercel → Production (both, or payments
   stay off). Set the **Live Webhook URL** in the Paystack dashboard.
4. Make one small real payment, refund it from the Paystack dashboard, and
   check: verified row with `live=true`, revenue in insights, receipt and
   owner alert emails delivered.
5. Decide pricing/payment-methods wording on the public site separately —
   nothing in this phase touched public copy, and none should change
   without owner approval.

## 7. Testing

- `npm test` covers the whole contract (operations, client, signature,
  processing, webhook route, admin actions, reporting; 359 tests green at
  ship time).
- Live test-mode e2e (performed 2026-11-16): disposable lead → KES 100
  request via admin UI → hosted checkout (M-Pesa test number 0710000000)
  → return-page verification → signed webhook replays (idempotent) →
  insights test bucket → full cascade cleanup, database left exactly as
  found. To re-run, repeat with a disposable lead and delete it after.
- Simulate a webhook locally: HMAC-SHA512-hex of the raw JSON body with
  the test secret in header `x-paystack-signature`, POST to
  `/api/paystack/webhook`.

## 8. Rollback

Everything is additive. Revert the Phase 5 commits and redeploy; the two
tables can stay (empty or not — nothing else reads them). To remove them
entirely, a manual `DROP TABLE payment_transactions, payment_requests;`
after reverting, though keeping paid history is normally the right call.
Removing `PAYSTACK_SECRET_KEY` from the environment is an instant kill
switch (checkout refuses, webhook 503s) without any deploy.
