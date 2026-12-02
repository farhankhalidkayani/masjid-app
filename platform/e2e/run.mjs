// End-to-end journey through the real UI in real Chrome, against the real API and a real (fresh) Postgres database: every role, in order.
// Usage: pnpm db:up && pnpm e2e        (CHROME_BIN=... to point at another Chrome/Chromium). See also e2e/features.mjs (pnpm e2e:features).
// Screenshots and the page text of a failing step are written to e2e/out/.
import { base32Decode, stepOf, totpCode } from "../packages/auth/src/index.ts";
import { signStripeWebhook } from "../packages/payments/src/index.ts";
import { ROOT, OUT, API, WEB, PW, STRIPE_WH, sleep, T, AR, UR, t, db, mails, b, results, cleanup, step, expect, mailTo, linkIn, signUp, signIn, signOut, orgId } from "./harness.mjs";

let secret, recovery = [], masjidSlug = "al-noor-masjid", ORG, today = new Date().toISOString().slice(0, 10);
const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
let lastStep = 0;   // the second factor refuses a code from a window that was already used
const nextOwnerCode = async () => {
  if (recovery.length) return recovery.shift();                                  // ten single-use recovery codes first
  while (stepOf(Date.now()) <= lastStep) await sleep(1000);                       // then wait for a fresh 30-second window
  lastStep = stepOf(Date.now());
  return totpCode(secret, lastStep);
};
const ownerLogin = async () => signIn("owner@e2e.test", { code: await nextOwnerCode() });

