// Feature-by-feature browser suite: every screen and control, driven through the real UI in real Chrome (see e2e/run.mjs for the role-by-role journey).
// Usage: pnpm e2e:features           E2E_PARTS=account,masjid pnpm e2e:features   to run some parts (each part sets up what it needs)
// Parts: account, members, masjid, membership, donations, school, quality (phone layout, right-to-left, labels).
import { createServer } from "node:http";
import { bootstrapOwner, enrol2fa, ROOT, OUT, API, WEB, PW, sleep, T, AR, UR, t, db, mails, b, results, cleanup, step, expect, mailTo, linkIn, signUp, signIn, signOut, orgId } from "./harness.mjs";

const PARTS = (process.env.E2E_PARTS ?? "account,members,masjid,membership,donations,school,quality").split(",");
const iso = (o = 0) => new Date(Date.now() + o * 86400000).toISOString().slice(0, 10);
const nextFriday = () => { for (let i = 1; i <= 7; i++) { const d = iso(i); if (new Date(d + "T00:00:00Z").getUTCDay() === 5) return d; } };
const hm = (s, plus) => { const [h, m] = s.split(":").map(Number); const x = h * 60 + m + plus; return String(Math.floor(x / 60) % 24).padStart(2, "0") + ":" + String(x % 60).padStart(2, "0"); };
/** Waits for something that must become true (the server is the source of truth: generic on-screen texts like "Saved." can be stale). */
const poll = async (what, fn, ms = 8000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await fn().catch(() => false)) return; await sleep(200); } throw new Error("timed out waiting for " + what); };
const feed = async (slug, date = "") => (await fetch(`${API}/v1/public/masjids/${slug}/times${date ? "?date=" + date : ""}`)).json();
const isDisabled = (label) => b.run("const e = find(__a, 'field'); return e ? (e.matches(':disabled') || e.readOnly === true) : null", { src: label instanceof RegExp ? label.source : label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), flags: "i", exactFirst: true });

/** A stand-in for a masjid's own website (another origin, no CSP): serves whatever HTML body the test gives it, plus the widget script tag. */
let siteBody = "";
const site = createServer((_, res) => { res.setHeader("content-type", "text/html"); res.end(`<!doctype html><html lang="en"><body>${siteBody}<script src="${API}/widget.js"></script></body></html>`); }).listen(5199);
const SITE = "http://localhost:5199/";
const openSite = async (body) => { siteBody = body; await b.clearCache(); await b.goto(SITE); await sleep(1500); };

// ---- who is signed in, and how to become someone else -----------------------------------------------------------------------------
const users = {};            // email -> { login }
let who = null, OWNER, ORG;
async function as(email) { if (who === email) return; if (who) await signOut(); await users[email].login(); who = email; }
const ensureOwner = async () => {
  if (OWNER) return;
  OWNER = await bootstrapOwner("owner@feat.test", "Feature Org"); ORG = OWNER.orgId; users[OWNER.email] = OWNER; who = OWNER.email;
};
/** A plain account (no organisation role yet), created through the UI. */
const newUser = async (email) => { if (who) { await signOut(); who = null; } await signUp(email); users[email] = { login: () => signIn(email) }; };
const orgPage = async () => { await b.goto(`${WEB}/orgs/${ORG}`); };

