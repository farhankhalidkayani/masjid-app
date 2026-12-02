# 0004 API on Hono with in-house validation

**Status:** accepted 2026-11-19

**Decision:** `apps/api` is a Hono app (`createApp({ pool, auth })`), tested in-process with `app.request()` against real Postgres, so no server or port is needed. Request bodies are validated by a small in-house module (`validate.ts`) that rejects unknown fields. Zod is not used (ADR 0001).

- **Permissions:** a route's role check (`can(role, permission)` in `@platform/org`) runs before the query; RLS remains the backstop. `org.test.ts` proves the TypeScript matrix and RLS agree for every role.
- **MFA:** owner, admin and finance roles get 403 `mfa_enrollment_required` until they enrol; a session with MFA enabled but unverified gets 401 `mfa_required` on everything except the MFA endpoints, `/v1/me` and logout.
- **Existence is not leaked:** no access to an org or masjid answers 404, not 403.
- **Errors:** one shape `{ error: { code, message, details? } }`; unexpected errors return a generic 500 with a request id while the detail is logged server-side.
- **Public widget endpoint** (`/v1/public/masjids/:slug/times`) is unauthenticated, CORS-open and cacheable (`max-age=60`); it reads through `public_masjid()` and shares `dayView()` with the member endpoint so both always agree.
- **Bearer tokens** in the `Authorization` header for now; the web admin will move to an httpOnly cookie when it is built.

**Known limits (ponytail):**
- No CORS for authenticated routes yet, no OpenAPI document, no pagination (lists are small today).
- Members can only be added if the user already exists; email invitations come later.

**Server (added later the same day):**
- `src/server.ts` is a ~40-line Node `http` <-> Fetch adapter (replaces `@hono/node-server`). When a response is sent before the request body is fully read (e.g. 413), it closes the connection; without that, leftover bytes wedged the next request on a keep-alive socket. Found by a test, regression-tested over 20 rounds.
- `src/config.ts` validates every environment variable at boot and reports all problems at once. Production refuses to start until a real mail provider exists.
- `src/main.ts` runs under Node's built-in type stripping (`pnpm --filter @platform/api start`), no bundler. `erasableSyntaxOnly` makes the compiler reject syntax Node cannot strip.
- `GET /healthz` checks the database; `GET /widget.js` serves the embeddable widget.
- `test/smoke.test.ts` boots the real process and drives a sign-up -> verify -> login journey over HTTP, catching what in-process tests cannot (ESM extensions, CJS interop, boot config).

**Widget (`public/widget.js`):** dependency-free, renders in a shadow root, escapes every API value, no `eval`/innerHTML of raw data. Tested against the real `dayView` output (contract test) and for XSS.

**Rate limiting and overload (added later):** per-client-address fixed-window limits (`auth` 10/min shared by login, sign-up, password reset/forgot and MFA codes; `verify` 20/min; `public` 120/min; `api` 600/min; health and `widget.js` unlimited), answering 429 `rate_limited` with `Retry-After`. The client address is set by the server adapter from the socket, or from the last `X-Forwarded-For` hop only when `TRUST_PROXY=true`; any client-supplied `x-client-ip` is overwritten. Password hashing runs behind a gate (4 at once, 64 queued, then 503 `busy` + `Retry-After: 5`) so concurrent logins cannot exhaust memory. Limits are in-memory per process (ponytail: use a shared store with several instances) and bounded against key floods. Email-keyed lockout (ADR 0003) still lets an attacker lock a victim out for 15 minutes; the per-IP limit makes that harder but not impossible.

Dependency: `hono` (small, zero dependencies).
