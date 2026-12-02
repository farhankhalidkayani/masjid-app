# 0006 Browser sessions: HttpOnly cookie + CSRF protection

**Status:** accepted 2026-11-19 (supersedes the `sessionStorage` token noted in ADR 0005)

**Context:** a bearer token kept in `sessionStorage` can be read and exfiltrated by any script that runs on the page (XSS). The admin will handle money and minors' data.

**Decision:**
- A browser signs in with the header `x-requested-with: web`. The API then sets the session as a cookie (`sid`, `HttpOnly`, `SameSite=Lax`, `Path=/`, 30-day max age; `Secure` and the `__Host-` prefix when `PUBLIC_URL` is https) and returns `{ mfaRequired }` with **no token in the body**. The web app stores nothing.
- Cookies are sent automatically, so cookie-authenticated unsafe requests (anything but GET/HEAD/OPTIONS) must carry `x-requested-with: web` (a custom header a cross-site page cannot send without a CORS preflight, which the API never grants) and, when the browser sends `Origin`, it must equal `PUBLIC_URL`. Violations return 403 `csrf`. Web login is held to the same rule (no cross-site login).
- Clients without the header (mobile apps, scripts) still get the token in the body and use `Authorization: Bearer`; they are not exposed to CSRF and need no header. A bearer header wins over a cookie.
- Logout clears the cookie and revokes the session server-side. When the server rejects a session (expired, revoked, password reset elsewhere) the client raises a `session-expired` event and the UI returns to sign-in.
- Same-origin by design: the dev server proxies `/v1` to the API, and production must serve the app and API from the same origin (or add a CORS allowlist with credentials, which is a deliberate later decision).

**Verification:** API tests cover every rule above and were mutation-checked (removing the CSRF check, `HttpOnly`, the Origin check, or leaking the token in the body each fails tests). The journey test runs the real UI with a browser-like cookie jar and asserts that no token exists in `sessionStorage`, `localStorage` or `document.cookie`. The real-process smoke test checks the cookie over a real socket.

**Known limits (ponytail):**
- `Max-Age` is fixed at 30 days and only mirrors the auth session TTL; the server-side expiry is authoritative.
- `SameSite=Lax` still sends the cookie on top-level cross-site GET navigations; no state-changing GET routes exist and a test-free rule keeps it that way: **never change state on GET**.
- No CSP reporting endpoint; no per-session CSRF token (the header + Origin check is sufficient for same-origin SPAs).
