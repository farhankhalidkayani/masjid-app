# Architecture and engineering rules

Applies to both products: **Masjid Platform** and **School Platform**. Companion to `prd_masjid_platform.pdf` and `prd_school_platform.pdf`.
Rules are written to be enforced by tooling (CI, the in-repo quality tests, DB constraints), not by memory. If a rule can't be checked automatically, it's a guideline.

## 0. Dependency policy (read first)

**Build it ourselves unless we cannot.** Every third-party dependency is a cost: security surface, upgrade work, outage risk, lock-in. A dependency is allowed only in one of three cases:

1. **We cannot be it.** External services and platforms: payment processing and bank rails, SMS/WhatsApp carriers, push delivery (APNs/FCM), email deliverability, app stores, hosting and managed Postgres, the TV platforms.
2. **Rolling our own is riskier than depending.** Correctness- or security-critical and well audited: prayer-time astronomy (`adhan`), cryptography (Node `crypto`, including scrypt for passwords), the payment SDK's webhook verification.
3. **Foundations.** Language and framework we build on: TypeScript, React, Expo/React Native, a Postgres driver.

Everything else is built in-repo: auth and sessions, roles, realtime, job queue, file-storage wrapper, validation helpers, logging, analytics events, feature flags, UI components.

Rules:
- **Wrap every third party behind our own interface** in a package (`payments`, `messaging`, `storage`). Product code never imports a vendor SDK. Swapping a vendor is then a one-package change.
- **Prefer the vendor's REST API over its SDK**, called with `fetch`, unless the SDK does security-critical work (Stripe webhook verification).
- **Every new dependency needs a short ADR:** what it replaces, size, license, maintainers, exit cost. No ADR, no merge.
- Prefer zero-dependency packages. Check the transitive tree before adding (`pnpm why`).
- Dev tooling counts too. Keep it small (see below).
- Re-audit quarterly: remove what we no longer use; build in-house what has become cheap.

## 1. Stack (summary)

| Layer | Choice | Third party? |
|---|---|---|
| Repo | pnpm workspaces, TypeScript strict | Tooling only |
| DB | Postgres, row-level security, `org_id` on every tenant row, plain SQL migrations | Managed host only (portable) |
| API | Hono on Node (public REST API, webhooks) | Small, zero-dependency |
| Auth | **Built in-house**: scrypt password hashing (Node `crypto`), DB-backed sessions, TOTP MFA, email verification, password reset | None (Node `crypto` only) |
| Realtime | **Built in-house**: Postgres `LISTEN/NOTIFY` + Server-Sent Events | None |
| Jobs | **Built in-house**: Postgres queue with `FOR UPDATE SKIP LOCKED`, retries, dead letter | None |
| Storage | `storage` interface over an S3-compatible bucket (R2/S3) | Bucket only |
| Validation | **Built in-house** (`apps/api/src/validate.ts`, ~80 lines, strict: rejects unknown fields). Revisit if we need generated OpenAPI | None |
| Web admin | React + Vite SPA, CSS (Tailwind optional); own i18n/RTL helpers | React only |
| Mobile | React Native (Expo), `expo-sqlite` + outbox for offline | Foundation (case 3) |
| Signage | Fullscreen PWA in a thin Android TV / Fire TV wrapper | None |
| Prayer times | `adhan` (vendored if needed), `Intl` islamic-umalqura | Justified (case 2) |
| Payments | `payments` interface over Stripe Connect, Billing, ACH | Cannot be built (case 1) |
| Messaging | `messaging` interface over an SMTP/email API, an SMS carrier, WhatsApp Cloud API, APNs/FCM | Cannot be built (case 1) |
| Observability | **Built in-house**: structured JSON logs to stdout, errors and product events in our own tables | None at start; add crash reporting for mobile only if needed |
| Feature flags | **Built in-house**: a table and a function | None |
| Tests | Vitest, `dependency-cruiser` for boundaries, real Postgres in CI | Dev only |
| Hosting | One managed Postgres, one container host, a CDN in front of widgets | Case 1 |

Dropped from the earlier draft: Zod, Supabase, pg-boss, Next.js, next-intl, shadcn/ui, Resend, Twilio, Sentry, PostHog, Turborepo (`pnpm -r` is enough until builds are slow).

## 2. Repo layout and dependency rules