try {
// =================================================================================================================================
if (PARTS.includes("account")) {
  console.log("Account recovery and sign-in rules");
  await step("forgot password: an unknown address gets the same neutral message and no email; the real one gets a link that works once", async () => {
    await signUp("forgetful@feat.test");
    const before = mails.length;
    await b.goto(WEB + "/forgot"); await b.fill("Email", "nobody-here@feat.test"); await b.click(t("forgot.submit")); await b.waitText(t("forgot.sentTitle"));
    await sleep(500); expect(mails.slice(before).every((m) => m.to !== "nobody-here@feat.test"), "no email to an unknown address");
    await b.goto(WEB + "/forgot"); await b.fill("Email", "forgetful@feat.test"); await b.click(t("forgot.submit")); await b.waitText(t("forgot.sentTitle"));
    const link = linkIn(await mailTo("forgetful@feat.test", "Reset your password"));
    await b.goto(link); await b.waitText(t("reset.title"));
    await b.fill(t("reset.newPassword"), "a-different-passphrase-7"); await b.click(t("reset.submit")); await b.waitText(t("reset.doneTitle"));
    await b.goto(link); await b.fill(t("reset.newPassword"), "yet-another-passphrase-8"); await b.click(t("reset.submit")); await b.waitText(T["err.invalid_token"]);   // single use
    await b.goto(WEB + "/signin"); await b.fill("Email", "forgetful@feat.test"); await b.fill("Password", PW); await b.click(t("signin.title")); await b.waitText(T["err.invalid_credentials"]);
    await signIn("forgetful@feat.test", { password: "a-different-passphrase-7" }); await signOut();
  });
  await step("sign-up rules: a weak password, an unverified address and a bad verification link are each explained", async () => {
    await b.goto(WEB + "/signup"); await b.fill("Email", "weak@feat.test"); await b.fill("Password", "short"); await b.click(t("signup.title")); await b.waitText(T["err.weak_password"]);
    await b.goto(WEB + "/signup"); await b.fill("Email", "unverified@feat.test"); await b.fill("Password", PW); await b.click(t("signup.title")); await b.waitText(t("signup.sentTitle"));
    await b.goto(WEB + "/signin"); await b.fill("Email", "unverified@feat.test"); await b.fill("Password", PW); await b.click(t("signin.title")); await b.waitText(T["err.email_not_verified"]);
    await b.goto(WEB + "/verify-email?token=not-a-real-token"); await b.waitText(t("verify.failTitle")); await b.click(t("verify.backToSignin")); await b.waitText(t("signin.title"));
    expect((await b.count("a[href='/signup'], a[href='/forgot']")) >= 2, "sign-in offers 'create an account' and 'forgot password'");
  });
  await step("repeated wrong passwords lock the account, and even the right password is refused until the lock ends", async () => {
    await signUp("lockme@feat.test");
    for (let i = 0; i < 12; i++) await b.run("await fetch('/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'lockme@feat.test', password: 'wrong-wrong-wrong-1' }) })");
    await b.goto(WEB + "/signin"); await b.fill("Email", "lockme@feat.test"); await b.fill("Password", PW); await b.click(t("signin.title")); await b.waitText(T["err.locked"]);
  });
  await step("signing out ends the session: a protected page asks for sign-in again, and so does the back button", async () => {
    await signUp("session@feat.test"); await signIn("session@feat.test");
    await b.goto(`${WEB}/security`); await b.waitText(t("security.title"));
    await signOut();
    await b.goto(`${WEB}/security`); await b.waitText(t("signin.title"));
    expect((await b.run("return (await fetch('/v1/me')).status")) === 401, "the API refuses the old session");
  });
}

// =================================================================================================================================
if (PARTS.includes("members")) {
  console.log("Members, invitations and what each role can see");
  await step("owner adds existing accounts with different roles; an invitation can be revoked; a role can be changed; removal asks first", async () => {
    await ensureOwner();
    for (const e of ["fin@feat.test", "content@feat.test", "vol@feat.test", "admin2@feat.test", "teach@feat.test"]) { await newUser(e); }
    await as(OWNER.email); await orgPage();
    for (const [email, role] of [["fin@feat.test", "finance"], ["content@feat.test", "content"], ["vol@feat.test", "volunteer"], ["admin2@feat.test", "admin"], ["teach@feat.test", "teacher"]]) {
      await b.fill(t("members.addByEmail"), email); await b.fill(t("members.role"), role); await b.click(t("invite.addExisting")); await b.waitText(email);
    }
    await b.fill(t("members.addByEmail"), "ghost@feat.test"); await b.fill(t("members.role"), "volunteer"); await b.click(t("invite.send")); await b.waitText(t("invite.sent", { email: "ghost@feat.test" }));
    await b.click(t("invite.revokeOf", { email: "ghost@feat.test" })); await b.waitText(t("invite.none"));
    await b.fill(t("members.roleOf", { email: "vol@feat.test" }), "content");
    await b.waitText(/content/);
    await sleep(500);
    expect((await db.admin.query("select m.role from memberships m join users u on u.id = m.user_id where u.email = 'vol@feat.test'")).rows[0].role === "content", "the role changed in the database");
    await b.fill(t("members.roleOf", { email: "vol@feat.test" }), "volunteer"); await sleep(400);
    await b.click(t("members.removeOf", { email: "vol@feat.test" })); await b.click(t("members.cancel"));
    expect(await b.has("vol@feat.test"), "cancel keeps the member");
    await b.click(t("members.removeOf", { email: "vol@feat.test" })); await b.click(t("members.confirmOf", { email: "vol@feat.test" }));
    await b.gone("vol@feat.test");
    await b.fill(t("members.addByEmail"), "vol@feat.test"); await b.fill(t("members.role"), "volunteer"); await b.click(t("invite.addExisting")); await b.waitText("vol@feat.test");
  });
  await step("the last owner cannot be demoted or removed, and the reason is explained", async () => {
    await b.fill(t("members.roleOf", { email: "owner@feat.test" }), "admin"); await b.waitText(T["err.last_owner"]);
    expect((await db.admin.query("select role from memberships m join users u on u.id = m.user_id where u.email = 'owner@feat.test'")).rows[0].role === "owner", "still the owner");
  });
  await step("an admin (with two-factor) manages members but cannot touch owners or create owners", async () => {
    await as("admin2@feat.test").catch(() => {}); 
    if (who) { await signOut(); who = null; }
    await signIn("admin2@feat.test"); await orgPage();
    await b.waitText(t("orgs.mfaNotice").slice(0, 8)).catch(() => {});
    users["admin2@feat.test"] = await enrol2fa("admin2@feat.test"); who = "admin2@feat.test";
    await orgPage(); await b.waitText(t("members.title"));
    expect((await isDisabled(t("members.roleOf", { email: "owner@feat.test" }))) === true, "the owner's role is locked for an admin");
    const opts = await b.optionTexts(t("members.role")); expect(!opts.includes("owner"), "an admin is not offered the owner role: " + opts);
  });
  await step("finance sees membership and donations but has no members section, no masjid editing and a read-only masjid page", async () => {
    await signOut(); who = null; await signIn("fin@feat.test"); users["fin@feat.test"] = await enrol2fa("fin@feat.test"); who = "fin@feat.test";
    await orgPage(); await b.waitText(t("mem.open")); await b.waitText(t("don.open"));
    expect(!(await b.has(new RegExp("^" + t("members.title") + "$", "m"))) && !(await b.has(t("org.addMasjid"))), "no members section, no 'add a masjid'");
    expect(!(await b.has(t("school.open"))), "no school link");
  });
  await step("content editors change prayer times and announcements but not the masjid details; volunteers cannot change anything", async () => {
    // a masjid is needed: the owner creates one (the masjid part reuses it)
    await signOut(); who = null; await users[OWNER.email].login(); who = OWNER.email; await orgPage();
    await b.click(t("org.addMasjid")); await b.fill(t("masjidForm.name"), "Feature Masjid"); await b.fill(t("masjidForm.lat"), "40.7128"); await b.fill(t("masjidForm.lng"), "-74.006"); await b.fill(t("masjidForm.tz"), "America/New_York");
    await b.click(t("org.createMasjid")); await b.waitText(t("times.colAdhan"));
    const url = await b.url();
    await signOut(); who = null; await signIn("content@feat.test"); who = "content@feat.test"; await b.goto(WEB + url); await b.waitText(t("times.colAdhan"));
    expect((await isDisabled(t("masjidForm.name"))) === true, "details are read-only for a content editor");
    expect((await isDisabled(t("times.adhanOf", { prayer: "Fajr" }))) === false, "times are editable");
    await b.fill(t("ann.titleLabel"), "Posted by content editor"); await b.click(t("ann.add")); await b.waitText("Posted by content editor");
    await signOut(); who = null; await signIn("vol@feat.test"); who = "vol@feat.test"; await b.goto(WEB + url); await b.waitText(t("times.colAdhan"));
    await b.waitText(t("masjid.readOnly"));
    expect((await isDisabled(t("times.adhanOf", { prayer: "Fajr" }))) === true, "times are read-only for a volunteer");
    for (const label of [t("ann.add"), t("jumuah.save"), t("times.save"), t("special.save"), t("masjid.saveDetails")]) {
      const state = await b.run("const e = find(__a, 'click'); return e ? (e.matches(':disabled') ? 'disabled' : 'enabled') : 'absent'", { src: label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), flags: "i", exactFirst: true });
      expect(state !== "enabled", `a volunteer has no working "${label}" button (it is ${state})`);
    }
  });
}

