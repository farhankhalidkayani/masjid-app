// Visual review: seeds a believable organisation through the real UI, then screenshots the key screens in light, dark, phone and Arabic.
// Usage: pnpm e2e:shots        Output: e2e/out/shots/*.png   (not part of any check: it is for looking at)
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { bootstrapOwner, OUT, WEB, API, sleep, t, b, cleanup, signIn, signOut, signUp } from "./harness.mjs";

const DIR = join(OUT, "shots"); mkdirSync(DIR, { recursive: true });
const DESKTOP = [1280, 860], PHONE = [390, 844], TABLET = [820, 1180], WIDE = [1920, 1080];
const only = process.env.SHOTS_ONLY ? new RegExp(process.env.SHOTS_ONLY) : null;

async function snap(name, path, { theme = "light", lang = "en", phone = false, size = null } = {}) {
  if (only && !only.test(name)) return;
  try {
    await b.setViewport(...(size ?? (phone ? PHONE : DESKTOP)), phone);
    await b.run(`localStorage.setItem('theme', '${theme}'); localStorage.setItem('lang', '${lang}')`);
    await b.goto(path.startsWith("http") ? path : WEB + path); await sleep(900);
    await b.screenshot(join(DIR, `${name}.png`));
    console.log("  shot", name);
  } catch (e) { console.log("  FAILED", name, e.message); }
}

