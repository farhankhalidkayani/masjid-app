# 0011 Membership: categories, applications, lifecycle, manual payments

**Status:** accepted 2026-11-19

**Scope of this slice (no third parties):** membership categories, member records with an approval workflow, a manual payments ledger, search/filters, a CSV export and a public application form. Online payment, email reminders and a member portal are deferred (they need a payment processor and a mail provider).

**Data and privacy**
- `membership_categories` (individual/family/group, fee in cents, currency, period year/month/once/none, active), `member_records` (name, optional email/phone, household size, status, dates, notes, source `admin`|`online`) and `member_payments`. Composite foreign keys keep `org_id` consistent everywhere.
- Member records are personal data: only owner, admin and finance can read them (`membership.read`), only owner/admin change them (`membership.write`), owner/admin/finance record payments (`membership.payments`). Content editors and volunteers see nothing. `org.test.ts` proves, per role, that the TypeScript matrix and RLS agree.
- **Status cannot be edited directly.** `platform_app` has column-level UPDATE only on profile fields; `status`, `started_on` and `renews_on` change only through `create_member`, `approve_member`, `renew_member` and `cancel_member` (SECURITY DEFINER, admin-only, audited). Rules: only pending applications are approved; renewal needs a future date and is refused for pending applications; cancelled members can rejoin through renewal.
- **Expiry needs no job:** an active member whose renewal date has passed is reported as `expired` by the query itself (`status` vs `storedStatus`).
- **Payments are an append-only ledger:** no UPDATE or DELETE grant for anyone, `created_by` must be the caller, refunds are negative rows, zero is refused.
- Dates are `YYYY-MM-DD` strings end to end (the pg driver is configured to stop turning SQL dates into local-midnight `Date`s, which read one day early on any server east of UTC; regression-tested with the server clock set to New Zealand).

**Public application:** `GET /v1/public/masjids/:slug/membership` lists active categories (no internal fields); `POST .../signup` creates a **pending** application. It is rate limited per address (10/min), validated, answers 202 whether or not it was a duplicate (same email + category = one application), and has a bot-trap field (`website`): when filled it pretends to succeed and stores nothing. A public applicant can never set their own status.

**Exports:** `GET .../export.csv` (`membership.read`) with `no-store` and an audit row (who, when, how many rows). Cells starting with `=`, `+`, `-`, `@`, tab or CR are prefixed with `'` so a hostile name cannot run as a spreadsheet formula.

**Admin UI:** `/orgs/:id/membership` (categories, search, status/expiring filters, approve/renew/cancel with explicit confirmation steps, per-member payments panel with refund support and amount validation, add member, CSV link), and the public `/join/:slug` page (works signed in or out, never asks who is signed in). Everything in en/ar/ur; user data is isolated with `<bdi>`.

**Tests (mutation-verified):** every lifecycle rule and the column-level grants, role matrix vs RLS, tenant isolation, ledger immutability, search wildcard safety, CSV injection, public sign-up (duplicates, honeypot, validation, rate limit), UI behaviour per role in three languages, money parsing, and a real-stack journey (category -> public application -> approval -> payment -> export).

**Limits (ponytail):**
- No payment processing, no automatic renewal or reminders, no member self-service portal, no family sub-members (a household is a count), one currency per org in practice (totals are summed without conversion), search capped at 200 rows, no bulk import, no per-member document uploads, no free-text custom fields (MOHID has these).
- Email addresses are not verified on application.
- The Arabic and Urdu texts remain drafts needing native review.
