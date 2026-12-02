# 0001 Minimal third-party dependencies

**Status:** accepted 2026-11-19

**Context:** The product handles donations and minors' data. Every dependency adds security surface, upgrade work and lock-in. The team is small, so the maintenance burden of what we build is also real.

**Decision:** Build in-house unless the dependency is (1) an external service or platform we cannot be, (2) correctness/security-critical and well audited, or (3) a foundation framework. Wrap every vendor behind our own interface. New dependencies need an ADR. Full policy: `ARCHITECTURE.md` section 0.

**Consequences:**
- Dropped Supabase, pg-boss, Next.js, Sentry, PostHog and similar. Auth, realtime, jobs, storage wrapper, logging and flags are ours.
- More up-front work (auth roughly 2 to 3 weeks including MFA, reset and rate limiting), less vendor risk, no vendor pricing exposure.
- Auth is now our highest-risk code: two reviewers and security tests required.
- Revisit if a built component costs more to maintain than the dependency it replaced.
