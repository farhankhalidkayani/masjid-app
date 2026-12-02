# 0012 Integration seams: email and payments

**Status:** accepted 2026-11-20 (follows ADR 0001: vendors sit behind our own interfaces)

## Email (`packages/messaging`)
- **No vendor SDK.** An in-house SMTP client (`createSmtpMailer`) works with any relay: your provider's SMTP host or your own server. Choosing a provider later is only configuration: `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM` (see `apps/api/.env.example`).
- **Protocol:** EHLO, STARTTLS (RFC 3207) or TLS from the first byte (port 465), AUTH PLAIN/LOGIN, MAIL/RCPT/DATA with dot-stuffing, timeouts everywhere, errors carry the server's code and never include credentials. **Credentials are never sent over an unencrypted connection** (refused unless a test opts out), and an untrusted certificate is refused.
- **Injection-proof messages:** addresses are validated strictly, any CR/LF/NUL in an address or subject is refused before a connection is opened, non-ASCII subjects use RFC 2047 words (never split mid-character), and the body is UTF-8 base64 so no body byte can be mistaken for protocol syntax.
- **Tested against a fake SMTP server** that records the conversation: plain, AUTH (PLAIN and LOGIN, wrong password), STARTTLS and implicit TLS with a generated certificate (these tests assert they really run; an earlier version silently skipped them), recipient rejected, refusing greeting, silent server (timeout), connection dropped mid-delivery, nothing listening, concurrency, Arabic/Urdu round trip.
- **Localised emails** (en/ar/ur; the Arabic and Urdu are drafts needing native review): the page sends its language (`lang`, else `Accept-Language`, else English).
- **Delivery behaviour in auth:** a failing mail server never breaks sign-up or reset and never changes the response (no account enumeration); at most 5 emails per address per hour; signing up again with an *unverified* address re-sends the link without changing the password (no account takeover); verified addresses get nothing.
- **Config:** SMTP settings are validated at boot; production requires them. Without `SMTP_HOST` (development) emails are printed to the log.

## Payments (`packages/payments`)
The processor itself is still to be chosen. This package fixes the shape so an adapter only implements two methods, `createCheckout` (idempotent) and `parseWebhook` (verify and parse), and everything around them is already built and tested:
- `processWebhook`: verify the signature first (an unauthenticated request touches no state), claim the event id so a duplicate or concurrent delivery is processed once, run the handler, and on failure release the claim and answer 500 so the provider retries.
- `pgEventStore` + migration 0010 (`webhook_events`, definer functions, no direct table access).
- A fake provider with the usual `t=<timestamp>,v1=<HMAC-SHA256>` scheme: constant-time comparison, a 5-minute replay window, shape validation. It doubles as the reference for what a real adapter must do.
- A vendor SDK or REST call lives only inside an adapter file (`ARCHITECTURE.md` section 0); product code imports these types only.

**Mutation-verified:** removing header validation, the TLS requirement for credentials, the replay window, the claim release, or the per-address mail cap each fails tests.

**Limits:** no mail queue or retry (a failed send is logged and dropped; the user can request again), no HTML emails or attachments, no bounce handling, no DKIM signing here (set up SPF/DKIM/DMARC at the relay), no real payment adapter yet, no refunds/disputes flow, no push notifications (need the mobile app and APNs/FCM).

## Update 2026-11-20: Resend is the chosen mail provider

`createResendMailer` (packages/messaging/src/resend.ts) implements the same `Mailer` interface over Resend's REST API with `fetch` (no SDK, no new dependency; ARCHITECTURE section 0). Set `RESEND_API_KEY` (`re_...`) and `MAIL_FROM` (an address on a domain verified in Resend); setting `SMTP_HOST` as well is a startup error, and production requires one of the two. The SMTP client stays as a provider-neutral fallback. Recipient and subject are validated before any request (no header or recipient injection), requests time out after 10 s, and error messages carry the status and Resend's reason but never the key or the recipient. Tested against a local HTTP fake of the API, including timeouts, 4xx/5xx and non-JSON errors.

**Before going live (your side):** create a Resend account, verify the sending domain (SPF/DKIM DNS records), create an API key, set the two variables. **Limits:** no retries or bounce/complaint webhooks yet (a failed send is logged and the user can request the email again); no per-send idempotency key.
