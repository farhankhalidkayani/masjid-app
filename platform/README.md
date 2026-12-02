# platform

Monorepo for the Masjid Platform and School Platform. Rules: `../ARCHITECTURE.md`. Requirements: `../prd_*.pdf`.

```
pnpm install
pnpm db:up        # dev Postgres in Docker (port 54329); tests need it
pnpm test:watch  # while developing
pnpm check      # typecheck + dependency boundaries + tests (same as CI)
```

- `packages/masjid-domain`: `getTimesForMasjid` is the only place prayer times are computed.
- `packages/db`: SQL migrations, RLS, `withUser()` (sets `app.user_id` per transaction). `rls.test.ts` is the tenant-isolation CI gate.
- `.dependency-cruiser.cjs` enforces the layer rules; add `apps/*` as they are built.

Code-quality rules (no `any`, no stray console/env/eval, browser-safety and naming rules) are tests in `packages/quality`; there is deliberately no ESLint or Prettier (ADR 0015).

## Run the API locally

```
pnpm db:up && pnpm db:migrate                       # Postgres + schema
cp apps/api/.env.example apps/api/.env              # fill AUTH_SECRET_KEY: openssl rand -hex 32
alter role platform_app login password '...'       # one-off, via psql as postgres; use that in DATABASE_URL
set -a; . apps/api/.env; set +a
pnpm --filter @platform/api start                   # emails are printed to the log in dev
```

## Embed the prayer-times widget

```html
<div data-masjid-widget="your-masjid-slug" data-format="12" data-lang="ar"></div>  <!-- en | ar | ur -->
<script src="https://YOUR-API/widget.js" async></script>
```

## Run the admin web app

```
pnpm --filter @platform/api start            # API on :3000 (see above)
pnpm --filter @platform/masjid-web dev       # admin on :5173, proxies /v1 to the API
```
Sign up, open the verification link printed in the API log, sign in, enable two-factor, then create an organisation and masjid.

The admin and widget support English, Arabic and Urdu (right-to-left). Use the language menu, or `?lang=ar`. **The Arabic and Urdu texts are drafts: have native speakers review them before release.**

## Signage screen for a TV

Open `https://YOUR-APP/display/YOUR-SLUG?lang=en` (also `ar`, `ur`; add `&format=24` for 24-hour and `&currency=EUR` if you collect in another currency) on the TV's browser in full screen. It shows the clock, Hijri date, a live countdown, today's prayers, your announcements and your active fundraising campaign with a progress bar, and keeps working for up to a week if the internet drops. The address is also shown on each masjid's page in the admin.

## Membership

Owners, admins and finance users manage members at `/orgs/<id>/membership`. Give the community the application page `https://YOUR-APP/join/YOUR-SLUG` (also shown on each masjid's page); applications arrive as "pending" for an admin to approve. Payments are recorded by hand for now; the CSV export contains personal data and every export is logged.

## Email

For email, set `RESEND_API_KEY` and `MAIL_FROM` (Resend, ADR 0012; the sender domain must be verified in Resend), or instead any SMTP relay with `SMTP_HOST`, `SMTP_PORT` (587 STARTTLS or 465 TLS), `SMTP_USER`, `SMTP_PASS` and `MAIL_FROM` to use any SMTP relay; leave `SMTP_HOST` empty in development and emails are printed to the log. Production refuses to start without it. Also set up SPF, DKIM and DMARC for your sending domain at the relay so messages are not marked as spam.

## Donations

`/orgs/<id>/donations` (owner, admin, finance): record gifts by hand, get sequential receipt numbers, track campaigns against goals, and download year-end donor statements. Campaign progress for your website is available at `GET /v1/public/masjids/<slug>/campaigns` (totals only, no donor information). Online card payments need a payment adapter, which is deliberately not built yet (see `docs/adr/0012-integration-seams.md`).

Online donations: set `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` (and optionally `DONATION_CURRENCY`) to turn on `POST /v1/public/masjids/:slug/campaigns/:id/donate` and the `POST /v1/webhooks/stripe` receiver (ADR 0017). Without them both are off. Donors give at `/donate/<masjid-slug>` (public page).

The interface follows the design system in ADR 0026 (tokens, light/dark, right-to-left, responsive); `pnpm e2e:live` runs real Chrome against a deployed site (needs LIVE_URL and the host API settings, see the header of e2e/live.mjs); `pnpm e2e:shots` screenshots every key screen across themes, languages and screen sizes for review. `pnpm e2e` drives the whole product through a real Chrome as a role-by-role journey (ADR 0019); `pnpm e2e:features` goes screen by screen (every control, phone layout, Arabic/Urdu, labels). Run both before releases, never at the same time (they share a database).

Report cards (ADR 0024): staff define a period, teachers comment, publishing freezes a card per student; parents read them in the portal; staff can print.

Parent portal (ADR 0023): staff invite a guardian by email; the guardian signs in and sees only their own children's attendance, grades and fees at `/portal`, and can pay a fee.

Grades (ADR 0022): assessments per class, scores per student (teachers grade their own classes), averages, staff CSV.

Admissions (ADR 0021): a school opens `/apply/<address-name>`; guardians apply without an account; staff accept and enrol.

Overdue-fee reminders (ADR 0020): schools opt in; a job in the API (or a staff button) emails guardians at most once a week with a fresh payment link. `REMINDER_JOB=off` disables the job in a process.

School fees (ADR 0020): staff bill a class or student at `/orgs/<id>/school`, record payments, email a private pay link; parents pay at `/pay/<token>` (Stripe).

School (ADR 0018): `/orgs/<id>/school` for students and guardians, classes, teachers (new `teacher` role: sees only their own classes) and daily attendance with summaries and CSV.

Deploying (ADR 0025, `docs/DEPLOY.md`): `docker build -t platform .`, then `compose.prod.yaml` with an env file. One image serves the API and the web app; `scripts/smoke-image.sh` checks a built image; CI is in `.github/workflows/ci.yml`.
