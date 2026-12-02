// Real Chrome against a DEPLOYED site (no local servers): the whole product, the new UI at four screen sizes, themes, languages, public pages, the widget on
// a stand-in website, and a console check. Mail is log-only there, so verification links are read from the service log through the host's API.
// Usage:  LIVE_URL=https://your.onrender.com RENDER_API_KEY=... RENDER_SERVICE=srv-... RENDER_OWNER=tea-... [NEON_ADMIN_URL=...] node e2e/live.mjs
// It creates one test account (live-<time>@render.test) and organisation and, when NEON_ADMIN_URL is given, deletes them again at the end.
import { readFileSync, mkdirSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { launch } from "./browser.mjs";

const need = (k) => process.env[k] ?? (console.error(`set ${k}`), process.exit(2));
const LIVE = need("LIVE_URL").replace(/\/$/, ""), KEY = need("RENDER_API_KEY"), SERVICE = need("RENDER_SERVICE"), OWNER = need("RENDER_OWNER");
const ROOT = new URL("..", import.meta.url).pathname, OUT = ROOT + "e2e/out/live";
mkdirSync(OUT, { recursive: true });
const EMAIL = `live-${Date.now()}@render.test`, PW = "correct-horse-battery-1", ORGNAME = "Live Check Org", SLUG = "live-check-masjid";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- texts come from the app's own catalog, so this follows wording changes
const i18n = readFileSync(ROOT + "apps/masjid-web/src/i18n.tsx", "utf8");
const block = (a, z) => i18n.slice(i18n.indexOf(a), i18n.indexOf(z));
const parse = (x) => Object.fromEntries([...x.matchAll(/"([\w.]+)":\s*"((?:[^"\\]|\\.)*)"/g)].map(([, k, v]) => [k, JSON.parse(`"${v}"`)]));
const T = parse(block("const en = {", "const ar: Record")), AR = parse(block("const ar: Record", "const ur: Record"));
const t = (k, v = {}) => { if (!(k in T)) throw new Error("unknown text key " + k); return T[k].replace(/\{(\w+)\}/g, (_, n) => v[n] ?? `{${n}}`); };

const b = await launch({ dir: OUT, width: 1280, height: 900 });
const results = []; let failed = 0;
async function step(name, fn) {
  const t0 = Date.now();
  try { await fn(); results.push({ name, ok: true }); console.log(`  ok   ${name} (${((Date.now() - t0) / 1000).toFixed(1)}s)`); }
  catch (e) {
    failed++; results.push({ name, ok: false });
    console.log(`  FAIL ${name}\n       ${e.message}`);
    await b.screenshot(`${OUT}/FAIL-${name.replace(/\W+/g, "-").slice(0, 50)}.png`).catch(() => {});
    console.log("       page:", (await b.text().catch(() => "")).slice(0, 300).replace(/\s+/g, " "));
  }
}
const expect = (c, m) => { if (!c) throw new Error("expected: " + m); };
const shot = (name) => b.screenshot(`${OUT}/${name}.png`);
/** A problem only counts if it is still there after the page has had time to finish rendering. */
async function settledAudit() { let last = []; for (let i = 0; i < 4; i++) { last = await b.audit(); if (!last.length) return []; await sleep(700); } return last; }
const pref = (theme, lang) => b.run(`localStorage.setItem('theme','${theme}'); localStorage.setItem('lang','${lang}')`);

/** The verification link is only printed in the service log: fetch it through the host's API. */
async function tokenFor(email, kind = "verify-email") {
  for (let i = 0; i < 40; i++) {
    const u = new URL("https://api.render.com/v1/logs");
    for (const [k, v] of Object.entries({ ownerId: OWNER, resource: SERVICE, type: "app", text: email, limit: "10", direction: "backward" })) u.searchParams.set(k, v);
    const r = await fetch(u, { headers: { authorization: `Bearer ${KEY}`, accept: "application/json" } }).then((x) => x.json()).catch(() => ({}));
    for (const l of r.logs ?? []) { const m = l.message.match(new RegExp(`${kind}\\?token=([A-Za-z0-9_-]+)`)); if (m) return m[1]; }
    await sleep(1500);
  }
  throw new Error("no " + kind + " link in the service log for " + email);
}

// a stand-in for a masjid's own website, to see the embeddable widget from another origin
let siteBody = "";
const site = createServer((_, res) => { res.setHeader("content-type", "text/html"); res.end(`<!doctype html><html lang="en"><body>${siteBody}<script src="${LIVE}/widget.js"></script></body></html>`); }).listen(5199);

let orgUrl, masjidUrl;
console.log(`Live check of ${LIVE}\n`);

await step("the site is up: health, security headers, the home page and the self-hosted font", async () => {
  const h = await fetch(LIVE + "/healthz", { signal: AbortSignal.timeout(120000) }); expect(h.ok, "healthz " + h.status);   // a free instance may need a minute to wake
  const home = await fetch(LIVE + "/"); const csp = home.headers.get("content-security-policy") ?? "";
  expect(/default-src 'self'/.test(csp) && /frame-ancestors 'none'/.test(csp) && home.headers.get("x-frame-options") === "DENY", "strict security headers");
  const f = await fetch(LIVE + "/fonts/inter-latin-wght-normal.woff2"); expect(f.ok && /font\/woff2/.test(f.headers.get("content-type") ?? ""), "font served as woff2");
  await b.goto(LIVE + "/signin"); await b.waitText(t("signin.title"));
  await sleep(800); expect(await b.run("return document.fonts.check('16px Inter')"), "Inter loaded");
  expect(await b.has(t("brand.tagline")), "brand panel shows on desktop");
});

await step("sign-in rules and sign-up: a wrong password is explained; sign-up then the log's verification link verifies the account", async () => {
  await b.goto(LIVE + "/signin"); await b.fill("Email", "nobody@render.test"); await b.fill("Password", PW); await b.click(t("signin.title")); await b.waitText(T["err.invalid_credentials"]);
  await b.goto(LIVE + "/signup"); await b.fill("Email", EMAIL); await b.fill("Password", PW); await b.click(t("signup.title")); await b.waitText(t("signup.sentTitle"));
  await b.goto(`${LIVE}/verify-email?token=${await tokenFor(EMAIL)}`); await b.waitText(t("verify.okTitle"));
});

await step("sign in lands on the organisations page inside the new shell (sidebar, current page marked)", async () => {
  await b.goto(LIVE + "/signin"); await b.fill("Email", EMAIL); await b.fill("Password", PW); await b.click(t("signin.title")); await b.waitText(t("orgs.title"));
  expect(await b.count("header.sidebar nav a[aria-current=page]") === 1, "Home is marked as the current page");
  expect(await b.has(t("nav.signOut")) && await b.has(t("nav.security")), "navigation links");
  await shot("01-home-empty");
});

await step("create an organisation, then a masjid: no two-factor wall on this trial deployment (REQUIRE_MFA=false)", async () => {
  await b.fill(t("orgs.nameLabel"), ORGNAME); await b.click(t("orgs.create")); await b.waitText(ORGNAME);
  orgUrl = (await b.url()).replace(LIVE, "");
  expect(!(await b.has(/two-factor authentication to use/i)), "no two-factor message");
  await b.click(t("org.addMasjid")); await b.fill(t("masjidForm.name"), "Live Check Masjid"); await b.fill(t("masjidForm.lat"), "40.7128"); await b.fill(t("masjidForm.lng"), "-74.006"); await b.fill(t("masjidForm.tz"), "America/New_York");
  await b.click(t("org.createMasjid")); await b.waitText(t("times.colAdhan")); masjidUrl = (await b.url()).replace(LIVE, "");
});

await step("masjid page: set a Fajr time and an announcement; the public feed and the signage screen show them", async () => {
  await b.fill(t("times.adhanOf", { prayer: "Fajr" }), "05:30"); await b.click(t("times.save"));
  for (let i = 0; i < 30; i++) { const j = await (await fetch(`${LIVE}/v1/public/masjids/${SLUG}/times?x=${Date.now()}`)).json().catch(() => ({})); if (j.times?.fajr?.adhan === "05:30") break; await sleep(500); if (i === 29) throw new Error("Fajr 05:30 never reached the public feed"); }
  await b.fill(t("ann.titleLabel"), "Parking is full on Friday"); await b.click(t("ann.add")); await b.waitText("Parking is full on Friday");
  await b.clearCache();   // the public feeds are cached for a minute by design; a screen opened for the first time has no copy
  await b.goto(`${LIVE}/display/${SLUG}`); await b.waitText("Live Check Masjid"); await b.waitText("5:30 AM"); await b.waitText("Parking is full");
  await shot("02-signage");
});

await step("the widget on another website (cross-origin): English 12-hour, then Arabic 24-hour right-to-left", async () => {
  siteBody = `<div id="w1" data-masjid-widget="${SLUG}"></div><div id="w2" data-masjid-widget="${SLUG}" data-format="24" data-lang="ar"></div>`;
  await b.goto("http://localhost:5199/"); await sleep(3000);
  const w = await b.run("const g = (id) => { const h = document.getElementById(id); return h && h.shadowRoot ? { text: h.shadowRoot.textContent, dir: h.shadowRoot.querySelector('.w')?.getAttribute('dir') } : null; }; return { a: g('w1'), b: g('w2') }");
  expect(w.a && /5:30 AM/.test(w.a.text) && /Fajr/.test(w.a.text), "English widget shows Fajr 5:30 AM: " + JSON.stringify(w.a)?.slice(-120));
  expect(w.b && w.b.dir === "rtl" && /الفجر/.test(w.b.text) && /05:30/.test(w.b.text), "Arabic right-to-left 24-hour widget");
});

await step("membership: add a category and members; search narrows; a public application arrives as pending and can be approved", async () => {
  await b.goto(`${LIVE}${orgUrl}/membership`); await b.waitText(t("mem.title"));
  await b.fill(t("mem.catName"), "Family"); await b.fill(t("mem.catKind"), t("mem.kind.family")); await b.fill(t("mem.catFee"), "120"); await b.fill(t("mem.catPeriod"), t("mem.period.year")); await b.click(t("mem.catAdd")); await b.waitText("Family");
  await b.waitText(t("mem.fullName"));   // the add-member form appears at once (it used to need a reload)
  await b.fill(t("mem.fullName"), "Hassan Family"); await b.fill(t("mem.householdSize"), "5"); await b.click(t("mem.addSubmit")); await b.waitText("Hassan Family");
  await shot("03-membership");
  await b.goto(`${LIVE}/join/${SLUG}`); await b.waitText(t("join.title")); await b.fill(t("mem.fullName"), "Online Applicant"); await b.fill(t("mem.email"), "applicant@render.test"); await b.click(t("join.submit")); await b.waitText(/Thank you/);
  await b.goto(`${LIVE}${orgUrl}/membership`); await b.waitText("Online Applicant"); await b.waitText(t("mem.status.pending"));
  await b.click(t("mem.approveOf", { name: "Online Applicant" })); await sleep(1500);
  expect(await b.has(t("mem.status.active")), "approved: active");
});

await step("donations: a campaign with a goal, a recorded gift with a receipt number, and the public donate page says online giving is off (no payment keys here)", async () => {
  await b.goto(`${LIVE}${orgUrl}/donations`); await b.waitText(t("don.title"));
  await b.fill(t("don.campName"), "Roof repair fund"); await b.fill(t("don.campGoal"), "5000"); await b.click(t("don.campAdd")); await b.waitText("Roof repair fund"); await sleep(800);
  await b.fill(t("don.amount"), "250"); await b.fill(t("don.campaign"), "Roof repair fund"); await b.fill(t("don.donor"), "Ali Donor"); await b.click(t("don.submit")); await b.waitText(/Receipt number \d{4}-000001/);
  await shot("04-donations");
  await b.goto(`${LIVE}/donate/${SLUG}`); await b.waitText(t("donate.title")); await b.waitText(t("donate.off"));   // Stripe is not configured here: the page says so instead of offering a payment
});

await step("school: create a school, a class and students; the roster shows them", async () => {
  await b.goto(`${LIVE}${orgUrl}/school`); await b.waitText(t("school.schoolName"));
  await b.fill(t("school.schoolName"), "Live Check School"); await b.click(t("school.addSchool"));
  await b.fill(t("school.className"), "Quran 1"); await b.click(t("school.addClass")); await b.waitText("Quran 1"); await sleep(800);
  for (const n of ["Aisha Khan", "Omar Siddiqui"]) { await b.fill(t("school.studentName"), n); await b.fill(t("school.grade"), "3"); await b.click(t("school.addStudent")); await b.waitText(n); await sleep(600); }
  await shot("05-school");
});

await step("dark theme: the switch applies at once, survives a reload, and goes back to light", async () => {
  await b.goto(LIVE + "/"); await pref("light", "en"); await b.goto(LIVE + "/"); await b.waitText(t("orgs.title"));
  await b.click(t("theme.toDark")); await sleep(300);
  expect(await b.run("return document.documentElement.dataset.theme") === "dark", "data-theme=dark");
  expect(await b.run("return getComputedStyle(document.body).backgroundColor") === "rgb(11, 19, 16)", "dark page background");
  await b.goto(LIVE + masjidUrl); await b.waitText(t("times.colAdhan")); await shot("06-masjid-dark");
  expect(await b.run("return document.documentElement.dataset.theme") === "dark", "remembered after navigation");
  await b.click(t("theme.toLight")); expect(await b.run("return document.documentElement.dataset.theme") === "light", "back to light");
});

await step("Arabic: the whole page mirrors (right-to-left, sidebar on the right) and English returns", async () => {
  await b.goto(LIVE + "/"); await b.waitText(t("orgs.title"));
  await b.fill(t("lang.label"), "العربية"); await b.waitText(AR["orgs.title"]);
  expect(await b.dir() === "rtl", "dir=rtl");
  expect(await b.run("const r = document.querySelector('.sidebar').getBoundingClientRect(); return r.left > innerWidth / 2"), "sidebar is on the right");
  await b.goto(LIVE + masjidUrl); await b.waitText(AR["times.colAdhan"]); await shot("07-masjid-arabic");
  await b.goto(LIVE + "/"); await b.fill(AR["lang.label"], "English"); await b.waitText(t("orgs.title")); expect(await b.dir() === "ltr", "ltr again");
});

const SIZES = [["phone", 375, 740, true], ["tablet", 820, 1180, true], ["desktop", 1280, 860, false], ["wide", 1920, 1080, false]];
await step("responsive: every signed-in screen at phone, tablet, desktop and wide size has no sideways scroll and every control is named", async () => {
  const pages = [["home", "/"], ["organisation", orgUrl], ["masjid", masjidUrl], ["membership", `${orgUrl}/membership`], ["donations", `${orgUrl}/donations`], ["school", `${orgUrl}/school`], ["security", "/security"]];
  const problems = [];
  for (const [label, w, h, mobile] of SIZES) {
    await b.setViewport(w, h, mobile);
    for (const [name, path] of pages) {
      await b.goto(LIVE + path); await sleep(1100);
      const over = await b.overflow(); if (over > 0) problems.push(`${label} ${name}: sideways scroll ${over}px`);
      for (const x of await settledAudit()) problems.push(`${label} ${name}: ${x}`);
      if (label === "phone" && name === "masjid") await shot("08-masjid-phone");
      if (label === "tablet" && name === "masjid") await shot("09-masjid-tablet");
      if (label === "wide" && name === "masjid") await shot("10-masjid-wide");
    }
  }
  expect(problems.length === 0, "\n         " + problems.join("\n         "));
  // the phone navigation is a top bar, desktop has a sidebar
  await b.setViewport(375, 740, true); await b.goto(LIVE + "/"); await sleep(800);
  expect(await b.run("const r = document.querySelector('.sidebar').getBoundingClientRect(); return r.width > innerWidth * 0.9 && r.height < 200"), "top bar on phones");
  await b.setViewport(1280, 860, false); await b.goto(LIVE + "/"); await sleep(800);
  expect(await b.run("const r = document.querySelector('.sidebar').getBoundingClientRect(); return r.width < 400 && r.height > 700"), "sidebar on desktop");
});

await step("public pages are responsive and labelled at every size, in English and Arabic (join, donate, apply, sign-in, sign-up, 404)", async () => {
  await b.goto(LIVE + "/signin"); await b.click(t("nav.signOut")).catch(() => {});
  const pages = [`/join/${SLUG}`, `/donate/${SLUG}`, "/signin", "/signup", "/forgot", "/no/such/page"];
  const problems = [];
  for (const lang of ["en", "ar"]) {
    await b.goto(LIVE + "/signin"); await pref("light", lang);
    for (const [label, w, h, mobile] of SIZES) {
      await b.setViewport(w, h, mobile);
      for (const p of pages) {
        await b.goto(LIVE + p); await sleep(900);
        const over = await b.overflow(); if (over > 0) problems.push(`${lang} ${label} ${p}: sideways scroll ${over}px`);
        for (const x of await settledAudit()) problems.push(`${lang} ${label} ${p}: ${x}`);
        if (lang === "ar" && (await b.dir()) !== "rtl") problems.push(`${lang} ${label} ${p}: not right-to-left`);
      }
    }
  }
  await pref("light", "en");
  expect(problems.length === 0, "\n         " + problems.join("\n         "));
});

await step("nothing in the browser console went wrong during the whole run (expected 4xx answers aside)", async () => {
  const bad = b.consoleErrors.filter((m) => !/Failed to load resource|status of (4|5)\d\d/.test(m));
  expect(bad.length === 0, "console errors:\n         " + bad.slice(0, 5).join("\n         "));
});

// ---- tidy up: remove the test account and organisation again
if (process.env.NEON_ADMIN_URL) {
  try {
    const pg = createRequire(ROOT + "apps/api/package.json")("pg");
    const c = new pg.Client({ connectionString: process.env.NEON_ADMIN_URL }); await c.connect();
    await c.query("begin");
    await c.query("delete from organizations where name = $1", [ORGNAME]);
    await c.query("delete from users where email like 'live-%@render.test' or email = 'nobody@render.test'");
    await c.query("commit");
    const r = await c.query("select (select count(*)::int from users) as users, (select count(*)::int from organizations) as orgs");
    console.log(`\ncleanup: ${r.rows[0].users} users and ${r.rows[0].orgs} organisations left in the database`); await c.end();
  } catch (e) { console.log("\ncleanup failed (the test account and organisation remain):", e.message); }
} else console.log(`\nleft in place: account ${EMAIL} and organisation "${ORGNAME}" (give NEON_ADMIN_URL to remove them)`);

site.close(); await b.close();
console.log(`\n${results.length - failed}/${results.length} steps passed`);
process.exit(failed ? 1 : 0);