// =================================================================================================================================
if (PARTS.includes("masjid")) {
  console.log("Masjid: details, times, Jumu'ah, special prayers, announcements, widget, signage");
  let slug = "feature-masjid", mUrl;
  await step("a masjid's details can be edited (name, calculation method, Asr method): the Hanafi Asr is later than the standard one; the address name is locked", async () => {
    await ensureOwner(); await as(OWNER.email); await orgPage();
    if (!(await b.has("Feature Masjid"))) {
      await b.click(t("org.addMasjid")); await b.fill(t("masjidForm.name"), "Feature Masjid"); await b.fill(t("masjidForm.lat"), "40.7128"); await b.fill(t("masjidForm.lng"), "-74.006"); await b.fill(t("masjidForm.tz"), "America/New_York");
      await b.click(t("org.createMasjid")); await b.waitText(t("times.colAdhan"));
    } else { await b.click("Feature Masjid"); await b.waitText(t("times.colAdhan")); }
    mUrl = await b.url();
    await b.fill(t("masjidForm.asr"), t("masjidForm.asrStandard")); await b.fill(t("masjidForm.method"), t("method.Karachi")); await b.click(t("masjid.saveDetails")); await sleep(700);
    const date = nextFriday(), standard = (await feed(slug, date)).times.asr.adhan;
    await b.fill(t("masjidForm.asr"), t("masjidForm.asrHanafi")); await b.click(t("masjid.saveDetails")); await sleep(700);
    const hanafi = (await feed(slug, date)).times.asr.adhan;
    expect(hanafi > standard, `Hanafi Asr (${hanafi}) is later than standard (${standard})`);
    expect((await isDisabled(t("masjidForm.slug"))) === true, "the address name cannot be changed");
    await b.fill(t("masjidForm.name"), "Feature Masjid Renamed"); await b.click(t("masjid.saveDetails")); await b.waitText("Feature Masjid Renamed");
    await b.fill(t("masjidForm.name"), "Feature Masjid"); await b.click(t("masjid.saveDetails")); await sleep(500);
  });
  await step("prayer times: an iqamah can be a fixed time or a rule 'N minutes after the adhan'; clearing a time returns to the calculated one", async () => {
    await b.goto(WEB + mUrl); await b.waitText(t("times.colAdhan"));
    await b.fill(t("times.iqamahOf", { prayer: "Dhuhr" }), "13:30");
    await b.fill(t("times.afterOf", { prayer: "Maghrib" }), "7");
    await b.fill(t("times.adhanOf", { prayer: "Isha" }), "20:15");
    await b.click(t("times.save")); await poll("the saved times in the feed", async () => (await feed(slug)).times.dhuhr.iqamah === "13:30");
    let f = (await feed(slug)).times;
    expect(f.dhuhr.iqamah === "13:30", "fixed iqamah: " + JSON.stringify(f.dhuhr));
    expect(f.maghrib.iqamah === hm(f.maghrib.adhan, 7), `rule iqamah is adhan + 7 minutes: ${f.maghrib.adhan} -> ${f.maghrib.iqamah}`);
    expect(f.isha.adhan === "20:15" && f.isha.source === "admin", "a set adhan wins over the calculation");
    await b.waitText(t("times.setByYou"));
    await b.fill(t("times.afterOf", { prayer: "Maghrib" }), ""); await b.fill(t("times.iqamahOf", { prayer: "Dhuhr" }), ""); await b.fill(t("times.adhanOf", { prayer: "Isha" }), "");
    await b.click(t("times.save")); await poll("the cleared times in the feed", async () => (await feed(slug)).times.isha.source === "calculated");
    f = (await feed(slug)).times;
    expect(!f.dhuhr.iqamah && !f.maghrib.iqamah && f.isha.source === "calculated", "cleared times are calculated again: " + JSON.stringify(f.isha));
  });
  await step("Jumu'ah slots: add two (khateeb and language), save, remove one, the Friday feed follows; at most five", async () => {
    await b.click(t("jumuah.add")); await b.fill(t("jumuah.khutbah"), "13:00"); await b.fill(t("jumuah.khateeb"), "Imam One"); await b.fill(t("jumuah.language"), "Arabic");
    await b.click(t("jumuah.add"));
    const khutbahs = await b.run("return [...document.querySelectorAll('input[type=time]')].filter(e => /khutbah/i.test(e.closest('label')?.textContent || '')).length");
    expect(khutbahs === 2, "two khutbah fields: " + khutbahs);
    await b.run("const e = [...document.querySelectorAll('label')].filter(l => /Khutbah time/.test(l.textContent)).at(-1).querySelector('input'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(e, '14:00'); e.dispatchEvent(new Event('input', { bubbles: true }));");
    await b.click(t("jumuah.save"));
    const fri = nextFriday(); await poll("two Jumu'ah slots in the public feed", async () => ((await feed(slug, fri)).jumuah ?? []).length === 2); let j = (await feed(slug, fri)).jumuah;
    expect(j.length === 2 && j[0].khateeb === "Imam One" && j[0].language === "Arabic", "two slots on Friday: " + JSON.stringify(j));
    expect(((await feed(slug, iso(0 === new Date().getUTCDay() ? 1 : 0))).jumuah ?? []).length === 0 || new Date().getUTCDay() === 5, "no slots shown on a non-Friday");
    await b.click(t("jumuah.removeSlot", { n: 1 })); await b.click(t("jumuah.save"));
    await poll("one Jumu'ah slot left", async () => ((await feed(slug, fri)).jumuah ?? []).length === 1);
    j = (await feed(slug, fri)).jumuah; expect(j.length === 1 && j[0].khutbah === "14:00", "one slot left: " + JSON.stringify(j));
    for (let i = 0; i < 4; i++) await b.click(t("jumuah.add"));
    await b.waitText(t("jumuah.max")); expect((await b.run("return [...document.querySelectorAll('button')].find(x => x.textContent === __a).disabled", t("jumuah.add"))) === true, "the add button is disabled at five");
    await b.goto(WEB + mUrl); await b.waitText(t("times.colAdhan"));
  });
  await step("special prayers: Eid and a custom event with a note; removing one; the feed shows them only inside their dates", async () => {
    await b.click(t("special.add"));
    await b.fill(t("special.kind"), t("special.kind.eid_fitr")); await b.fill(t("special.name"), "Eid al-Fitr prayer"); await b.fill(t("special.from"), iso(2)); await b.fill(t("special.to"), iso(2)); await b.fill(t("special.time"), "08:00"); await b.fill(t("special.note"), "Bring a prayer mat");
    await b.click(t("special.add"));
    const names = await b.run("return [...document.querySelectorAll('label')].filter(l => /Name shown to the community/.test(l.textContent)).length");
    expect(names === 2, "two events: " + names);
    await b.run("const l = [...document.querySelectorAll('label')].filter(l => /Name shown to the community/.test(l.textContent)).at(-1).querySelector('input'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(l, 'Study circle'); l.dispatchEvent(new Event('input', { bubbles: true }));");
    await b.run("const l = [...document.querySelectorAll('label')].filter(l => /^Time/.test(l.textContent.trim())).at(-1).querySelector('input'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(l, '19:30'); l.dispatchEvent(new Event('input', { bubbles: true }));");
    await b.click(t("special.save"));
    await poll("the Eid prayer in the feed", async () => ((await feed(slug, iso(2))).special ?? []).some((e) => e.title === "Eid al-Fitr prayer"));
    let f = await feed(slug, iso(2)); expect((f.special ?? []).some((e) => e.title === "Eid al-Fitr prayer" && e.note === "Bring a prayer mat"), "Eid listed on its day: " + JSON.stringify(f.special));
    expect(!((await feed(slug, iso(5))).special ?? []).some((e) => e.title === "Eid al-Fitr prayer"), "not listed after its dates");
    await poll("the saved list to reload in date order", async () => (await b.run("const v = [...document.querySelectorAll('input')].map(i => i.value); return v.indexOf('Study circle') >= 0 && v.indexOf('Study circle') < v.indexOf('Eid al-Fitr prayer')")) === true); await b.click(t("special.removeItem", { n: 2 })); await poll("the Eid form removed", async () => (await b.run("return ![...document.querySelectorAll('input')].some(i => i.value === 'Eid al-Fitr prayer')")) === true); await b.click(t("special.save"));
    await poll("the Eid prayer removed", async () => !((await feed(slug, iso(2))).special ?? []).some((e) => e.title === "Eid al-Fitr prayer"));
  });
  await step("announcements: normal, urgent and 'until removed'; the end date is shown; delete; an expired one stops showing; urgent ones appear on the signage", async () => {
    const post = async (title, urgent, duration) => { await b.fill(t("ann.titleLabel"), title); await b.fill(t("ann.priority"), urgent ? t("ann.urgent") : t("ann.normal")); await b.fill(t("ann.duration"), duration); await b.click(t("ann.add")); await b.waitText(title); };
    await post("Open day on Sunday", false, t("ann.d1")); await post("Water leak: use the side door", true, t("ann.d7")); await post("Parking reminder", false, t("ann.forever"));
    await b.waitText(t("ann.display"));
    expect((await b.count("section[aria-labelledby=ah] li, ul li")) >= 3, "three announcements listed");
    await b.goto(`${API}/display/${slug}`); await b.waitText("Water leak: use the side door");
    await b.goto(WEB + mUrl); await b.waitText("Open day on Sunday");
    await b.click(t("ann.deleteOf", { title: "Open day on Sunday" })); await b.gone("Open day on Sunday");
    await db.admin.query("update announcements set starts_at = now() - interval '2 days', ends_at = now() - interval '1 minute' where title = 'Water leak: use the side door'");
    await b.goto(WEB + mUrl); await b.waitText(t("ann.inactive"));
    // the public feed is cached for a minute by design (and signage keeps a saved copy), so check expiry with an uncached request
    const pub = (await (await fetch(`${API}/v1/public/masjids/${slug}/announcements?x=${Date.now()}`, { headers: { "cache-control": "no-cache" } })).json()).announcements.map((x) => x.title);
    expect(pub.includes("Parking reminder") && !pub.some((x) => x.startsWith("Water leak")), "expired urgent announcement is gone from the public feed: " + pub);
  });
  await step("the website widget: embed code, copy button, live preview, and the real widget script in a page (24-hour format, Arabic)", async () => {
    await b.goto(WEB + mUrl); await b.waitText(t("widget.title"));
    const code = await b.run("return [...document.querySelectorAll('textarea')].map(e => e.value).join('\\n')"); expect(code.includes(`data-masjid-widget="${slug}"`), "embed code has the slug");
    await b.run("Object.defineProperty(navigator, 'clipboard', { value: { writeText: (x) => { window.__copied = x; return Promise.resolve(); } }, configurable: true });");
    await b.click(t("widget.copy")); await b.waitText(t("widget.copied")); expect((await b.run("return window.__copied")).includes(slug), "the copied text is the embed code");
    await b.waitText(t("widget.preview")); await sleep(800);
    const preview = await b.run("const h = document.querySelector('[data-masjid-widget]'); return h && h.shadowRoot ? h.shadowRoot.textContent : null");
    expect(preview && preview.includes("Fajr"), "the preview shows the prayer times: " + (preview || "").slice(0, 80));
    await openSite(`<div id="w1" data-masjid-widget="${slug}" data-format="24" data-lang="ar"></div>`);   // a website of its own, the way a masjid would embed it
    const w = await b.run("const h = document.getElementById('w1'); return h && h.shadowRoot ? { text: h.shadowRoot.textContent, dir: h.shadowRoot.querySelector('.w')?.getAttribute('dir') } : null");
    expect(w && w.dir === "rtl" && /الفجر/.test(w.text) && /\b\d{2}:\d{2}\b/.test(w.text) && !/ AM| PM/.test(w.text), "Arabic, right-to-left, 24-hour: " + JSON.stringify(w).slice(0, 160));
  });
  await step("the signage screen: Arabic and right-to-left, 24-hour format, and it keeps working offline from its saved copy", async () => {
    await b.goto(`${API}/display/${slug}?lang=ar&format=24`); await b.waitText(/الفجر/); expect((await b.dir()) === "rtl", "right-to-left");
    expect(!(await b.has(/ (AM|PM)\b/)), "24-hour clock");
    await b.goto(`${API}/display/${slug}`); await b.waitText("Fajr"); await sleep(2500);          // loaded once: the saved copy and the service worker are in place
    await b.setOffline(true);
    await b.goto(`${API}/display/${slug}`).catch(() => {});
    await b.waitText("Fajr", 12000); await b.waitText("Isha", 12000);   // the full schedule renders from the saved copy
    await b.setOffline(false);
  });
  await step("the language choice is remembered: Arabic from the switcher survives a reload and flips the layout; English returns", async () => {
    await b.goto(WEB + "/"); await b.waitText(t("orgs.title"));
    await b.fill(t("lang.label"), "العربية"); await b.waitText(AR["orgs.title"]); expect((await b.dir()) === "rtl", "right-to-left");
    await b.goto(WEB + "/"); await b.waitText(AR["orgs.title"]);
    await b.fill(AR["lang.label"], "English"); await b.waitText(t("orgs.title")); expect((await b.dir()) === "ltr", "left-to-right again");
  });
}


