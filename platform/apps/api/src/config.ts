import { existsSync } from "node:fs";
export interface SmtpSettings { host: string; port: number; secure: boolean; user?: string; pass?: string; from: string; hello: string }
export interface ResendSettings { apiKey: string; from: string }
export interface StripeSettings { secretKey: string; webhookSecret: string; currency: string }
export interface Config { databaseUrl: string; authSecretKey: Buffer; publicUrl: string; port: number; production: boolean; trustProxy: boolean; smtp?: SmtpSettings; rateLimitOff?: true; reminderJobOff?: true; requireMfa: boolean; webDist?: string; resend?: ResendSettings; stripe?: StripeSettings }

/** Validates all environment variables at once so a bad deploy fails at boot with one clear message. */
export function loadConfig(env: Record<string, string | undefined>): Config {
  const problems: string[] = [];
  const need = (k: string) => { const v = env[k]; if (!v) problems.push(`${k} is required`); return v ?? ""; };
  const databaseUrl = need("DATABASE_URL");
  if (databaseUrl && !/^postgres(ql)?:\/\//.test(databaseUrl)) problems.push("DATABASE_URL must start with postgres://");
  // Hosts that hand out only the database owner's connection string (Render): DATABASE_APP_PASSWORD swaps in the restricted application
  // role, which the migration step gave that password, so the app never connects as the owner and row-level security always applies.
  const appUrl = env.DATABASE_APP_PASSWORD && /^postgres(ql)?:\/\//.test(databaseUrl) ? Object.assign(new URL(databaseUrl), { username: "platform_app", password: encodeURIComponent(env.DATABASE_APP_PASSWORD) }).toString() : databaseUrl;
  const key = need("AUTH_SECRET_KEY");
  if (key && !/^[0-9a-f]{64}$/i.test(key)) problems.push("AUTH_SECRET_KEY must be 64 hex characters (32 bytes); generate with: openssl rand -hex 32");
  const publicUrl = need("PUBLIC_URL");
  if (publicUrl && !/^https?:\/\/[^/\s]+$/.test(publicUrl)) problems.push("PUBLIC_URL must be an origin like https://app.example.com (no path, no trailing slash)");
  const port = env.PORT === undefined ? 3000 : Number(env.PORT);
  if (!Number.isInteger(port) || port < 0 || port > 65535) problems.push("PORT must be an integer 0-65535");
  const production = env.NODE_ENV === "production";
  if (production && publicUrl.startsWith("http://")) problems.push("PUBLIC_URL must be https in production");
  // Mail: any SMTP relay (your provider's SMTP host, or your own). Without it emails are printed to the log, which is fine for development only.
  // Stripe: online donations. Both keys are needed together; without them the donate and webhook routes are off.
  let stripe: StripeSettings | undefined;
  if (env.STRIPE_SECRET_KEY || env.STRIPE_WEBHOOK_SECRET) {
    if (!/^(sk|rk)_(test|live)_[A-Za-z0-9]{8,}$/.test(env.STRIPE_SECRET_KEY ?? "")) problems.push("STRIPE_SECRET_KEY must look like sk_test_... or sk_live_... (Stripe dashboard > Developers > API keys)");
    if (!/^whsec_[A-Za-z0-9+/=_-]{8,}$/.test(env.STRIPE_WEBHOOK_SECRET ?? "")) problems.push("STRIPE_WEBHOOK_SECRET must look like whsec_... (the signing secret of the webhook endpoint)");
    const currency = (env.DONATION_CURRENCY ?? "USD").toUpperCase();
    if (!/^[A-Z]{3}$/.test(currency)) problems.push("DONATION_CURRENCY must be a 3-letter code such as USD");
    if (production && /_test_/.test(env.STRIPE_SECRET_KEY ?? "")) problems.push("STRIPE_SECRET_KEY is a test key but NODE_ENV is production");
    stripe = { secretKey: env.STRIPE_SECRET_KEY ?? "", webhookSecret: env.STRIPE_WEBHOOK_SECRET ?? "", currency };
  }
  // Resend (REST API) is the other option. Set one provider, not both.
  let resend: ResendSettings | undefined;
  if (env.RESEND_API_KEY) {
    if (!/^re_[A-Za-z0-9_]{8,}$/.test(env.RESEND_API_KEY)) problems.push("RESEND_API_KEY must look like re_... (from the Resend dashboard)");
    if (!env.MAIL_FROM || !/^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(env.MAIL_FROM)) problems.push("MAIL_FROM must be a plain sender address on a domain verified in Resend, such as noreply@your-masjid.org");
    if (env.SMTP_HOST) problems.push("set either RESEND_API_KEY or SMTP_HOST, not both");
    resend = { apiKey: env.RESEND_API_KEY, from: env.MAIL_FROM ?? "" };
  }
  let smtp: SmtpSettings | undefined;
  if (env.SMTP_HOST) {
    const sport = env.SMTP_PORT === undefined ? 587 : Number(env.SMTP_PORT);
    if (!Number.isInteger(sport) || sport < 1 || sport > 65535) problems.push("SMTP_PORT must be an integer 1-65535");
    if (!env.MAIL_FROM || !/^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(env.MAIL_FROM)) problems.push("MAIL_FROM must be a plain sender address such as noreply@your-masjid.org when SMTP_HOST is set");
    if (env.SMTP_USER && !env.SMTP_PASS) problems.push("SMTP_PASS is required when SMTP_USER is set");
    if (env.SMTP_SECURE !== undefined && env.SMTP_SECURE !== "true" && env.SMTP_SECURE !== "false") problems.push("SMTP_SECURE must be true or false");
    smtp = { host: env.SMTP_HOST, port: sport, secure: env.SMTP_SECURE === "true" || (env.SMTP_SECURE === undefined && sport === 465), ...(env.SMTP_USER && { user: env.SMTP_USER, pass: env.SMTP_PASS ?? "" }), from: env.MAIL_FROM ?? "", hello: new URL(publicUrl || "http://localhost").hostname };
  } else if (production && !resend && env.MAIL_LOG_ONLY !== "true") problems.push("RESEND_API_KEY or SMTP_HOST (with MAIL_FROM) is required in production so emails can be delivered (or set MAIL_LOG_ONLY=true to print emails to the log: private pre-launch use only, nobody receives them)");
  if (env.REQUIRE_MFA !== undefined && env.REQUIRE_MFA !== "true" && env.REQUIRE_MFA !== "false") problems.push("REQUIRE_MFA must be true or false (default true: owner, admin and finance must use two-factor; false makes it optional, for private trials only)");
  if (env.WEB_DIST && !existsSync(`${env.WEB_DIST}/index.html`)) problems.push("WEB_DIST must be a directory containing index.html (the output of `pnpm --filter @platform/masjid-web build`)");
  if (env.RATE_LIMIT === "off" && production) problems.push("RATE_LIMIT=off is for automated tests only and is refused in production");
  if (problems.length) throw new Error(`invalid configuration:\n - ${problems.join("\n - ")}`);
  return { databaseUrl: appUrl, authSecretKey: Buffer.from(key, "hex"), publicUrl, port, production, trustProxy: env.TRUST_PROXY === "true", requireMfa: env.REQUIRE_MFA !== "false", ...(smtp && { smtp }), ...(resend && { resend }), ...(stripe && { stripe }), ...(env.RATE_LIMIT === "off" && !production && { rateLimitOff: true as const }), ...(env.REMINDER_JOB === "off" && { reminderJobOff: true as const }), ...(env.WEB_DIST && { webDist: env.WEB_DIST }) };
}
