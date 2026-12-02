import pg from "pg";
import { createAuth } from "@platform/auth";
import { createStripeProvider } from "@platform/payments";
import { consoleMailer, createResendMailer, createSmtpMailer, renderEmail } from "@platform/messaging";
import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { startReminderJob } from "./reminders.ts";
import { serve } from "./server.ts";

const cfg = loadConfig(process.env);
const pool = new pg.Pool({ connectionString: cfg.databaseUrl, max: 10 });
// A hosted database (Neon, a restarting Postgres) can drop idle connections: log it and carry on; the pool opens a new one. Unhandled, this event would crash the process.
pool.on("error", (e) => console.log(JSON.stringify({ level: "warn", msg: "idle database connection lost", error: e.message })));
// Real mail when SMTP is configured; otherwise (development only: loadConfig insists on SMTP in production) emails are printed.
const mailer = cfg.resend ? createResendMailer(cfg.resend) : cfg.smtp ? createSmtpMailer(cfg.smtp) : consoleMailer;
const auth = createAuth({ pool, mailer, secretKey: cfg.authSecretKey, baseUrl: cfg.publicUrl, compose: (kind, v) => renderEmail(kind, v.locale, { link: v.link }) });
const server = await serve(createApp({ pool, auth, mailer, requireMfa: cfg.requireMfa, ...(cfg.rateLimitOff && { rateLimit: false as const }), publicOrigin: cfg.publicUrl, ...(cfg.webDist && { webDist: cfg.webDist }), ...(cfg.stripe && { payments: { provider: createStripeProvider(cfg.stripe), currency: cfg.stripe.currency } }) }), { port: cfg.port, trustProxy: cfg.trustProxy });
console.log(JSON.stringify({ level: "info", msg: "listening", port: server.port }));
if (!cfg.requireMfa) console.log(JSON.stringify({ level: "warn", msg: "REQUIRE_MFA=false: two-factor is optional for owner, admin and finance. Private trials only." }));
if (!cfg.reminderJobOff) startReminderJob({ pool, mailer, publicOrigin: cfg.publicUrl, log: (l) => console.log(JSON.stringify(l)) });

const stop = async () => { await server.close(); await pool.end(); process.exit(0); };
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