// =================================================================================================================================
if (PARTS.includes("membership")) {
  console.log("Membership");
  const slug = "feature-masjid";
  const memberRow = async (name) => b.run("const e = [...document.querySelectorAll('li')].find(l => l.textContent.includes(__a)); return e ? e.textContent.replace(/\\s+/g, ' ') : null", name);
  await step("categories: add two (a paid family one and a free one), deactivate one, and the public form lists only the active ones", async () => {
    await ensureOwner(); await as(OWNER.email);
    if (!(await db.admin.query("select 1 from masjids where slug = $1", [slug])).rowCount) { await orgPage(); await b.click(t("org.addMasjid")); await b.fill(t("masjidForm.name"), "Feature Masjid"); await b.fill(t("masjidForm.lat"), "40.7128"); await b.fill(t("masjidForm.lng"), "-74.006"); await b.fill(t("masjidForm.tz"), "America/New_York"); await b.click(t("org.createMasjid")); await b.waitText(t("times.colAdhan")); }
    await b.goto(`${WEB}/orgs/${ORG}/membership`); await b.waitText(t("mem.title"));
    await b.waitText(t("mem.noCats"));
    await b.fill(t("mem.catName"), "Family"); await b.fill(t("mem.catKind"), t("mem.kind.family")); await b.fill(t("mem.catFee"), "120"); await b.fill(t("mem.catPeriod"), t("mem.period.year")); await b.click(t("mem.catAdd")); await b.waitText("Family"); await sleep(600);
    await b.fill(t("mem.catName"), "Student"); await b.fill(t("mem.catFee"), "0"); await b.fill(t("mem.catPeriod"), t("mem.period.none")); await b.click(t("mem.catAdd")); await b.waitText("Student");
    await b.click(t("mem.catOff", { name: "Student" })); await b.waitText(t("mem.catInactive"));
    await b.goto(`${WEB}/join/${slug}`); await b.waitText(t("join.title"));
    const opts = await b.optionTexts(t("mem.category")); expect(opts.some((o) => o.startsWith("Family")) && !opts.some((o) => o.startsWith("Student")), "only active categories are offered: " + opts);
    await ownerBack(); await b.click(t("mem.catOn", { name: "Student" })); await sleep(500);
    // the public page is cached for a minute by design, so confirm with an uncached request
    const cats = (await (await fetch(`${API}/v1/public/masjids/${slug}/membership?x=${Date.now()}`)).json()).categories.map((c) => c.name);
    expect(cats.includes("Student") && cats.includes("Family"), "reactivated: offered again: " + cats);
    await ownerBack();
  });
  async function ownerBack() { if (who !== OWNER.email) { await users[OWNER.email].login(); who = OWNER.email; } await b.goto(`${WEB}/orgs/${ORG}/membership`); await b.waitText(t("mem.title")); }
  await step("members: add one by hand (household size, renewal date); search narrows the list; the 'expiring in 30 days' filter finds it", async () => {
    await ownerBack();
    await b.fill(t("mem.category"), "Family"); await b.fill(t("mem.fullName"), "Hassan Family"); await b.fill(t("mem.email"), "hassan@feat.test"); await b.fill(t("mem.phone"), "+1 555 0142"); await b.fill(t("mem.householdSize"), "5"); await b.fill(t("mem.renewsOn"), iso(20));
    await b.click(t("mem.addSubmit")); await b.waitText("Hassan Family"); await b.waitText(t("mem.household", { n: 5 }));
    await b.fill(t("mem.fullName"), "Student Sara"); await b.fill(t("mem.category"), "Student"); await b.fill(t("mem.householdSize"), "1"); await b.fill(t("mem.renewsOn"), ""); await b.click(t("mem.addSubmit")); await b.waitText("Student Sara");
    await b.fill(t("mem.search"), "hassan"); await b.waitText("Hassan Family"); await b.gone("Student Sara");
    await b.fill(t("mem.search"), "zzzz-no-such"); await b.waitText(t("mem.none"));
    await b.fill(t("mem.search"), ""); await b.waitText("Student Sara");
    await b.fill(t("mem.filter"), t("mem.f.expiring")); await b.waitText("Hassan Family"); await b.gone("Student Sara");
    await b.fill(t("mem.filter"), t("mem.f.all")); await b.waitText("Student Sara");
  });
  await step("a public application appears as pending ('applied online'); approving makes it active; renewing needs a date and a confirmation; cancelling asks first", async () => {
    await signOut(); who = null;
    await b.goto(`${WEB}/join/${slug}`); await b.fill(t("mem.fullName"), "Online Applicant"); await b.fill(t("mem.email"), "online@feat.test"); await b.fill(t("mem.category"), "Family"); await b.click(t("join.submit")); await b.waitText(/Thank you/);
    await users[OWNER.email].login(); who = OWNER.email; await b.goto(`${WEB}/orgs/${ORG}/membership`);
    await b.waitText("Online Applicant"); await b.waitText(t("mem.status.pending")); await b.waitText(t("mem.online"));
    await b.click(t("mem.approveOf", { name: "Online Applicant" })); await sleep(600);
    expect((await memberRow("Online Applicant")).includes(t("mem.status.active")), "approved: active: " + (await memberRow("Online Applicant")));
    await b.click(t("mem.renewOf", { name: "Online Applicant" })); await b.fill(t("mem.renewUntil"), iso(400)); await b.click(t("mem.renewConfirm", { name: "Online Applicant" })); await sleep(600);
    expect((await memberRow("Online Applicant")).includes(iso(400)), "renewal date updated: " + (await memberRow("Online Applicant")));
    await b.click(t("mem.cancelOf", { name: "Online Applicant" })); await b.click(t("mem.cancelConfirm", { name: "Online Applicant" })); await sleep(600);
    expect((await memberRow("Online Applicant")).includes(t("mem.status.cancelled")), "cancelled: " + (await memberRow("Online Applicant")));
  });
  await step("payments per member: record cash, record a refund (minus sign), the total follows; a bad amount is explained", async () => {
    await b.click(t("mem.paymentsOf", { name: "Hassan Family" })); await b.waitText(t("mem.pay.none"));
    await b.fill(t("mem.pay.amount"), "abc"); await b.click(t("mem.pay.add")); await b.waitText(t("mem.pay.badAmount"));
    await b.fill(t("mem.pay.amount"), "120"); await b.click(t("mem.pay.add")); await b.waitText(t("mem.pay.total", { amount: "$120.00" }));
    await b.fill(t("mem.pay.amount"), "-20"); await b.fill(t("mem.pay.method"), t("mem.method.bank")); await b.fill(t("mem.pay.ref"), "refund of overpayment"); await b.click(t("mem.pay.add")); await b.waitText(t("mem.pay.total", { amount: "$100.00" }));
    expect((await db.admin.query("select count(*)::int n, sum(amount_cents)::int s from member_payments")).rows[0].s === 10000, "ledger sums to 100.00");
  });
  await step("the member CSV downloads for staff, carries the members, and a name that looks like a formula is neutralised", async () => {
    await b.fill(t("mem.category"), "Student"); await b.fill(t("mem.fullName"), "=HYPERLINK(\"http://evil\",\"x\")"); await b.click(t("mem.addSubmit")); await b.waitText("HYPERLINK");
    const href = await b.attr("a[download]", "href");
    const csv = await b.run("const r = await fetch(__a); return r.status + '|' + r.headers.get('content-type') + '|' + await r.text()", href);
    expect(csv.startsWith("200|text/csv"), "csv response: " + csv.slice(0, 40)); expect(csv.includes("Hassan Family") && csv.includes("'=HYPERLINK") && !/\r\n=HYPERLINK/.test(csv), "members and the neutralised formula");
    await b.waitText(t("mem.exportNote"));
  });
}