```
apps/
  masjid-web/  school-web/  masjid-mobile/  school-mobile/  signage-player/  api/
packages/
  auth/  org/  payments/  messaging/  ui/  config/
  masjid-domain/  school-domain/        # product business logic
  db/                                   # schema, migrations, generated types
```

**Rules**
1. **Dependencies point down only:** `apps` -> `*-domain` -> `auth/org/payments/messaging` -> `db`. Never the reverse.
2. **`masjid-domain` and `school-domain` never import each other.** They talk through shared packages or events. This is what keeps the two products separable and lets the shared layer stay shared.
3. **Shared packages hold no product logic.** `payments` knows about charges, subscriptions and payouts, not donations or tuition.
4. **One module, one public entry point** (`index.ts`). No deep imports across packages (`dependency-cruiser` fails the build on violations).
5. **Modular monolith first.** Modules (prayer-times, donations, membership, attendance, fees, hifz...) are folders with their own routes, services, queries and tests. Extract a service only when a measured bottleneck or team boundary demands it.

## 3. Multi-tenancy and data

1. Every tenant table has `org_id NOT NULL` and an **RLS policy**. A table without a policy fails the CI check (a test that queries `pg_tables` and asserts RLS is on).
2. Hierarchy is modelled explicitly: `organization -> masjid | school -> campus/program`. Regional and master-admin access is a role on the parent, never a bypass of RLS.
3. **Money is integer minor units + currency code.** Never floats. Ledger-style tables (`transactions`) are **append-only**; corrections are new rows (refund, reversal), never updates.
4. **Migrations are forward-only, reviewed SQL files**, one per change, applied by CI. No manual production edits. Destructive changes use expand -> migrate -> contract over at least two releases.
5. Use constraints, not app code, for invariants: `CHECK`, `UNIQUE`, `FOREIGN KEY`, exclusion constraints for **room-booking conflicts**.
6. Use soft delete only where history matters (donors, students, members). Personal-data deletion requests are handled by an anonymise routine, tested.
7. Every table has `id` (UUID v7), `created_at`, `updated_at`, `created_by`. Sensitive reads (student records) write to an **audit log**.
8. Index every foreign key and every `WHERE`/`ORDER BY` in a hot query. Pagination is **cursor-based**, never offset, on lists that can grow.

## 4. API and contracts

1. **Schema first.** Zod (or valibot) schemas in a shared package validate all input at the boundary and generate types and OpenAPI. No unvalidated input reaches a service.
2. Public REST API is **versioned** (`/v1`). Never change a released response shape; add fields, deprecate, then remove in `/v2`.
3. **Idempotency keys** on every write that touches money or sends a message. Retries must be safe.
4. **Webhooks (Stripe, SMS and WhatsApp carriers) are verified, stored raw, deduplicated by event ID, then processed asynchronously.** A handler failure must never lose the event.
5. Errors use one typed shape (`code`, `message`, `details`). Services throw typed domain errors; only the API layer maps them to HTTP.
6. Rate limit public endpoints and widgets; require an API key plus per-org scopes for the public API.
7. **Prayer times:** the masjid's admin-set time is the single source of truth. All channels (app, widget, push, signage) read from **one function** `getTimesForMasjid(masjidId, date)` in one package. Never recompute elsewhere. This is the fix for the known "widget differs from app" complaint, and it has golden-file tests (see §9).

## 5. Reliability

1. **Core read paths degrade gracefully.** Prayer times, widgets and signage are served from a CDN-cached static JSON snapshot rebuilt on change. The backend can be down and the masjid's screens and website still work.
2. **Offline by design** where the PRD requires it: signage (7 days cached), app (current day), teacher attendance (outbox with replay). Sync conflicts resolve by documented rule (last-write-wins by server time, except attendance, which merges per student/date).
3. **Background jobs are idempotent, retried with backoff and dead-lettered**, with an alert when the dead-letter queue is non-empty. Scheduled reminders must be computed from stored times, not an in-memory timer.
4. **Timeouts on every external call** (Stripe, carriers, Meta). Circuit-break or fail fast. No unbounded retries in a request path.
5. **Payments:** Stripe is the source of truth for payment state; our DB mirrors it via webhooks. A nightly reconciliation job compares both and alerts on drift.
6. Environment parity: dev, staging, production use the same infra shape. **Feature flags** (our own table) gate risky releases; every flag has an owner and a removal date.
7. **Backups:** point-in-time recovery on, and a **restore drill every quarter** (an untested backup is not a backup).
8. Define **SLOs** from the PRD (core reads 99.95%, dashboard p95 < 2s, push within 60s) and alert on burn rate, not on every blip.
9. Time handling: store UTC, store the masjid/school IANA time zone, convert at the edge. DST bugs are a class of prayer-time bug; test them.