try {
  // ---- signed out
  await b.goto(WEB + "/signin");
  for (const [theme, lang, phone, tag] of [["light", "en", false, "light"], ["dark", "en", false, "dark"], ["light", "en", true, "phone"], ["light", "ar", false, "ar"]]) {
    await snap(`${tag}-signin`, "/signin", { theme, lang, phone });
  }
  await snap("light-signup", "/signup");
  await snap("light-forgot", "/forgot");

  // ---- an organisation with some life in it
  const owner = await bootstrapOwner("owner@shots.test", "Al Noor Masjid");
  const ORG = owner.orgId;
  await b.run("localStorage.setItem('lang','en'); localStorage.setItem('theme','light')");
  await snap("light-home", "/");
  await b.goto(`${WEB}/orgs/${ORG}`);
  await snap("light-org-empty", `/orgs/${ORG}`);
  await b.click(t("org.addMasjid")); await b.fill(t("masjidForm.name"), "Al Noor Masjid"); await b.fill(t("masjidForm.lat"), "40.7128"); await b.fill(t("masjidForm.lng"), "-74.006"); await b.fill(t("masjidForm.tz"), "America/New_York");
  await b.click(t("org.createMasjid")); await b.waitText(t("times.colAdhan"));
  const masjidUrl = await b.url();
  await b.fill(t("ann.titleLabel"), "Eid prayer: two sittings, 8:00 and 9:30"); await b.click(t("ann.add")); await b.waitText("Eid prayer"); await sleep(700);
  await b.fill(t("ann.titleLabel"), "Water leak: please use the side door"); await b.fill(t("ann.priority"), t("ann.urgent")); await b.click(t("ann.add")); await b.waitText("Water leak");
  await sleep(500);
  const slug = "al-noor-masjid";

  await b.goto(`${WEB}/orgs/${ORG}/membership`); await b.waitText(t("mem.title"));
  await snap("light-membership-empty", `/orgs/${ORG}/membership`);
  await b.fill(t("mem.catName"), "Family"); await b.fill(t("mem.catKind"), t("mem.kind.family")); await b.fill(t("mem.catFee"), "120"); await b.fill(t("mem.catPeriod"), t("mem.period.year")); await b.click(t("mem.catAdd")); await b.waitText("Family"); await sleep(700);
  await b.fill(t("mem.catName"), "Student"); await b.fill(t("mem.catFee"), "0"); await b.fill(t("mem.catPeriod"), t("mem.period.none")); await b.click(t("mem.catAdd")); await sleep(700);
  for (const [name, email, size] of [["Hassan Family", "hassan@example.com", "5"], ["Yusuf Ahmed", "yusuf@example.com", "2"], ["Maryam Siddiqui", "", "4"]]) {
    await b.fill(t("mem.category"), "Family"); await b.fill(t("mem.fullName"), name); await b.fill(t("mem.email"), email); await b.fill(t("mem.householdSize"), size); await b.click(t("mem.addSubmit")); await b.waitText(name); await sleep(500);
  }

  await b.goto(`${WEB}/orgs/${ORG}/donations`); await b.waitText(t("don.title"));
  await snap("light-donations-empty", `/orgs/${ORG}/donations`);
  await b.fill(t("don.campName"), "Roof repair fund"); await b.fill(t("don.campGoal"), "25000"); await b.click(t("don.campAdd")); await b.waitText("Roof repair fund"); await sleep(700);
  for (const [amt, donor] of [["250", "Ali Donor"], ["1000", "Zainab Rahman"], ["40", "Anonymous"]]) {
    await b.fill(t("don.amount"), amt); await b.fill(t("don.campaign"), "Roof repair fund"); await b.fill(t("don.donor"), donor); await b.click(t("don.submit")); await b.waitText(/Receipt number/); await sleep(500);
  }

  await b.goto(`${WEB}/orgs/${ORG}/school`); await b.waitText(t("school.schoolName"));
  await snap("light-school-empty", `/orgs/${ORG}/school`);
  await b.fill(t("school.schoolName"), "Al Noor Weekend School"); await b.click(t("school.addSchool"));
  await b.fill(t("school.className"), "Quran 1"); await b.click(t("school.addClass")); await b.waitText("Quran 1"); await sleep(600);
  for (const [name, grade] of [["Aisha Khan", "3"], ["Omar Siddiqui", "3"], ["Layla Hassan", "4"]]) {
    await b.fill(t("school.studentName"), name); await b.fill(t("school.grade"), grade); await b.click(t("school.addStudent")); await b.waitText(name); await sleep(500);
  }

  // ---- the tour
  const pages = [["home", "/"], ["org", `/orgs/${ORG}`], ["masjid", masjidUrl.replace(WEB, "")], ["membership", `/orgs/${ORG}/membership`], ["donations", `/orgs/${ORG}/donations`], ["school", `/orgs/${ORG}/school`], ["security", "/security"]];
  for (const [n, p] of pages) await snap(`light-${n}`, p);
  for (const [n, p] of pages.filter(([n]) => ["home", "masjid", "membership", "donations"].includes(n))) await snap(`dark-${n}`, p, { theme: "dark" });
  for (const [n, p] of pages.filter(([n]) => ["home", "org", "masjid", "membership", "school"].includes(n))) await snap(`phone-${n}`, p, { phone: true });
  for (const [n, p] of pages.filter(([n]) => ["home", "masjid", "membership"].includes(n))) await snap(`ar-${n}`, p, { lang: "ar" });
  await snap("ur-home", "/", { lang: "ur" });
  for (const [n, p] of pages.filter(([n]) => ["home", "masjid", "membership", "school"].includes(n))) await snap(`tablet-${n}`, p, { size: TABLET, phone: true });
  for (const [n, p] of pages.filter(([n]) => ["home", "masjid"].includes(n))) await snap(`wide-${n}`, p, { size: WIDE });

  // ---- public pages
  await b.run("localStorage.setItem('lang','en')");
  await snap("light-join", `/join/${slug}`);
  await snap("light-donate", `/donate/${slug}`);
  await snap("phone-donate", `/donate/${slug}`, { phone: true });
  await snap("dark-donate", `/donate/${slug}`, { theme: "dark" });
  await snap("light-notfound", "/no/such/page");
  await snap("light-signage", `${API}/display/${slug}`);
  console.log(`\nscreenshots in ${DIR}`);
} catch (e) { console.log("shots failed:", e.message); try { await b.screenshot(join(DIR, "FAILED.png")); console.log("page:", (await b.text()).slice(0, 700)); } catch { /* best effort */ } }
await cleanup();
process.exit(0);
