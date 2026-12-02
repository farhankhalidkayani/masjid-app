# 0016 Email invitations to an organisation

**Status:** accepted 2026-11-20 (extends ADR 0002 and ADR 0012)

**Problem:** `add_member_by_email` only worked for people who already had an account (and told admins whether an address was registered). Real onboarding of a treasurer or volunteer needs "invite this address".

**Decision:** `org_invites` (migration 0012) plus three SECURITY DEFINER functions, with the same role rules as adding a member (admins invite any role except owner; only owners invite or revoke owner invitations).
- **Token:** 256 random bits, emailed once as `/accept-invite?token=...`; only its SHA-256 is stored; the API response never contains it. Seven-day expiry.
- **Redeem:** `accept_org_invite` needs a signed-in user whose **verified** email is the invited address. Every failure (unknown, used, expired, wrong account, unverified) is the same 404, so a token cannot be probed. An existing member keeps their role (an invitation never changes it).
- **One open invitation per address per organisation**; inviting again replaces it (the old link dies). At most 50 open per organisation (429 `too_many_invites`). Create, revoke and accept are written to the audit log.
- **Email:** new `org_invite` template (en/ar/ur, Arabic and Urdu are drafts like the rest), localised from `Accept-Language`. If the relay fails the invitation is still saved and the response says `emailed: false` so the admin can revoke and retry. `createApp` takes an optional `mailer` (default: console, development).
- **UI:** the Members screen now invites by email (the old "add existing account" stays as a secondary button), lists pending invitations with revoke, and `/accept-invite` works signed in or out (signed out it asks to sign in and stays on the link).

**Verification:** 10 API tests plus 7 UI tests plus a full-stack journey step; six deliberate breakages of the SQL (email match, expiry, verified check, owner rule, role overwrite, cap) were each caught. Writing the template test found a real bug (an organisation named "{link}" had its name replaced by the link), fixed with single-pass substitution.

**Limits (ponytail):** no resend button (invite again to replace and resend); no per-address email cap on invitations beyond the 50-open limit and the global API rate limit; a person who signs up after being invited must open the link again after verifying; the page does not show which organisation the link is for before accepting.