## 6. Security and privacy

1. **Secrets** only in the platform secret manager; never in the repo. Secret-scanning in CI.
2. **Browser sessions are HttpOnly, SameSite=Lax cookies** (`__Host-` prefixed and Secure over https); the token is never in a response body or in storage the page can read. Cookie-authenticated writes need the `x-requested-with: web` header and a matching `Origin` (ADR 0006). Bearer tokens are for non-browser clients only.
3. Auth (built in-house, so the highest-risk code we own): scrypt hashing (Argon2id via `crypto.argon2` once we run Node 24.7+), DB-backed sessions that can be revoked, login rate limiting and lockout, constant-time comparisons, MFA required for admin and finance roles. **Auth changes need two reviewers and a security-focused test suite.** **Authorisation is checked in the DB (RLS) and again in the service**; never trust the client.
4. **Never store card data.** Stripe Elements/Checkout only. Keep PCI scope at SAQ-A.
5. Student data (minors) is classified **restricted**: encrypted at rest, scoped by school and role, every staff read audited, no student PII in logs, analytics or error reports.
6. Logs and error records **scrub PII** by default (allow-list fields, not deny-list).
7. Dependencies: Dependabot/Renovate, lockfile committed, `pnpm audit` fails CI on high severity. Pin GitHub Actions by SHA.
8. File uploads: type and size limits, virus scan, private bucket, signed URLs with expiry.
9. Rate limit and CAPTCHA the donation form to stop card-testing abuse.

## 7. Code quality and maintainability

1. **TypeScript `strict`, no `any`** in source (`packages/quality` fails the build; use `unknown` and narrow, or a row interface). `noUncheckedIndexedAccess` and `erasableSyntaxOnly` on.
2. **`pnpm check` must pass** before merge: `tsc --noEmit`, dependency boundaries, the production build, and all tests including the repository rules in `packages/quality` (ADR 0015). No ESLint or Prettier: their rules that matter are tests, and formatting is not enforced.
3. Functions do one thing; files stay under ~300 lines; no circular imports (`madge`/dependency-cruiser in CI).
4. **No abstractions with one implementation, no config for values that never change** until a second use exists (rule of three).
5. Business logic is **pure functions** where possible (fee proration, Hijri offsets, late-payment rules, hifz progress). They take data in and return data out, so they are trivially testable.
6. Naming follows the domain language from the PRDs: `iqamah`, `sabaq`, `sabqi`, `manzil`, `musalla`, `fitra`. Don't invent synonyms.
7. **Conventional commits, small PRs (< ~400 lines), one reviewer minimum**, CODEOWNERS on `packages/payments`, `packages/auth`, `packages/db`.
8. Every non-obvious decision gets a short **ADR** in `docs/adr/` (context, decision, consequences). Reversing a decision means writing a new ADR.
9. Comments explain **why**, not what. A known shortcut is marked `ponytail:` with its ceiling and upgrade path, and reviewed each quarter.
10. Dead code and stale flags are deleted, not commented out.

## 8. Scalability

1. Stateless API and web processes; all state is in Postgres, object storage or the CDN. Any instance can be killed at any time.
2. **Read-heavy traffic goes to the CDN** (widgets, prayer times, signage manifests). Writes are low-volume admin actions.
3. Scale order: indexes and query fixes -> connection pooling (PgBouncer) -> read replica for reports -> caching hot queries -> partitioning large tables (`transactions`, `attendance`, `notifications`) -> only then extract a service.
4. **Reports and exports run as async jobs**, off the OLTP path, and deliver a file. No 30-second HTTP requests.
5. Push and message sends are **fanned out in batches through the queue**; a 10,000-user Fajr reminder must not run in one loop.
6. N+1 queries are bugs. Run a query-count assertion in integration tests for list endpoints.
7. Load-test before each public launch phase (k6): the Fajr push spike, donation spike at Ramadan and Jumu'ah, and signage polling at 10k screens.

## 9. Testing

