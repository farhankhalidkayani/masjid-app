# 0003 In-house authentication

**Status:** accepted 2026-11-19 (follows ADR 0001)

**Decision:** `packages/auth` implements sign-up, email verification, login, sessions, password reset/change and TOTP MFA with recovery codes. No auth vendor and no new npm dependencies (Node `crypto` only).

- **Passwords:** scrypt (N=2^17, r=8, p=1, OWASP minimum), NFKC-normalised, params stored in the hash so cost can rise; rehash on login. Argon2id is preferred but `crypto.argon2` needs Node 24.7+ and we run 22. Switch when we upgrade; hashes carry an algorithm prefix so it is a rolling migration.
- **Sessions:** random 256-bit bearer token; only its sha256 is stored. Absolute (30 d) and idle (7 d) expiry, revocable, `mfa_verified` flag. Password reset revokes all sessions; change keeps the current one.
- **One-time tokens** (verify email, reset): hashed, expiring, single-use, newest voids older. Reset checks password strength before consuming the link.
- **Throttling:** 5 failures per 15 min locks `login:<email>` (also for unknown emails, so lockout does not reveal accounts) and `mfa:<user>`. Unknown emails still run a dummy hash to equalise timing. Sign-up and reset requests answer identically for known/unknown emails.
- **MFA:** RFC 6238 TOTP (SHA-1, +/-1 step) with an atomic replay guard in SQL; secret sealed with AES-256-GCM; 10 single-use recovery codes stored as hashes.
- **Storage boundary:** auth tables have no grants for `platform_app` and a deny-all RLS policy. Access is only via SECURITY DEFINER `auth_*` functions. The credential hash is not in `users` because org-mates can read `users`.

**Known limits (ponytail):**
- Email-keyed lockout lets an attacker lock a victim out for 15 min; add per-IP limits at the API layer.
- scrypt uses ~134 MB per hash: concurrent hashing is capped by a gate (4 at once, 64 queued, then `BusyError` -> 503); see ADR 0004.
- `auth_*` functions take explicit user ids, so any code running as `platform_app` can call them. Only `packages/auth` may; do not expose them elsewhere.
- No breached-password list, no MFA disable/regenerate-codes flow, no key rotation for the sealing key, no WebAuthn/passkeys.
- The API layer still has to enforce "MFA required for admin and finance roles" using `Session.mfaVerified`.

**Review:** changes under `packages/auth` and `packages/db/migrations/*auth*` need two reviewers.
