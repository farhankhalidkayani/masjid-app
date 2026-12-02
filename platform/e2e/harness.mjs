// Shared harness for the browser suites: starts a fresh database, the real API and web app and a clean Chrome, and provides what a person
// does (sign up, sign in, read emails) plus the step runner. Importing this module starts everything; call `cleanup()` and exit when done.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync, mkdirSync } from "node:fs";
import { createTestDb } from "../packages/db/src/index.ts";
import { base32Decode, stepOf, totpCode } from "../packages/auth/src/index.ts";
import { signStripeWebhook } from "../packages/payments/src/index.ts";
import { launch } from "./browser.mjs";

const ROOT = new URL("..", import.meta.url).pathname, OUT = ROOT + "e2e/out";
const API = "http://localhost:3300", WEB = "http://localhost:5174", PW = "correct-horse-battery-1", STRIPE_WH = "whsec_E2ESECRET0000000";
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- the English texts come from the app's own catalog, so this run follows wording changes ------------------------------------
const i18n = readFileSync(ROOT + "apps/masjid-web/src/i18n.tsx", "utf8");
const block = (start, end) => i18n.slice(i18n.indexOf(start), i18n.indexOf(end));   // found by markers, so adding strings never breaks this
const parse = (text) => Object.fromEntries([...text.matchAll(/"([\w.]+)":\s*"((?:[^"\\]|\\.)*)"/g)].map(([, k, v]) => [k, JSON.parse(`"${v}"`)]));
const T = parse(block("const en = {", "const ar: Record")), AR = parse(block("const ar: Record", "const ur: Record")), UR = parse(block("const ur: Record", "export const CATALOGS"));
const t = (key, vars = {}) => { if (!(key in T)) throw new Error("unknown text key " + key); return T[key].replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? `{${k}}`); };

// ---- start everything ----------------------------------------------------------------------------------------------------------
const portFree = (url) => fetch(url).then(() => false, () => true);
if (!(await portFree(API + "/healthz")) || !(await portFree(WEB + "/"))) { console.error("ports 3300 or 5174 are already in use: a previous run left servers behind (pkill -f vite; pkill -f apps/api/src/main.ts)"); process.exit(2); }
const db = await createTestDb("platform_e2e");
const mails = [];
const procs = [];
const start = (cmd, args, opts) => { const p = spawn(cmd, args, { ...opts, stdio: ["ignore", "pipe", "pipe"], detached: true }); procs.push(p); return p; };   // own process group: pnpm and vite are killed together
const api = start(process.execPath, ["--experimental-strip-types", "--no-warnings", "apps/api/src/main.ts"], { cwd: ROOT, env: { ...process.env, DATABASE_URL: "postgres://platform_app:app@localhost:54329/platform_e2e", AUTH_SECRET_KEY: randomBytes(32).toString("hex"), PUBLIC_URL: WEB, PORT: "3300", RATE_LIMIT: "off", REMINDER_JOB: "off", STRIPE_SECRET_KEY: "sk_test_E2E0000000000000", STRIPE_WEBHOOK_SECRET: STRIPE_WH } });
let apiLog = "";
api.stdout.on("data", (d) => { for (const line of String(d).split("\n")) { apiLog += line + "\n"; try { const j = JSON.parse(line); if (j.msg?.startsWith("email")) mails.push(j); } catch {} } });
api.stderr.on("data", (d) => (apiLog += d));
const vite = start("pnpm", ["exec", "vite", "--port", "5174", "--strictPort"], { cwd: ROOT + "apps/masjid-web", env: { ...process.env, API_URL: API } });
const waitHttp = async (url) => { for (let i = 0; i < 80; i++) { if (await fetch(url).then((r) => r.ok).catch(() => false)) return; await sleep(250); } throw new Error("not up: " + url); };
await waitHttp(API + "/healthz"); await waitHttp(WEB + "/");
const b = await launch({ dir: OUT });
// Vite's dev server re-optimises dependencies the first time the app loads and can reset connections or reload the page while it does.
// Load the app once and let it settle, so that never happens in the middle of a scenario step.
await b.goto(WEB + "/signin"); await sleep(4000); await b.goto(WEB + "/signin"); await sleep(1500);
const results = [];
const cleanup = async () => {
  await b.close();
  for (const p of procs) { try { process.kill(-p.pid, "SIGTERM"); } catch {} }
  for (let i = 0; i < 30 && !(await portFree(API + "/healthz") && await portFree(WEB + "/")); i++) await sleep(200);   // wait until both servers are really gone
  for (const p of procs) { try { process.kill(-p.pid, "SIGKILL"); } catch {} }
  await db.close();
};

