# Deploying

One container image serves everything (the API, the built web app, the widget and the signage player) on one origin. You need a Postgres 17
database, a place to run the container, and a TLS-terminating reverse proxy in front of it.

## 1. Build and check the image

```sh
docker build -t platform .
IMAGE=platform sh scripts/smoke-image.sh            # starts a throwaway stack, runs the black-box checks, removes it
SMOKE_BROWSER=1 IMAGE=platform sh scripts/smoke-image.sh   # also opens the app in a real Chrome (content security policy)
```

CI (`.github/workflows/ci.yml`) runs the full check, the browser end-to-end run and this image smoke test on every push.

## 2. Configure (an env file, never committed)

| Variable | Required | What |
|---|---|---|
| `POSTGRES_PASSWORD` | compose only | Password of the `postgres` superuser (used by the migration step only) |
| `APP_DB_PASSWORD` | yes | Password of the `platform_app` role the app connects as (not a superuser, cannot bypass row-level security) |
| `AUTH_SECRET_KEY` | yes | 64 hex characters (`openssl rand -hex 32`). Seals two-factor secrets. **Losing it locks everyone out of 2FA; keep a copy.** |
| `PUBLIC_URL` | yes | `https://your-domain` (no path, no trailing slash). Cookies are `Secure` and `__Host-` prefixed on https |
| `RESEND_API_KEY` + `MAIL_FROM` | one mail provider | Resend key (`re_...`) and a sender on a domain verified in Resend; or `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM` instead. Production refuses to start with neither |
| `STRIPE_SECRET_KEY` + `STRIPE_WEBHOOK_SECRET` | for online payments | Both or neither. A test key is refused in production |
| `DONATION_CURRENCY` | no | Three letters, default `USD` (one currency for the whole platform) |
| `TRUST_PROXY` | behind a proxy | `true` only when your own reverse proxy sets `X-Forwarded-For`; otherwise rate limits see the proxy's address |
| `REQUIRE_MFA` | no | `true` (default): owner, admin and finance must turn on two-factor before using their organisation. `false` makes it optional: private trials only, set it back to `true` before real member or donor data goes in |
| `REMINDER_JOB` | no | `off` stops the overdue-fee reminder job in a process (run it in exactly one if you scale out; it is also safe in several) |
| `PORT` | no | Default 3000 |

Startup validates everything and prints every problem at once.

## 3. Run

```sh
docker compose -f compose.prod.yaml --env-file prod.env up -d --wait
```

The `migrate` step runs first (forward-only SQL migrations, one transaction each; it also sets the `platform_app` password), then `app`
starts. Health: `GET /healthz` (answers 200 only while the database does). The container has a built-in health check.

Put a reverse proxy in front for TLS (Caddy is the shortest: `your-domain { reverse_proxy app:3000 }`). Forward `X-Forwarded-For`, set `TRUST_PROXY=true`.

## 4. After the first start

1. Sign up in the browser, create your organisation, turn on two-factor, create the masjid or school.
2. Resend: verify your sending domain (SPF/DKIM DNS records), create a key, set `RESEND_API_KEY` and `MAIL_FROM`, restart. Sign up with a real address to confirm the email arrives.
3. Stripe: add a webhook endpoint `https://your-domain/v1/webhooks/stripe` with events `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`, `charge.refunded`; copy its signing secret; set both Stripe variables; make one test-mode payment (card 4242 4242 4242 4242) before going live.
4. Have the Arabic and Urdu texts reviewed by native speakers before real users see them.

## Render free tier with Neon

`render.yaml` describes one free web service built from `platform/Dockerfile`, using a Neon Postgres database. No email provider and no Stripe yet.

1. **Neon:** create a project (Postgres 17 is fine). From the connection details copy the **direct** connection string (turn the "Connection pooling" switch off, so the host has no `-pooler`). It ends in `?sslmode=require`. The pooled endpoint is wrong for this app: it relies on per-connection settings and advisory locks that a transaction pooler breaks.
2. **Render:** create the service from the repository (New > Blueprint with path `platform/render.yaml`, or the API). Values:
   - `DATABASE_ADMIN_URL` and `DATABASE_URL`: the same Neon direct string in both.
   - `AUTH_SECRET_KEY`: the output of `openssl rand -hex 32`. Keep a copy: changing it signs everyone out.
   - `PUBLIC_URL`: `https://<service-name>.onrender.com`, set once Render shows the address (then redeploy).
3. On each start the container first runs the migrations (idempotent), then the server. Check `<PUBLIC_URL>/healthz`.

**Database roles:** the migrations create the restricted `platform_app` role and give it the generated `DATABASE_APP_PASSWORD`; the app swaps its name and password into the owner's string before connecting, so it never runs as the owner and row-level security always applies. Neon's default role may create roles, which the first migration needs. Trade-off against `compose.prod.yaml`: the owner's string is visible in the service's environment.

**Without email (`MAIL_LOG_ONLY=true`):** production normally refuses to start with no mail provider. This explicit switch prints every email to the service log instead, and nobody receives it. Signing up needs the emailed verification link, so read it from the Render log (search for the address). Fine for a private pre-launch; set `RESEND_API_KEY` and `MAIL_FROM` and remove `MAIL_LOG_ONLY` before real users arrive. Fee reminders are off for the same reason (`REMINDER_JOB=off`).

**Free-tier behaviour:** the service sleeps after 15 minutes without traffic and takes about a minute to wake; Neon's free compute also suspends when idle and wakes in about a second. Signage screens fall back to their saved copy meanwhile, but this is not for real use. To upgrade: choose a paid Render plan (always on) and, if you like, Render's own Postgres instead of Neon.

## 5. Operating it

- **Backups:** back up the Postgres volume (`pg_dump` nightly to storage you control; test a restore). The database holds everything, including the audit log.
- **Upgrades:** build the new image, `docker compose ... up -d --wait` again: the migration step runs before the new app starts. Migrations are forward-only: **there is no automatic rollback**. To roll back the code, restore the database backup taken before the upgrade, or write a new forward migration.
- **Logs:** structured JSON on stdout (one line per event; errors carry a request id that the user also sees).
- **Scaling:** the app is stateless apart from in-memory rate limits (per instance) and the hashing queue (per instance). Several instances behind one proxy work; rate limits are then per instance.
- **Security notes:** the app role cannot bypass row-level security; secrets live only in the env file; the web app is served with a strict content security policy, `nosniff`, no framing, and HSTS on https; source maps are not served.