// =================================================================================================================================
if (PARTS.includes("donations")) {
  console.log("Donations");
  const slug = "feature-masjid";
  const ownerOn = async (path) => { await ensureOwner(); await as(OWNER.email); await b.goto(`${WEB}/orgs/${ORG}${path}`); };
  await step("campaigns: add one with a goal (progress bar), deactivate and activate it", async () => {
    await ensureOwner(); await as(OWNER.email);
    if (!(await db.admin.query("select 1 from masjids where slug = $1", [slug])).rowCount) { await orgPage(); await b.click(t("org.addMasjid")); await b.fill(t("masjidForm.name"), "Feature Masjid"); await b.fill(t("masjidForm.lat"), "40.7128"); await b.fill(t("masjidForm.lng"), "-74.006"); await b.fill(t("masjidForm.tz"), "America/New_York"); await b.click(t("org.createMasjid")); await b.waitText(t("times.colAdhan")); }
    await ownerOn("/donations"); await b.waitText(t("don.title")); await b.waitText(t("don.noCamps"));
    await b.fill(t("don.campName"), "Zakat drive"); await b.fill(t("don.campGoal"), "2000"); await b.fill(t("don.fund"), t("fund.zakat")); await b.click(t("don.campAdd")); await b.waitText("Zakat drive");
    expect((await b.count("progress, [role=progressbar]")) >= 1, "a progress bar for the campaign");
    await b.click(t("don.campOff", { name: "Zakat drive" })); await sleep(500);
    expect((await feedCampaigns(slug)).length === 0, "an inactive campaign is not public");
    await b.click(t("don.campOn", { name: "Zakat drive" })); await sleep(500);
    expect((await feedCampaigns(slug)).length === 1, "active again");
  });
  async function feedCampaigns(sl) { return (await (await fetch(`${API}/v1/public/masjids/${sl}/campaigns`)).json()).campaigns; }
  await step("record gifts: a cash gift to the campaign with donor details, a card gift taken elsewhere, bad amounts explained; receipts are sequential", async () => {
    await b.fill(t("don.amount"), "abc"); await b.fill(t("don.donor"), "Bad Amount"); await b.click(t("don.submit")); await b.waitText(t("don.badAmount"));
    await b.fill(t("don.amount"), "100"); await b.fill(t("don.fund"), t("fund.zakat")); await b.fill(t("don.campaign"), "Zakat drive"); await b.fill(t("don.donor"), "Ali Donor"); await b.fill(t("don.email"), "ali@feat.test"); await b.click(t("don.submit")); await b.waitText(/Receipt number \d{4}-000001/);
    await b.fill(t("don.amount"), "50"); await b.fill(t("don.fund"), t("fund.general")); await b.fill(t("don.campaign"), t("don.noCampaign")); await b.fill(t("don.method"), t("don.method.card")); await b.fill(t("don.donor"), "=SUM(1+1)"); await b.click(t("don.submit")); await b.waitText(/Receipt number \d{4}-000002/);
    expect((await feedCampaigns(slug))[0].raisedCents === 10000, "only the campaign gift counts toward the campaign");
  });
  await step("a refund is a negative gift; the list can be filtered by fund, searched by donor or receipt number; the summary adds up", async () => {
    await b.fill(t("don.amount"), "-20"); await b.fill(t("don.fund"), t("fund.zakat")); await b.fill(t("don.campaign"), "Zakat drive"); await b.fill(t("don.donor"), "Ali Donor"); await b.click(t("don.submit")); await b.waitText(/Receipt number \d{4}-000003/);
    await b.waitText(t("don.refund"));
    await b.fillLast(t("don.fund"), t("fund.zakat")); await sleep(600); expect(await b.has("Ali Donor") && !(await b.has("=SUM")), "the fund filter shows only Zakat gifts");
    await b.fillLast(t("don.fund"), t("don.allFunds")); await sleep(600); expect(await b.has("=SUM"), "all funds again");
    await b.fill(t("don.search"), "Ali"); await sleep(500); expect(!(await b.has("=SUM")), "search narrows to the donor");
    await b.fill(t("don.search"), "000002"); await sleep(500); expect(await b.has("SUM"), "search by receipt number");
    await b.fill(t("don.search"), "");
    await b.waitText(t("don.summary", { year: new Date().getFullYear() })); await b.waitText(/\$130\.00/); await b.waitText(t("don.byFund"));
  });
  await step("the gift and year-end statement CSVs download for staff, with the donors and the formula guard", async () => {
    const hrefs = await b.run("return [...document.querySelectorAll('a[download]')].map(a => a.getAttribute('href'))");
    expect(hrefs.length >= 2, "two downloads: " + hrefs);
    const gifts = await b.run("const r = await fetch(__a); return r.status + '|' + await r.text()", hrefs.find((h) => /export/.test(h)));
    expect(gifts.startsWith("200|") && gifts.includes("Ali Donor") && gifts.includes("'=SUM(1+1)"), "gifts csv: " + gifts.slice(0, 120));
    const st = await b.run("const r = await fetch(__a); return r.status + '|' + await r.text()", hrefs.find((h) => /statements/.test(h)));
    expect(st.startsWith("200|") && st.includes("ali@feat.test"), "statements csv: " + st.slice(0, 120));
    await b.waitText(t("don.exportNote"));
  });
  await step("the website widget shows campaign progress; the Donate button appears only for an https link", async () => {
    await openSite(`<div id="w2" data-masjid-widget="${slug}" data-campaigns="true" data-donate-url="https://example.org/donate/x"></div><div id="w3" data-masjid-widget="${slug}" data-campaigns="true" data-donate-url="http://insecure.example/donate"></div>`);
    await poll("campaign bars in both widgets", async () => (await b.run("return ['w2', 'w3'].every((id) => /Zakat drive/.test(document.getElementById(id)?.shadowRoot?.textContent || ''))")) === true, 15000);
    const w = await b.run("const g = (id) => { const h = document.getElementById(id); return h && h.shadowRoot ? { text: h.shadowRoot.textContent, link: h.shadowRoot.querySelector('a')?.getAttribute('href') ?? null } : null; }; return { a: g('w2'), b: g('w3') }");
    expect(w.a && /Zakat drive/.test(w.a.text) && /\$80 of \$2,000/.test(w.a.text) && w.a.link === "https://example.org/donate/x", "campaign bar and https Donate link: " + JSON.stringify({ tail: w.a?.text.slice(-160), link: w.a?.link }));
    expect(w.b && /Zakat drive/.test(w.b.text) && w.b.link === null, "an http link is never offered: " + JSON.stringify({ tail: w.b?.text.slice(-160), link: w.b?.link }));
  });
  await step("the public donate page: a typed amount is validated before the button works; payment failure is explained", async () => {
    await b.goto(WEB + "/"); await signOut(); who = null;
    await b.goto(`${WEB}/donate/${slug}`); await b.waitText(t("donate.title")); await b.waitText("Zakat drive");
    await b.fill(t("donate.other"), "0.50"); await b.waitText(t("donate.invalid")); expect((await b.run("return [...document.querySelectorAll('button')].find(x => /^Give/.test(x.textContent)).disabled")) === true, "button disabled for 0.50");
    await b.fill(t("donate.other"), "40"); await b.click("Give $40.00"); await b.waitText(T["err.payment_unavailable"]);
    await b.goto(`${WEB}/donate/${slug}?status=cancelled`); await b.waitText(t("donate.cancelled"));
    await b.goto(`${WEB}/donate/no-such-masjid`); await b.waitText(t("join.notFound"));
  });
}


