# 0015 Code-quality gates as tests (no ESLint, no Prettier)

**Status:** accepted 2026-11-20 (follows ADR 0001)

**Problem:** `ARCHITECTURE.md` promised "no `any`" as a lint error, but there was no linter, and the policy is to keep dependencies minimal. A rule nobody enforces is only a wish.

**Decision:** the rules that matter live in `packages/quality/test/quality.test.ts` and run with `pnpm check` and in CI. It needs no dependency: it walks the repository and applies a regular expression per rule (after stripping comments), and every rule names the few files allowed to break it, so an exception is a visible, reviewed change.

Rules enforced today:
- **Type safety:** no `any` in source (tests may); no `@ts-ignore`/`@ts-expect-error`/`@ts-nocheck`; every package and app has a `typecheck` script so it joins `pnpm -r typecheck`.
- **Hygiene:** no `.only`/`fdescribe`/`fit`/`debugger`; `console.*` only in entry points, the development mailer and default loggers; `process.env` only in the config loader, entry points and the test-database helper; no `Math.random` in source (use `node:crypto`); no committed secrets (AWS, Stripe live, private keys, Slack/GitHub tokens) and no `.env` files.
- **Browser safety:** nothing evaluates strings as code; no `dangerouslySetInnerHTML` or `innerHTML =` in React code and `innerHTML` confined to the widget; the signage player never touches HTML APIs; browser storage only for the language choice and never `document.cookie` (sessions are HttpOnly); every request from the admin goes through the API client (CSRF header, error handling).
- **Server safety:** the client-address header is set only in the server adapter; no SQL built by interpolating request values; shared packages never import the web app and the web bundle never imports server packages (also enforced by dependency-cruiser).
- **The written record:** migrations numbered 0001.. with no gaps; ADRs numbered without gaps and each with a status; every migration that creates a table turns on row-level security for it.

**Verification:** the detectors have their own tests (comments and prose are not mistaken for code; a rule that scans nothing would pass forever, so a test asserts the scan sees the expected files). One violation of each kind was planted in throwaway files and every rule failed on its own, then the files were removed.

**Cleanup done with it:** the 20 `any`s in source (pg row mappers, a generic constraint, parsed webhook JSON) became explicit row interfaces and `unknown` with narrowing.

**Limits (ponytail):** regex rules, not a parser, so they can miss exotic forms (an `any` hidden behind a type alias, `Function`, string-built code in unusual shapes) and the comment stripper is crude (a `//` inside a regex or template can confuse it); the SQL-interpolation rule only flags obvious shapes; formatting (Prettier) is not enforced; accessibility lint (jsx-a11y) is covered by tests that require labels instead. If a rule needs real syntax awareness, use the TypeScript compiler API in the same package before adding a linter.