async function step(name, fn) {
  const t0 = Date.now();
  try { await fn(); results.push({ name, ok: true, ms: Date.now() - t0 }); console.log(`  ok   ${name}`); }
  catch (e) {
    const slug = name.replace(/\W+/g, "-").slice(0, 50);
    await b.screenshot(`${OUT}/FAIL-${slug}.png`).catch(() => {});
    const me = await b.run("const r = await fetch('/v1/me'); return r.status + ' ' + (await r.text()).slice(0, 120)").catch((x) => String(x));
    console.log("       API log tail:\n" + apiLog.trim().split("\n").filter((l) => !l.includes("email (dev")).slice(-4).map((l) => "         " + l.slice(0, 300)).join("\n"));
    console.log("       at: " + (await b.run("return location.pathname + location.search").catch(() => "?")) + "  orgs: " + (await b.run("const r = await fetch('/v1/orgs'); return r.status + ' ' + (await r.text()).slice(0, 200)").catch((x) => String(x))));
    console.log("       failed requests:\n         " + (await b.failedRequests()).join("\n         "));
    console.log(`       /v1/me from the page: ${me}`);
    console.log(`  FAIL ${name}\n       ${e.message}${e.stack ? "\n       at " + String(e.stack).split("\n").find((l) => /features\.mjs|run\.mjs/.test(l))?.trim() : ""}\n       page: ${(await b.text().catch(() => "")).replace(/\s+/g, " ").slice(0, 400)}\n       screenshot: e2e/out/FAIL-${slug}.png`);
    results.push({ name, ok: false, error: e.message }); throw e;
  }
}
const expect = (cond, msg) => { if (!cond) throw new Error("expected: " + msg); };

// ---- helpers: what a person does ----------------------------------------------------------------------------------------------
const mailTo = async (addr, subj) => { for (let i = 0; i < 60; i++) { const m = [...mails].reverse().find((x) => x.to.toLowerCase() === addr && (!subj || x.subject.includes(subj))); if (m) return m; await sleep(150); } throw new Error("no email to " + addr); };
const linkIn = (m) => m.text.match(/https?:\/\/\S+/)[0].replace(/^https?:\/\/[^/]+/, WEB);
async function signUp(email) {
  await b.goto(WEB + "/signup");
  await b.fill("Email", email); await b.fill("Password", PW); await b.click(t("signup.title"));
  await b.waitText(t("signup.sentTitle"));
  await b.goto(linkIn(await mailTo(email, "Verify")));
  await b.waitText(t("verify.okTitle"));
}
async function signIn(email, { code, password = PW } = {}) {
  await b.goto(WEB + "/signin");
  await b.fill("Email", email); await b.fill("Password", password); await b.click(t("signin.title"));
  if (code) { await b.waitText(t("mfa.title")); await b.fill(t("mfa.codeLabel"), code); await b.click(t("mfa.verify")); }
  await b.waitText(t("orgs.title"));
}
const signOut = async () => { await b.click(t("nav.signOut")); await b.waitText(t("signin.title")); };
const orgId = async (name) => (await db.admin.query("select id from organizations where name = $1", [name])).rows[0].id;

/** For the signed-in user: turns two-factor on through the Security page and returns a login function that uses recovery codes, then fresh authenticator windows. */
async function enrol2fa(email) {
  await b.goto(WEB + "/security"); await b.click(t("security.setup"));
  const secret = base32Decode(await b.labelled(t("security.secretLabel")));
  let lastStep = stepOf(Date.now()); await b.fill(t("security.codeLabel"), totpCode(secret, lastStep)); await b.click(t("security.turnOn"));
  await b.waitText(t("security.recoveryTitle"));
  const recovery = await b.run("return [...document.querySelectorAll('.codes code')].map(c=>c.textContent.trim())");
  await b.click(t("security.done")); await b.waitText(t("orgs.title"));
  const nextCode = async () => { if (recovery.length) return recovery.shift(); while (stepOf(Date.now()) <= lastStep) await sleep(1000); lastStep = stepOf(Date.now()); return totpCode(secret, lastStep); };
  return { email, login: async () => signIn(email, { code: await nextCode() }) };
}
/** Creates an owner entirely through the UI (sign up, verify, sign in, an organisation, two-factor with recovery codes) and returns a login function. */
async function bootstrapOwner(email, orgName) {
  await signUp(email); await signIn(email);
  await b.fill(t("orgs.nameLabel"), orgName); await b.click(t("orgs.create")); await b.waitText(orgName);
  const tf = await enrol2fa(email);
  return { ...tf, orgId: await orgId(orgName) };
}

export { bootstrapOwner, enrol2fa, ROOT, OUT, API, WEB, PW, STRIPE_WH, sleep, T, AR, UR, t, db, mails, b, results, cleanup, step, expect, mailTo, linkIn, signUp, signIn, signOut, orgId, portFree };