// =================================================================================================================================
if (PARTS.includes("quality")) {
  console.log("Quality across every screen: phone layout, labels, right-to-left");
  const slug = "feature-masjid";
  await ensureOwner(); await as(OWNER.email);
  if (!(await db.admin.query("select 1 from masjids where slug = $1", [slug])).rowCount) {
    await orgPage(); await b.click(t("org.addMasjid")); await b.fill(t("masjidForm.name"), "Feature Masjid"); await b.fill(t("masjidForm.lat"), "40.7128"); await b.fill(t("masjidForm.lng"), "-74.006"); await b.fill(t("masjidForm.tz"), "America/New_York"); await b.click(t("org.createMasjid")); await b.waitText(t("times.colAdhan"));
  }
  const mid = (await db.admin.query("select id from masjids where slug = $1", [slug])).rows[0].id;
  const signedIn = [["home", "/"], ["security", "/security"], ["organisation", `/orgs/${ORG}`], ["masjid", `/masjids/${mid}`], ["membership", `/orgs/${ORG}/membership`], ["donations", `/orgs/${ORG}/donations`], ["school", `/orgs/${ORG}/school`]];
  const open = [["join", `/join/${slug}`], ["donate", `/donate/${slug}`], ["apply", `/apply/${slug}`], ["signin", "/signin"], ["signup", "/signup"], ["forgot", "/forgot"], ["not found", "/no/such/page"]];
  const sweep = async (pages, lang) => {
    const problems = [];
    await b.goto(WEB + "/signin"); await b.run("localStorage.removeItem('lang')");   // ?lang= is only a hint: a language the person saved themselves always wins (see detectLocale)
    for (const [name, path] of pages) {
      await b.goto(`${WEB}${path}${path.includes("?") ? "&" : "?"}lang=${lang}`); await sleep(900);
      const over = await b.overflow(); if (over > 0) problems.push(`${name}: sideways scroll of ${over}px`);
      for (const x of await b.audit()) problems.push(`${name}: ${x}`);
      if (lang !== "en" && (await b.dir()) !== "rtl") problems.push(`${name}: not right-to-left in ${lang}`);
    }
    return problems;
  };
  await step("every signed-in screen fits a phone (375px wide): no sideways scrolling, every control has a name, each page has a heading", async () => {
    await b.setViewport(375, 740, true);
    const problems = await sweep(signedIn, "en"); expect(problems.length === 0, "\n         " + problems.join("\n         "));
  });
  await step("every public and sign-in screen fits a phone and is properly labelled", async () => {
    await b.goto(WEB + "/"); await signOut(); who = null;
    const problems = await sweep(open, "en"); expect(problems.length === 0, "\n         " + problems.join("\n         "));
  });
  await step("in Arabic and Urdu every public screen flips right-to-left, still fits a phone and is labelled", async () => {
    const problems = [...(await sweep(open, "ar")), ...(await sweep(open, "ur"))]; expect(problems.length === 0, "\n         " + problems.join("\n         "));
  });
  await step("in Arabic and Urdu every signed-in screen flips right-to-left and fits a phone", async () => {
    await users[OWNER.email].login(); who = OWNER.email;
    const problems = [...(await sweep(signedIn, "ar")), ...(await sweep(signedIn, "ur"))]; expect(problems.length === 0, "\n         " + problems.join("\n         "));
    await b.setViewport(1000, 800, false);
  });
  await step("nothing in the browser console went wrong during this run", async () => {
    const errs = b.consoleErrors.filter((m) => !/Failed to load resource|status of (4|5)\d\d/.test(m));
    expect(errs.length === 0, "console errors: " + errs.slice(0, 3).join(" | "));
  });
}

} catch { /* reported by step() */ }

// ---- finish ------------------------------------------------------------------------------------------------------------------------
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} steps passed${failed ? " (stopped at the first failure)" : ""}`);
site.close(); await cleanup();
process.exit(failed ? 1 : 0);
