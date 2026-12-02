# 0005 Web admin: React + Vite, in-house everything else

**Status:** accepted 2026-11-19

**Decision:** `apps/masjid-web` is a React SPA built with Vite. Runtime dependency: `react`, `react-dom` only. Router, form handling, API client and state are in-house (about 100 lines of router/hooks). Time entry uses the native `<input type="time">`; the time-zone picker is a native `<datalist>`. Dev/test only: `vite`, `@vitejs/plugin-react`, `jsdom`, `@testing-library/react` (+ `dom`). Bundle: ~75 kB gzipped.

- **Permissions come from the server.** `GET /v1/orgs` returns each org's `role`, `permissions` and `mfaRequired`; the UI never re-implements the role matrix. UI gating is convenience only: the API and RLS still enforce.
- **Contract restated, not imported.** The browser bundle must not pull in server code, so `src/api.ts` restates the API types. Rule `web-bundle-never-imports-server-code` (dependency-cruiser) enforces this; `test/drift.test.ts` fails if the restated constants (methods, prayers, roles, permissions) drift; the journey test runs the real client against the real API.
- **Security posture:** strict CSP in `index.html` (no inline script, no eval, `frame-ancestors 'none'`), no `dangerouslySetInnerHTML`, session held in an HttpOnly cookie (ADR 0006). The server error messages are mapped to friendly text; raw server text is never shown for 5xx.
- **Dev:** `pnpm --filter @platform/masjid-web dev` proxies `/v1` and `/widget.js` to the API (same-origin, no CORS).

**Testing:**
- `logic.test.ts` (pure logic), `client.test.ts` (API client edge cases: network errors, proxy 502 pages, sign-out only on rejected sessions), `drift.test.ts`.
- `app.test.tsx`: UI behaviour with a fake API (session gate, permissions, double-submit, error messages, label/a11y checks on every form).
- `journey.test.tsx`: the whole product with no mocks, real UI -> real API over HTTP -> real Postgres, 16 steps: sign-up, email verification, sign-in, org, enrol 2FA, masjid, times, widget data, member roles, read-only volunteer, tenant isolation by URL guessing. Replaces manual click-through testing.
- Tests found and fixed: a "Saved." message that vanished on re-render, a two-factor nudge shown to roles that do not need it, hints that polluted accessible names, and a double-submit guard that was only effective via the disabled button (now a synchronous ref, mutation-verified).

**Known limits (ponytail):**
- No QR code for two-factor enrolment (the key is typed into the app); no passkeys.
- Single locale (English), no RTL layout yet (the PRD requires Arabic/Urdu); no loading skeletons; no offline support.
- Only today's times are editable/shown; no Jumu'ah or seasonal schedules; no password-change or member-removal screens; no pagination.
- Layout is checked by eye on desktop and a 390 px frame, not by automated visual tests.
- jsdom is pinned to 26.x because newer majors need Node >= 22.22 (this machine runs 22.13).