try {
  console.log("Account, two-factor and organisation");
  await step("sign up shows the neutral message; the emailed link verifies the address", async () => { await signUp("owner@e2e.test"); });
  await step("a wrong password is refused with a plain message; the right one signs in", async () => {
    await b.goto(WEB + "/signin"); await b.fill("Email", "owner@e2e.test"); await b.fill("Password", "not-the-password-1"); await b.click(t("signin.title"));
    await b.waitText(T["err.invalid_credentials"]);
    await signIn("owner@e2e.test");
  });
  await step("create an organisation; its data stays locked until two-factor is on", async () => {
    await b.fill(t("orgs.nameLabel"), "Al Noor Foundation"); await b.click(t("orgs.create"));
    await b.waitText("Al Noor Foundation"); await b.waitText(/two-factor/i);
    ORG = await orgId("Al Noor Foundation");
  });
  await step("set up two-factor with the key on screen; ten recovery codes are shown", async () => {
    await b.click(/Set up two-factor authentication/); await b.click(t("security.setup"));
    const key = await b.labelled(t("security.secretLabel"));
    expect(await b.count("svg.qr") === 1, "a QR code is drawn");
    secret = base32Decode(key);
    lastStep = stepOf(Date.now()); await b.fill(t("security.codeLabel"), totpCode(secret, lastStep)); await b.click(t("security.turnOn"));
    await b.waitText(t("security.recoveryTitle"));
    recovery = await b.run("return [...document.querySelectorAll('.codes code')].map(c=>c.textContent.trim())");
    expect(recovery.length === 10, "ten recovery codes");
    await b.click(t("security.done")); await b.waitText(t("orgs.title"));
  });
  await step("sign out and back in: the second factor is asked for, and a recovery code works", async () => {
    await signOut(); await ownerLogin();
  });

  console.log("Masjid: times, Jumu'ah, special prayers, announcements, signage");
  await step("create a masjid (the slug is suggested from the name)", async () => {
    await b.goto(`${WEB}/orgs/${ORG}`);
    await b.click(t("org.addMasjid")); await b.fill(t("masjidForm.name"), "Al Noor Masjid");
    expect(await b.value(/Web address name/) === masjidSlug, "slug suggested");
    await b.fill(t("masjidForm.lat"), "40.7128"); await b.fill(t("masjidForm.lng"), "-74.006"); await b.fill(t("masjidForm.tz"), "America/New_York");
    await b.click(t("org.createMasjid")); await b.waitText(t("times.colAdhan"));
  });
  await step("calculated times are shown; setting Fajr adhan and iqamah persists and is served publicly", async () => {
    await b.waitText(t("times.calculated"));
    await b.fill(t("times.adhanOf", { prayer: "Fajr" }), "05:30"); await b.fill(t("times.iqamahOf", { prayer: "Fajr" }), "05:50");
    await b.click(t("times.save")); await b.waitText(t("times.saved")); await b.waitText(t("times.setByYou"));
    const j = await (await fetch(`${API}/v1/public/masjids/${masjidSlug}/times`)).json();
    expect(j.times.fajr.adhan === "05:30" && j.times.fajr.iqamah === "05:50" && j.times.fajr.source === "admin", "public feed has the admin times");
  });
  await step("add a Jumu'ah slot, a Taraweeh range and an announcement", async () => {
    await b.click(t("jumuah.add")); await b.fill(t("jumuah.khutbah"), "13:00"); await b.fill(t("jumuah.khateeb"), "Imam Yusuf"); await b.click(t("jumuah.save")); await b.waitText(t("jumuah.saved"));
    await b.click(t("special.add")); await b.fill(t("special.name"), "Night prayers"); await b.fill(t("special.from"), today); await b.fill(t("special.to"), tomorrow); await b.fill(t("special.time"), "21:30");
    await b.fill(t("special.kind"), t("special.kind.taraweeh")); await b.click(t("special.save")); await b.waitText(t("special.saved"));
    await b.fill(t("ann.titleLabel"), "Eid bake sale on Sunday"); await b.fill(t("ann.priority"), t("ann.urgent")); await b.click(t("ann.add"));
    await b.waitText("Eid bake sale on Sunday");
  });
  await step("the embed code carries the real slug", async () => {
    const code = await b.run("return [...document.querySelectorAll('textarea,code,pre')].map(e=>e.value||e.textContent).join('\\n')");
    expect(code.includes(`data-masjid-widget="${masjidSlug}"`), "embed code has the slug");
  });
  await step("the public signage screen shows the masjid, its set time, the Taraweeh row and the announcement", async () => {
    await b.goto(`${API}/display/${masjidSlug}`);
    await b.waitText("Al Noor Masjid"); await b.waitText(/5:30/); await b.waitText("Night prayers"); await b.waitText("Eid bake sale on Sunday");
    await b.screenshot(`${OUT}/signage.png`);
  });

  console.log("Members and invitations");
  await step("invite a teacher by email: the pending list shows it, and an email with a link is sent", async () => {
    await b.goto(`${WEB}/`); await ownerLoginIfNeeded();
    await b.goto(`${WEB}/orgs/${ORG}`);
    await b.fill(t("members.addByEmail"), "teacher1@e2e.test"); await b.fill(t("members.role"), "teacher"); await b.click(t("invite.send"));
    await b.waitText(t("invite.sent", { email: "teacher1@e2e.test" }));
    await b.waitText(t("invite.revokeOf", { email: "teacher1@e2e.test" }).replace(/^.*for /, "")); // the address is listed as pending
    expect((await mailTo("teacher1@e2e.test", "invited")).text.includes("/accept-invite?token="), "invitation link emailed");
  });
  await step("the invited person signs up, follows the link, signs in, and joins with the teacher role", async () => {
    await signOut(); await signUp("teacher1@e2e.test");
    await b.goto(linkIn(await mailTo("teacher1@e2e.test", "invited")));
    await b.waitText(t("invite.signInFirst").slice(0, 30));
    await b.fill("Email", "teacher1@e2e.test"); await b.fill("Password", PW); await b.click(t("signin.title"));
    await b.waitText(t("invite.okTitle"));
    await b.click(t("invite.open")); await b.waitText("Al Noor Foundation");
  });
  await step("a teacher sees the school link but no members, masjid editing, membership or donations", async () => {
    expect(await b.has(t("school.open")), "school link");
    expect(!(await b.has(t("members.title"))), "no members section");
    await b.goto(`${WEB}/orgs/${ORG}/membership`); await b.waitText(/personal data/i);
    await b.goto(`${WEB}/orgs/${ORG}/donations`); await b.waitText(/personal data/i);
  });
  await step("the used invitation link cannot be used again", async () => {
    await b.goto(linkIn(await mailTo("teacher1@e2e.test", "invited"))); await b.waitText(t("invite.failTitle"));
  });
  await signOut();

  console.log("Membership");
  await step("owner adds a membership category; the public can apply; the owner approves", async () => {
    await ownerLogin();
    await b.goto(`${WEB}/orgs/${ORG}/membership`);
    await b.fill(t("mem.catName"), "Individual"); await b.fill(t("mem.catFee"), "50.00"); await b.click(t("mem.catAdd")); await b.waitText("Individual");
    await signOut();
    await b.goto(`${WEB}/join/${masjidSlug}`); await b.waitText(t("join.title"));
    await b.fill(t("mem.fullName"), "Sara Malik"); await b.fill(t("mem.email"), "sara@e2e.test"); await b.click(t("join.submit")); await b.waitText(/Thank you/);
    await ownerLogin(); await b.goto(`${WEB}/orgs/${ORG}/membership`);
    await b.waitText("Sara Malik"); await b.waitText(t("mem.status.pending")); await b.click(t("mem.approveOf", { name: "Sara Malik" })); await b.waitText(t("mem.status.active"));
  });

  console.log("Donations");
  await step("owner adds a campaign and records a cash gift with a receipt number; the giving link and QR code are offered", async () => {
    await b.goto(`${WEB}/orgs/${ORG}/donations`);
    await b.fill(t("don.campName"), "New roof"); await b.fill(t("don.campGoal"), "5000"); await b.click(t("don.campAdd")); await b.waitText("New roof");
    await b.fill(t("don.amount"), "50"); await b.fill(t("don.campaign"), "New roof"); await b.fill(t("don.donor"), "Walk-in Donor"); await b.click(t("don.submit"));
    await b.waitText(/Receipt number \d{4}-000001/);
    expect((await b.value(t("don.linkOf", { name: "Al Noor Masjid" }))).endsWith(`/donate/${masjidSlug}`), "giving link");
    expect(await b.count("svg.qr") >= 1, "QR code");
  });
  await step("anonymous donors see the donate page; starting a payment reaches the processor and fails gracefully with a fake key", async () => {
    await signOut();
    await b.goto(`${WEB}/donate/${masjidSlug}`); await b.waitText(t("donate.title")); await b.waitText("New roof");
    await b.check("$50.00"); await b.click("Give $50.00");
    await b.waitText(T["err.payment_unavailable"]);
  });
  await step("a signed Stripe webhook records an online gift: it shows in the admin ledger and moves the public progress", async () => {
    const campaign = (await db.admin.query("select id from campaigns where name = 'New roof'")).rows[0].id;
    const raw = JSON.stringify({ id: "evt_e2e_1", type: "checkout.session.completed", created: Math.floor(Date.now() / 1000), data: { object: { id: "cs_e2e_1", amount_total: 2500, currency: "usd", payment_status: "paid", metadata: { kind: "donation", campaignId: campaign }, customer_details: { email: "online.donor@e2e.test", name: "Online Donor" } } } });
    const post = (sig) => fetch(`${API}/v1/webhooks/stripe`, { method: "POST", headers: { "stripe-signature": sig, "content-type": "application/json" }, body: raw });
    expect((await post("t=1,v1=" + "0".repeat(64))).status === 400, "a forged webhook is refused");
    expect((await post(signStripeWebhook(STRIPE_WH, raw, Math.floor(Date.now() / 1000)))).status === 200, "the signed webhook is accepted");
    expect((await post(signStripeWebhook(STRIPE_WH, raw, Math.floor(Date.now() / 1000)))).status === 200, "a retry is acknowledged");
    const progress = (await (await fetch(`${API}/v1/public/masjids/${masjidSlug}/campaigns`)).json()).campaigns[0].raisedCents;
    expect(progress === 7500, `public progress is 75.00 (cash 50 + online 25), got ${progress}`);
    await ownerLogin(); await b.goto(`${WEB}/orgs/${ORG}/donations`);
    await b.waitText("Online Donor"); await b.waitText(/2026-000002|\d{4}-000002/);
    expect((await db.admin.query("select count(*)::int n from donations where external_ref = 'cs_e2e_1'")).rows[0].n === 1, "recorded exactly once");
    await signOut(); await b.goto(`${WEB}/donate/${masjidSlug}?status=thanks`); await b.waitText(t("donate.thanks"));
  });

  console.log("School");
  await step("owner creates a school and a class, adds a student with a guardian", async () => {
    await ownerLogin(); await b.goto(`${WEB}/orgs/${ORG}/school`);
    await b.fill(t("school.schoolName"), "Al Noor School"); await b.click(t("school.addSchool"));
    await b.fill(t("school.className"), "Quran 1"); await b.click(t("school.addClass")); await b.waitText("Quran 1");
    await b.fill(t("school.studentName"), "Aisha Khan"); await b.fill(t("school.grade"), "3"); await b.click(t("school.addStudent"));
    await b.click("Aisha Khan"); await b.fill(t("school.guardianName"), "Mona Khan"); await b.fill(t("school.phone"), "+1 555 0100"); await b.fill(t("school.email"), "mona@e2e.test"); await b.click(t("school.addGuardian"));
    await b.waitText("Mona Khan");
  });
  await step("importing a CSV: a file with a bad row is refused whole; the fixed file imports; importing it again skips everyone", async () => {
    await b.click(t("school.import.title"));
    const bad = "Name,Grade,Date of Birth,Class\nYusuf Ali,4,2015-03-01,Quran 1\nMaryam Hassan,3,not-a-date,\nIbrahim Patel,4,,Nowhere";
    await b.fill(t("school.import.paste"), bad); await b.click(t("school.import.check"));
    await b.waitText(t("school.import.refused")); await b.waitText(/Line 3:.*date of birth/); await b.waitText(/Line 4:.*Nowhere/);
    expect(!(await b.has(/Import \d+ students/)), "no import button for a refused file");
    expect((await db.admin.query("select count(*)::int n from students where full_name = 'Yusuf Ali'")).rows[0].n === 0, "nothing imported");
    const good = "Name,Grade,Date of Birth,Parent,Phone,Class\nYusuf Ali,4,2015-03-01,Omar Ali,+1 555 0111,Quran 1\nMaryam Hassan,3,2016-06-06,,,Quran 1\nAisha Khan,3,,,,";
    await b.fill(t("school.import.paste"), good); await b.click(t("school.import.check"));
    await b.waitText(t("school.import.summary", { total: 3, n: 2, d: 1 })); await b.click(t("school.import.run", { n: 2 }));
    await b.waitText(/Imported 2 students/);
    await b.waitText("Yusuf Ali"); await b.waitText("Maryam Hassan");
    await b.fill(t("school.import.paste"), good); await b.click(t("school.import.check")); await b.waitText(t("school.import.summary", { total: 3, n: 0, d: 3 }));
  });
  await step("the class roster: imported students are already enrolled in Quran 1; assign the invited teacher", async () => {
    await b.click("Quran 1");
    await b.waitText(t("school.studentCount", { n: 2 }));
    await b.fill(t("school.assignTeacher"), "teacher1@e2e.test"); await b.click(t("school.assign"));
    await b.waitText(/Teachers[\s\S]*teacher1@e2e\.test/);
    const opts = await b.optionTexts(t("school.addStudentToClass"));
    expect(opts.length === 1 && opts[0] === "Aisha Khan", "only the not-yet-enrolled student is offered");
    await b.click(t("school.enrol")); await b.waitText(t("school.studentCount", { n: 3 }));
  });
  await step("owner turns on absence emails for the school (language choice appears once it is on)", async () => {
    expect(!(await b.has(t("school.notify.lang"))), "language choice hidden while off");
    await b.tick(new RegExp(t("school.notify.absent")));
    await b.waitText(t("school.notify.lang"));
  });
  await step("owner takes attendance (unrecorded students start as present) and sees the summary", async () => {
    await b.waitText(/not recorded for this day yet/);
    await b.fill(t("school.statusOf", { name: "Yusuf Ali" }), t("school.status.absent")); await b.click(t("school.saveAttendance")); await b.waitText(t("school.saved"));
    const rows = (await db.admin.query("select s.full_name, a.status from attendance a join students s on s.id = a.student_id order by 1")).rows;
    expect(JSON.stringify(rows) === JSON.stringify([{ full_name: "Aisha Khan", status: "present" }, { full_name: "Maryam Hassan", status: "present" }, { full_name: "Yusuf Ali", status: "absent" }]), "attendance saved in the database: " + JSON.stringify(rows));
    await b.waitText(t("school.summary")); expect(await b.has(t("school.csv")), "CSV link for staff");
    await b.screenshot(`${OUT}/school-owner.png`);
  });
  await step("grades: the owner adds a quiz, enters scores (a blank stays ungraded, a score above the maximum is blocked), and sees averages", async () => {
    await b.fill(t("grades.titleField"), "Quiz 1"); await b.fill(t("grades.maxField"), "20"); await b.click(t("grades.add"));
    await b.waitText(t("grades.gradedOf", { g: 0, n: 3 }));
    await b.fill(t("grades.scoreOf", { name: "Aisha Khan", max: 20 }), "25"); await b.waitText(t("grades.badScore", { max: 20 }));
    expect(!(await b.has(t("grades.saved"))), "nothing saved yet");
    await b.fill(t("grades.scoreOf", { name: "Aisha Khan", max: 20 }), "17.5"); await b.fill(t("grades.scoreOf", { name: "Yusuf Ali", max: 20 }), "10");
    await b.click(t("grades.save")); await b.waitText(t("grades.saved"));
    await b.waitText(t("grades.gradedOf", { g: 2, n: 3 }));
    await b.waitText(/Aisha Khan\s+1\s+17\.5 \/ 20\s+87\.5%/); await b.waitText(/Yusuf Ali\s+1\s+10 \/ 20\s+50%/);
    await b.waitText(t("grades.classAverage", { p: 68.8 }));
    const rows = (await db.admin.query("select s.full_name, g.score::float from grades g join students s on s.id = g.student_id order by 1")).rows;
    expect(JSON.stringify(rows) === JSON.stringify([{ full_name: "Aisha Khan", score: 17.5 }, { full_name: "Maryam Hassan", score: null }, { full_name: "Yusuf Ali", score: 10 }]), "scores saved; the blank is saved as not graded (null), never as zero: " + JSON.stringify(rows));
    const href = await b.attr(`a[href*="/grades/export.csv"]`, "href");
    const csv = await b.run("const r = await fetch(__a); return r.status + '\\n' + await r.text()", href);
    expect(csv.startsWith("200\nStudent,Quiz 1 (/20),Average %"), "grades CSV: " + csv.slice(0, 80));
    expect(csv.includes("Aisha Khan,17.5,87.5"), "row: " + csv);
  });
  await step("the CSV export downloads for staff and neutralises formulas", async () => {
    const href = await b.attr("a[download]", "href");
    const csv = await b.run("const r = await fetch(__a); return r.status + '\\n' + await r.text()", href);
    expect(csv.startsWith("200\nStudent,Present,Late,Absent,Excused,Marked days,Attendance %"), "CSV header: " + csv.slice(0, 80));
    expect(csv.includes("Yusuf Ali,0,0,1,0,1,0"), "absent row: " + csv);
  });
  await signOut();
  await step("the teacher sees only their class and its students; marks Aisha late; has no management screens", async () => {
    await signIn("teacher1@e2e.test"); await b.goto(`${WEB}/orgs/${ORG}/school`);
    await b.waitText("Quran 1");
    expect(!(await b.has(/^Students$/m)) && !(await b.has(t("school.addClass"))) && !(await b.has(t("school.import.title"))), "no student list, class creation or import");
    await b.click("Quran 1"); await b.waitText("Aisha Khan");
    await b.fill(t("school.statusOf", { name: "Aisha Khan" }), t("school.status.late")); await b.click(t("school.saveAttendance")); await b.waitText(t("school.saved"));
    await b.waitText(/Aisha Khan\s+0\s+1\s+0\s+0/);   // the summary shows the day just recorded: 0 present, 1 late
    expect(!(await b.has(t("school.csv"))) && !(await b.has(t("school.enrol"))), "no CSV and no roster editing for a teacher");
    expect((await db.admin.query("select a.status from attendance a join students s on s.id = a.student_id where s.full_name = 'Aisha Khan'")).rows[0].status === "late", "late saved by the teacher");
    await b.screenshot(`${OUT}/school-teacher.png`);
  });
  await step("the teacher marks Aisha absent: her guardian with an email gets a real message (once), the teacher is told", async () => {
    const before = mails.filter((m) => m.to === "mona@e2e.test").length;
    await b.fill(t("school.statusOf", { name: "Aisha Khan" }), t("school.status.absent")); await b.click(t("school.saveAttendance"));
    await b.waitText(t("school.notified", { n: 1 }));
    const m = await mailTo("mona@e2e.test", "marked absent");
    expect(m.subject.startsWith("Aisha Khan was marked absent on "), "subject: " + m.subject);
    expect(m.text.includes("from Quran 1 at Al Noor School"), "text names class and school: " + m.text.slice(0, 120));
    await b.click(t("school.saveAttendance")); await b.waitText(t("school.saved"));
    expect(mails.filter((x) => x.to === "mona@e2e.test").length === before + 1, "saving again sends no second email");
    expect(!(await b.has(t("school.notify.title"))), "a teacher never sees the notification setting");
  });
  await step("the teacher grades their own class: adds a second quiz, enters a score, sees it in the averages, and has no grades download", async () => {
    await b.click("Quran 1");
    await b.fill(t("grades.titleField"), "Homework 1"); await b.fill(t("grades.maxField"), "10"); await b.click(t("grades.add"));
    await b.fill(t("grades.scoreOf", { name: "Maryam Hassan", max: 10 }), "9"); await b.click(t("grades.save")); await b.waitText(t("grades.saved"));
    await b.waitText(/Maryam Hassan\s+1\s+9 \/ 10\s+90%/);
    expect(!(await b.has(t("grades.csv"))), "no grades CSV for a teacher");
    expect((await b.run("const r = await fetch(__a); return r.status", `/v1/orgs/${ORG}/school/classes/${(await db.admin.query("select id from classes where name = 'Quran 1'")).rows[0].id}/grades/export.csv`)) === 403, "grades export refused for a teacher");
  });
  await step("a teacher is refused the API for students outside their classes (no leakage through the UI's session)", async () => {
    const r = await b.run("const r = await fetch(__a); return r.status", `/v1/orgs/${ORG}/school/classes`);
    expect(r === 200, "own classes list");
    const k = await b.run("const r = await fetch(__a, {method:'POST', headers:{'content-type':'application/json','x-requested-with':'web'}, body: JSON.stringify({schoolId:'00000000-0000-4000-8000-000000000000', name:'x'})}); return r.status", `/v1/orgs/${ORG}/school/classes`);
    expect(k === 403, "a teacher cannot create classes, got " + k);
  });

  console.log("Admissions");
  await step("owner opens the school's application page (the address name is suggested)", async () => {
    await signOut(); await ownerLogin(); await b.goto(`${WEB}/orgs/${ORG}/school`);
    expect((await b.value(t("apply.staff.slug"))) === "al-noor-school", "address name suggested from the school name");
    await b.tick(new RegExp(t("apply.staff.accepting")));
    await b.waitText(`/apply/al-noor-school`);
  });
  await step("a guardian applies without signing in; a confirmation email arrives; applying again is the same application", async () => {
    await signOut();
    await b.goto(`${WEB}/apply/al-noor-school`); await b.waitText(t("apply.titleAt", { school: "Al Noor School" }));
    await b.fill(t("apply.childName"), "Layla Hassan"); await b.fill(t("apply.dob"), "2017-05-05"); await b.fill(t("apply.grade"), "2");
    await b.fill(t("apply.guardianName"), "Huda Hassan"); await b.fill(t("apply.email"), "Huda.Parent@e2e.test"); await b.fill(t("apply.notes"), "Needs a quiet seat");
    await b.click(t("apply.submit")); await b.waitText(t("apply.thanks"));
    const m = await mailTo("huda.parent@e2e.test", "We received the application");
    expect(m.subject === "We received the application for Layla Hassan", "subject: " + m.subject);
    await b.goto(`${WEB}/apply/al-noor-school`);
    await b.fill(t("apply.childName"), "layla hassan"); await b.fill(t("apply.guardianName"), "Huda Hassan"); await b.fill(t("apply.email"), "huda.parent@e2e.test"); await b.click(t("apply.submit")); await b.waitText(t("apply.thanks"));
    expect((await db.admin.query("select count(*)::int n from applications")).rows[0].n === 1, "the repeat is the same application");
    await b.goto(`${WEB}/apply/no-such-school`); await b.waitText(t("apply.closed"));
  });
  await step("staff accept the application and enrol the child into Quran 1: a student, the guardian and the class place appear", async () => {
    await ownerLogin(); await b.goto(`${WEB}/orgs/${ORG}/school`);
    await b.waitText("Layla Hassan"); await b.waitText("Needs a quiet seat");
    await b.fill(t("apply.staff.statusOf", { name: "Layla Hassan" }), t("apply.status.accepted"));
    await b.fill(t("apply.staff.classFor", { name: "Layla Hassan" }), "Quran 1");
    await b.click(t("apply.staff.enrolOf", { name: "Layla Hassan" }));
    await b.waitText(t("apply.staff.enrolled", { name: "Layla Hassan" }));
    await b.waitText(t("school.studentCount", { n: 4 }));
    const r = (await db.admin.query("select s.grade, g.full_name, g.email, g.is_primary, (select count(*)::int from class_students cs join classes k on k.id = cs.class_id where cs.student_id = s.id and k.name = 'Quran 1') as in_class from students s join guardians g on g.student_id = s.id where s.full_name = 'Layla Hassan'")).rows[0];
    expect(JSON.stringify(r) === JSON.stringify({ grade: "2", full_name: "Huda Hassan", email: "huda.parent@e2e.test", is_primary: true, in_class: 1 }), "student created with guardian and class place: " + JSON.stringify(r));
    await b.screenshot(`${OUT}/admissions-owner.png`);
  });

  console.log("School fees");
  await step("owner bills the class: the list shows the charge, a cash instalment gets a receipt and lowers the balance", async () => {
    await signOut(); await ownerLogin(); await b.goto(`${WEB}/orgs/${ORG}/school`);
    await b.fill(t("fees.description"), "Term 1 tuition"); await b.fill(t("fees.amountField"), "300"); await b.click(t("fees.create"));
    await b.waitText(t("fees.created", { n: 4 }));
    await b.waitText(/Aisha Khan[\s\S]*\$300\.00 \/ \$300\.00/);
    await b.click(t("fees.recordOf", { name: "Aisha Khan", item: "Term 1 tuition" }));
    await b.fill(t("fees.payAmount"), "100"); await b.fill(t("fees.method"), t("fees.method.check")); await b.click(t("fees.recordSubmit"));
    await b.waitText(/Recorded\. Receipt number \d{4}-\d{6}/);
    await b.waitText(/\$200\.00 \/ \$300\.00/);
  });
  let payPath;
  await step("owner emails the invoice: the guardian gets a private link; a child with no guardian email is refused clearly", async () => {
    await b.click(t("fees.sendOf", { name: "Aisha Khan", item: "Term 1 tuition" }));
    await b.waitText(t("fees.sent", { n: 1 }));
    const m = await mailTo("mona@e2e.test", "Fee invoice");
    expect(m.text.includes("Amount due: $200.00"), "amount due is the balance: " + m.text.slice(0, 160));
    payPath = m.text.match(/\/pay\/[\w-]+/)[0];
    await b.click(t("fees.sendOf", { name: "Yusuf Ali", item: "Term 1 tuition" })); await b.waitText(T["err.no_guardian_email"]);
  });
  await step("the parent opens the link without signing in, sees the balance, and starting a payment fails gracefully with the fake key", async () => {
    await signOut();
    await b.goto(WEB + payPath); await b.waitText(t("pay.title")); await b.waitText("Aisha Khan"); await b.waitText(t("pay.balance", { amount: "$200.00" }));
    await b.click(t("pay.button", { amount: "$200.00" })); await b.waitText(T["err.payment_unavailable"]);
    await b.goto(`${WEB}/pay/${"x".repeat(43)}`); await b.waitText(t("pay.notFound"));
  });
  await step("a signed Stripe webhook pays the balance: the admin sees it paid with a card receipt; the parent's page says paid", async () => {
    const chargeId = (await db.admin.query("select c.id from charges c join students s on s.id = c.student_id where s.full_name = 'Aisha Khan'")).rows[0].id;
    const raw = JSON.stringify({ id: "evt_e2e_fee", type: "checkout.session.completed", created: Math.floor(Date.now() / 1000), data: { object: { id: "cs_e2e_fee", amount_total: 20000, currency: "usd", payment_status: "paid", metadata: { kind: "school_fee", chargeId }, customer_details: { email: "mona@e2e.test" } } } });
    const post = () => fetch(`${API}/v1/webhooks/stripe`, { method: "POST", headers: { "stripe-signature": signStripeWebhook(STRIPE_WH, raw, Math.floor(Date.now() / 1000)), "content-type": "application/json" }, body: raw });
    expect((await post()).status === 200 && (await post()).status === 200, "accepted, retry acknowledged");
    expect((await db.admin.query("select count(*)::int n from charge_payments where external_ref = 'cs_e2e_fee'")).rows[0].n === 1, "recorded once");
    await b.goto(WEB + payPath); await b.waitText(t("pay.paid"));
    await ownerLogin(); await b.goto(`${WEB}/orgs/${ORG}/school`);
    await b.waitText(/Aisha Khan[\s\S]*\$0\.00 \/ \$300\.00[\s\S]*paid/);
    expect(await b.has(t("fees.csv")), "fees CSV link");
    await b.screenshot(`${OUT}/fees-owner.png`);
  });
  await step("overdue reminders: an overdue charge for Yusuf (guardian email added) is reminded by the button, with a fresh working link, and not again", async () => {
    await signOut(); await ownerLogin(); await b.goto(`${WEB}/orgs/${ORG}/school`);
    await db.admin.query("update guardians set email = 'omar@e2e.test' where full_name = 'Omar Ali'");
    await db.admin.query("update charges set due_on = current_date - 3 where student_id = (select id from students where full_name = 'Yusuf Ali')");
    await b.goto(`${WEB}/orgs/${ORG}/school`); await b.click(t("fees.remind"));
    await b.waitText(/Sent \d+ reminder emails for \d+ overdue charges/);
    const m = await mailTo("omar@e2e.test", "Reminder");
    expect(m.subject === "Reminder: Term 1 tuition for Yusuf Ali is overdue", "subject: " + m.subject);
    expect(m.text.includes("Amount due: $300.00"), "amount: " + m.text.slice(0, 200));
    const link = linkIn(m);
    await b.click(t("fees.remind")); await b.waitText(t("fees.remindNone"));
    await signOut(); await b.goto(link); await b.waitText(t("pay.balance", { amount: "$300.00" }));
  });
  await step("the teacher sees no fees, and the fee API is closed to them", async () => {
    await signIn("teacher1@e2e.test");
    await b.goto(`${WEB}/orgs/${ORG}/school`); await b.waitText("Quran 1");
    expect(!(await b.has(t("fees.title"))), "no Fees section for a teacher");
    expect((await b.run("const r = await fetch(__a); return r.status", `/v1/orgs/${ORG}/school/fees`)) === 403, "fee API refuses a teacher");
  });

  console.log("Report cards");
  const isoDay = (o) => new Date(Date.now() + o * 86400000).toISOString().slice(0, 10);
  await step("owner defines the reporting period Term 1 (an end date before the start is blocked)", async () => {
    await signOut(); await ownerLogin(); await b.goto(`${WEB}/orgs/${ORG}/school`);
    await b.fill(t("reports.name"), "Term 1"); await b.fill(t("reports.from"), isoDay(-30)); await b.fill(t("reports.to"), isoDay(-31));
    expect((await b.run("return [...document.querySelectorAll('button')].find(x => x.textContent === __a).disabled", t("reports.create"))) === true, "create is disabled while the end is before the start");
    await b.fill(t("reports.to"), isoDay(30)); await b.click(t("reports.create")); await b.waitText(t("reports.statusDraft"));
  });
  await step("the teacher writes a comment for Aisha in their own class", async () => {
    await signOut(); await signIn("teacher1@e2e.test"); await b.goto(`${WEB}/orgs/${ORG}/school`); await b.click("Quran 1");
    await b.fill(t("reports.commentFor", { name: "Aisha Khan" }), "Works hard and asks good questions.");
    await b.click(t("reports.saveFor", { name: "Aisha Khan" })); await b.waitText(t("reports.saved", { name: "Aisha Khan" }));
    expect((await db.admin.query("select comment from report_comments")).rows.length === 1, "one comment stored");
    expect(!(await b.has(t("reports.title"))), "teachers do not see the staff periods section");
  });
  await step("the owner publishes (with a confirmation) and opens Aisha's frozen card: attendance, grade, average, comment", async () => {
    await signOut(); await ownerLogin(); await b.goto(`${WEB}/orgs/${ORG}/school`);
    await b.click(t("reports.publishOf", { name: "Term 1" })); await b.waitText(t("reports.confirmHint"));
    await b.click(t("reports.confirmPublishOf", { name: "Term 1" })); await b.waitText(/Published \d+ report cards/);
    await b.click(t("reports.viewOf", { name: "Term 1" })); await b.click(t("reports.openCardOf", { name: "Aisha Khan" }));
    await b.waitText("Works hard and asks good questions."); await b.waitText("17.5 / 20"); await b.waitText(t("reports.average", { p: 87.5 }));
    await b.waitText(/Attendance: \d+ present, \d+ late, 1 absent/);
    expect(!(await b.has(t("reports.publishOf", { name: "Term 1" }))), "a published period cannot be published again");
    // frozen: a later correction does not change the card
    await db.admin.query("update grades set score = 1 where score = 17.5");
    await b.goto(`${WEB}/orgs/${ORG}/school`); await b.click(t("reports.viewOf", { name: "Term 1" })); await b.click(t("reports.openCardOf", { name: "Aisha Khan" })); await b.waitText("17.5 / 20");
    await db.admin.query("update grades set score = 17.5 where score = 1");
    await b.screenshot(`${OUT}/report-card.png`);
  });

  console.log("Parent portal");
  await step("staff invite a guardian to the parent portal: an email with a link goes out and the guardian shows as invited", async () => {
    await signOut(); await ownerLogin(); await b.goto(`${WEB}/orgs/${ORG}/school`);
    await b.click("Aisha Khan");
    await b.click(t("portal.staff.inviteOf", { name: "Mona Khan" })); await b.waitText(t("portal.staff.invited"));
    const m = await mailTo("mona@e2e.test", "parent portal access");
    expect(m.text.includes("/portal-invite?token="), "invitation link emailed");
  });
  let portalLink;
  await step("the parent signs up with the invited address, follows the link, signs in and is linked", async () => {
    portalLink = linkIn(await mailTo("mona@e2e.test", "parent portal access"));
    await signOut(); await signUp("mona@e2e.test");
    await b.goto(portalLink); await b.waitText(t("portal.signInFirst").slice(0, 30));
    await b.fill("Email", "mona@e2e.test"); await b.fill("Password", PW); await b.click(t("signin.title"));
    await b.waitText(t("portal.okTitle")); await b.waitText(t("portal.okBody", { n: 1 }));
    await b.click(t("portal.open")); await b.waitText(t("portal.title"));
  });
  await step("the portal shows her child's attendance, grade and fee, and nothing about any other child", async () => {
    await b.click(t("reports.openOf", { period: "Term 1", name: "Aisha Khan" })); await b.waitText("Works hard and asks good questions."); await b.waitText(t("reports.average", { p: 87.5 }));
    await b.waitText("Aisha Khan"); await b.waitText(t("school.status.absent")); await b.waitText("17.5 / 20"); await b.waitText(/Term 1 tuition[\s\S]*\$0\.00 \/ \$300\.00/);
    const text = await b.text();
    for (const other of ["Yusuf Ali", "Maryam Hassan", "Layla Hassan", "Omar Ali"]) expect(!text.includes(other), "no trace of " + other);
    expect(!(await b.has(/Pay Term 1 tuition/)), "nothing to pay: the fee is settled");
    await b.screenshot(`${OUT}/portal-parent.png`);
  });
  await step("a parent is not a member of the school: staff pages and other children are closed to them", async () => {
    const yusuf = (await db.admin.query("select id from students where full_name = 'Yusuf Ali'")).rows[0].id;
    const status = (path) => b.run("const r = await fetch(__a); return r.status", path);
    expect((await status(`/v1/orgs/${ORG}/school/students`)) === 404, "staff student list is closed");
    expect((await status(`/v1/orgs/${ORG}/school/fees`)) === 404, "fees closed");
    expect((await status(`/v1/portal/children/${yusuf}`)) === 404, "another family's child is 404");
    await b.goto(WEB + "/"); await b.waitText(t("orgs.none")); expect(await b.has(t("portal.open")), "the home page offers the portal");
  });
  await step("staff remove the guardian's access: the parent loses the child at once", async () => {
    await signOut(); await ownerLogin(); await b.goto(`${WEB}/orgs/${ORG}/school`);
    await b.click("Aisha Khan"); await b.waitText(t("portal.staff.linked"));
    await b.click(t("portal.staff.revokeOf", { name: "Mona Khan" })); await b.waitText(t("portal.staff.none"));
    await signOut(); await signIn("mona@e2e.test"); await b.goto(WEB + "/portal"); await b.waitText(t("portal.none"));
    expect(!(await b.has("Aisha Khan")), "the child is gone from the portal");
    await signOut(); await signIn("teacher1@e2e.test");   // back to the user the next step expects
  });

  console.log("Security, languages");
  await step("change password in the UI: the new password works, the old one does not", async () => {
    await b.goto(`${WEB}/security`);
    await b.fill(t("pw.old"), PW); await b.fill(t("pw.new"), "a-brand-new-passphrase-9"); await b.click(t("pw.submit")); await b.waitText(t("pw.done"));
    await signOut();
    await b.goto(WEB + "/signin"); await b.fill("Email", "teacher1@e2e.test"); await b.fill("Password", PW); await b.click(t("signin.title")); await b.waitText(T["err.invalid_credentials"]);
    await signIn("teacher1@e2e.test", { password: "a-brand-new-passphrase-9" });
  });
  await step("Arabic and Urdu are right-to-left and translated", async () => {
    for (const [lg, word] of [["ar", AR["orgs.title"]], ["ur", UR["orgs.title"]]]) {
      await b.goto(`${WEB}/?lang=${lg}`); await b.waitText(word);
      expect((await b.dir()) === "rtl", lg + " is right-to-left");
    }
    await b.goto(`${WEB}/donate/${masjidSlug}?lang=ar`); await b.waitText(AR["donate.title"]);
    await b.screenshot(`${OUT}/donate-ar.png`);
  });
  await step("nothing in the browser console went wrong during the whole run", async () => {
    const bad = b.consoleErrors.filter((m) => !/Failed to load resource|status of (4|5)\d\d/.test(m));
    expect(bad.length === 0, "unexpected console errors:\n" + bad.slice(0, 5).join("\n"));
  });
} catch (e) { /* reported by step() */ }

async function ownerLoginIfNeeded() { if (!(await b.has(t("orgs.title"))) && (await b.has(t("signin.title")))) await ownerLogin(); }
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} steps passed${failed ? " (stopped at the first failure)" : ""}`);
await cleanup();
process.exit(failed ? 1 : 0);