**Automate-first.** The goal is fast development with no routine manual testing: if something had to be checked by hand once, it becomes a test before the work is called done.
- Every change ships with tests; `pnpm check` (typecheck, boundaries, all tests) must be green before commit. CI runs the same command.
- **A bug fix starts with a failing test** that reproduces it; manual testing is for exploring new UI and devices, never for regression.
- Run `pnpm test:watch` while developing. The whole suite runs in seconds because it hits a real local Postgres, not mocks.
- **Mutation check for security-critical code** (RLS, auth, money): break the rule on purpose and confirm a test fails. A test that cannot fail is worthless. (Done for RLS and auth; it found a missing concurrency test.)
- **Edge-case matrices over single cases:** prayer times run across cities x seasons x methods, which found a real polar-latitude bug.
- **Drift guards** compare things that must stay in sync (TypeScript method list vs SQL constraint).
- **One end-to-end journey test per product** (`apps/masjid-web/test/journey.test.tsx`) drives the real UI against the real API and database with no mocks. When a flow changes, update that test instead of clicking through by hand.
- **UI tests assert roles and labels** (`getByRole`, `getByLabelText`), which doubles as an accessibility check; every form control must have a label.
- **Languages (ADR 0007):** every user-facing string goes through `t()`; Arabic and Urdu are complete by type, and tests fail on untranslated or English-leaking screens. Use CSS logical properties; put `dir="ltr"` on emails, codes and URLs.
- Flaky tests are bugs: fix the cause (e.g. the shared-role race), never retry-until-green.

Test the logic that would hurt if it broke. No coverage-percentage theatre.

| Level | What | Rule |
|---|---|---|
| Unit | Pure domain logic: money, proration, prayer-time rules, hifz progress, role checks | Required for any branching logic |
| **Golden files** | Prayer times for fixed masajid/dates/methods, incl. DST changeover and high latitudes | A change in output fails CI and needs explicit approval |
| Integration | API + real Postgres (a CI service container), with **RLS tests**: tenant A can never read tenant B | Runs on every PR |
| Contract | Stripe and carrier webhooks replayed from recorded fixtures, duplicate and out-of-order events | Required for payment and messaging code |
| E2E | 5 to 8 critical flows only: signup -> set times -> widget updates; donate -> receipt; take attendance offline -> sync; enrol -> invoice -> pay | Playwright (web), Maestro (mobile) |
| Accessibility and RTL | axe in CI; screenshot tests for Arabic/Urdu layouts | Blocks release on serious violations |

Flaky tests are fixed or deleted within a week. A bug fix starts with a failing test.

## 10. CI/CD and operations

1. Pipeline: install -> typecheck -> boundaries -> quality rules -> unit -> integration -> build -> E2E on preview -> deploy. **Only changed packages build and test** (`pnpm --filter ...[origin/main]`).
2. Every PR gets a **preview environment** with a seeded demo masjid and school.
3. Deploys are automatic to staging, one click to production, **backward-compatible with the previous version** so rollback is safe. DB migrations ship before the code that needs them.
4. Mobile: staged rollout (5% -> 25% -> 100%) and OTA updates for JS-only fixes. A minimum-supported-version check lets us force-upgrade if an API is retired.
5. **Observability:** structured JSON logs with `request_id` and `org_id`, errors in our own table, tracing on payment and push paths. Each alert has a runbook link.
6. On-call (even if it's one person): severity levels, an incident template and a blameless post-mortem for anything that lost money, data or prayer-time accuracy.

## 11. Definition of done

A change is done when:
- [ ] It passes the CI pipeline with no new warnings
- [ ] Logic has a test; money, auth and RLS changes have explicit tests
- [ ] New tables have RLS, indexes and an audit decision
- [ ] New input is schema-validated; new writes are idempotent where needed
- [ ] No PII added to logs or analytics
- [ ] Accessibility and RTL checked for UI changes
- [ ] Docs/ADR updated if a decision or public contract changed
- [ ] Rollback path is known

## 12. Rules the team must not break (the short list)

1. Never bypass RLS or query across tenants without an explicit, audited admin path.
2. Never use floats for money, or update a ledger row.
3. Never compute prayer times outside `getTimesForMasjid`.
4. Never process a webhook synchronously without dedup and verification.
5. Never let `masjid-domain` and `school-domain` import each other.
6. Never store card data, secrets or student PII in the wrong place.
7. Never ship a migration you can't roll forward from.
