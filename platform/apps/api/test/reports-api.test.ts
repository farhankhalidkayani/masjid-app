import { randomBytes } from "node:crypto";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { base32Decode, createAuth, stepOf, totpCode } from "@platform/auth";
import { createTestDb, withUser } from "@platform/db";
import { createApp } from "../src/index.ts";

let admin: pg.Client, pool: pg.Pool, close: () => Promise<void>, app: ReturnType<typeof createApp>;
const authMails: { to: string; text: string }[] = [];
const PW = "correct-horse-battery", ORIGIN = "https://app.test";
type U = { token: string; id: string };
const day = (o = 0) => new Date(Date.now() + o * 86_400_000).toISOString().slice(0, 10);

async function call(method: string, path: string, o: { token?: string; body?: unknown } = {}) {
  const res = await app.request(path, { method, headers: { ...(o.body !== undefined ? { "content-type": "application/json" } : {}), ...(o.token ? { authorization: `Bearer ${o.token}` } : {}) }, body: method === "GET" || method === "DELETE" ? undefined : o.body === undefined ? undefined : JSON.stringify(o.body) });
  const text = await res.text();
  return { status: res.status, json: text && res.headers.get("content-type")?.includes("json") ? JSON.parse(text) : null, text };
}
async function signIn(email: string, mfa = false): Promise<U> {
  await call("POST", "/v1/auth/signup", { body: { email, password: PW } });
  await call("POST", "/v1/auth/verify-email", { body: { token: new URL(authMails.at(-1)!.text.match(/https?:\S+/)![0]).searchParams.get("token")! } });
  const token = (await call("POST", "/v1/auth/login", { body: { email, password: PW } })).json.token as string;
  if (mfa) { const e = await call("POST", "/v1/auth/mfa/enroll", { token }); expect((await call("POST", "/v1/auth/mfa/confirm", { token, body: { code: totpCode(base32Decode(e.json.secret), stepOf(Date.now())) } })).status).toBe(200); }
  return { token, id: (await admin.query("select id from users where email = $1", [email])).rows[0].id };
}
let owner: U, teacher: U, teacher2: U, finance: U, outsider: U, mona: U, other: U, orgId: string, base: string, school: string, school2: string, classA: string, classB: string, classOther: string;
let aisha: string, yusuf: string, bilal: string, gone: string, loner: string, period: string;
const as = (u: U) => ({ get: (p: string) => call("GET", base + p, { token: u.token }), post: (p: string, body?: unknown) => call("POST", base + p, { token: u.token, body }), put: (p: string, body?: unknown) => call("PUT", base + p, { token: u.token, body }) });
const comment = (u: U, per: string, cls: string, st: string, text: string) => as(u).put(`/report-periods/${per}/comments`, { classId: cls, studentId: st, comment: text });
const card = async (per: string, st: string) => (await as(owner).get(`/report-periods/${per}/cards/${st}`)).json;

beforeAll(async () => {
  const db = await createTestDb("platform_test_reports"); admin = db.admin; pool = db.pool; close = db.close;
  const auth = createAuth({ pool, secretKey: randomBytes(32), baseUrl: ORIGIN, mailer: { send: async (m) => void authMails.push(m) }, cost: { N: 2 ** 12, r: 8, p: 1 } });
  app = createApp({ pool, auth, publicOrigin: ORIGIN, rateLimit: false, log: () => {} });
  owner = await signIn("owner@rc.test", true); teacher = await signIn("teacher@rc.test"); teacher2 = await signIn("teacher2@rc.test"); finance = await signIn("fin@rc.test", true); outsider = await signIn("out@rc.test"); mona = await signIn("mona@rc.test"); other = await signIn("rc-other@x.test", true);
  orgId = (await call("POST", "/v1/orgs", { token: owner.token, body: { name: "Reports Org" } })).json.id; base = `/v1/orgs/${orgId}/school`;
  for (const [u, r] of [[teacher, "teacher"], [teacher2, "teacher"], [finance, "finance"]] as const) await admin.query("insert into memberships (org_id,user_id,role) values ($1,$2,$3)", [orgId, u.id, r]);
  school = (await admin.query("insert into schools (org_id,name) values ($1,'Reports School') returning id", [orgId])).rows[0].id;
  school2 = (await admin.query("insert into schools (org_id,name) values ($1,'Other School') returning id", [orgId])).rows[0].id;
  classA = (await admin.query("insert into classes (org_id,school_id,name) values ($1,$2,'Maths A') returning id", [orgId, school])).rows[0].id;
  classB = (await admin.query("insert into classes (org_id,school_id,name) values ($1,$2,'Arabic B') returning id", [orgId, school])).rows[0].id;
  classOther = (await admin.query("insert into classes (org_id,school_id,name) values ($1,$2,'Elsewhere') returning id", [orgId, school2])).rows[0].id;
  const mk = async (n: string, sch = school) => (await admin.query("insert into students (org_id,school_id,full_name,grade) values ($1,$2,$3,'3') returning id", [orgId, sch, n])).rows[0].id as string;
  [aisha, yusuf, bilal, gone, loner] = [await mk("Aisha Khan"), await mk("Yusuf Ali"), await mk("Bilal Khan"), await mk("Gone Kid"), await mk("No Class Kid")];
  await admin.query("update students set status = 'withdrawn' where id = $1", [gone]);
  for (const [cls, s] of [[classA, aisha], [classA, yusuf], [classA, gone], [classB, aisha], [classB, bilal]] as const) await admin.query("insert into class_students (class_id,student_id,org_id) values ($1,$2,$3)", [cls, s, orgId]);
  await admin.query("insert into class_teachers (class_id,org_id,user_id) values ($1,$2,$3), ($4,$2,$5)", [classA, orgId, teacher.id, classB, teacher2.id]);
  await admin.query("insert into portal_links (org_id,guardian_id,user_id) values ($1,(insert_guardian),$2)".replace("(insert_guardian)", `(select id from guardians where student_id = '${aisha}')`), [orgId, mona.id]).catch(() => undefined);
});
afterAll(() => close());

describe("reporting periods", () => {
  it("staff create one for a school; validation; names are unique per school; teachers may look, not create", async () => {
    const r = await as(owner).post("/report-periods", { schoolId: school, name: "Term 1", startsOn: day(-60), endsOn: day(-10) });
    expect(r.status).toBe(201); period = r.json.id;
    expect((await as(owner).get("/report-periods")).json.periods).toEqual([{ id: period, schoolId: school, name: "Term 1", startsOn: day(-60), endsOn: day(-10), published: false, cards: 0 }]);
    for (const bad of [{ name: "" }, { name: "x".repeat(101) }, { startsOn: "2026-02-30" }, { startsOn: day(0), endsOn: day(-1) }, { schoolId: "nope" }, { extra: 1 }])
      expect((await as(owner).post("/report-periods", { schoolId: school, name: "T", startsOn: day(-5), endsOn: day(-1), ...bad })).status).toBe(400);
    expect((await as(owner).post("/report-periods", { schoolId: school, name: "Term 1", startsOn: day(-5), endsOn: day(-1) })).status).toBe(409);
    expect((await as(owner).post("/report-periods", { schoolId: "00000000-0000-4000-8000-000000000000", name: "X", startsOn: day(-5), endsOn: day(-1) })).status).toBe(404);
    expect((await as(teacher).get("/report-periods")).json.periods).toHaveLength(1);
    expect((await as(teacher).post("/report-periods", { schoolId: school, name: "Mine", startsOn: day(-5), endsOn: day(-1) })).status).toBe(403);
    expect((await as(finance).get("/report-periods")).status).toBe(403);
    expect((await as(outsider).get("/report-periods")).status).toBe(404);
  });
});

describe("teacher comments", () => {
  it("a teacher writes, replaces and clears a comment for a student of their own class", async () => {
    expect((await comment(teacher, period, classA, aisha, "Works hard and asks good questions.")).status).toBe(200);
    expect((await as(teacher).get(`/report-periods/${period}/comments?classId=${classA}`)).json.rows.map((r: any) => [r.fullName, r.comment])).toEqual([["Aisha Khan", "Works hard and asks good questions."], ["Yusuf Ali", null]]);   // withdrawn students are not listed
    await comment(teacher, period, classA, aisha, "Replaced text.");
    expect((await admin.query("select comment from report_comments where student_id = $1 and class_id = $2", [aisha, classA])).rows).toEqual([{ comment: "Replaced text." }]);
    await comment(teacher, period, classA, yusuf, "Temporary"); await comment(teacher, period, classA, yusuf, "   ");
    expect((await admin.query("select count(*)::int n from report_comments where student_id = $1", [yusuf])).rows[0].n).toBe(0);   // blank clears
    await comment(teacher, period, classA, aisha, "Works hard and asks good questions.");
  });
  it("refuses: another class's teacher, a student not in the class, a class of another school, too long, unknown fields", async () => {
    expect((await comment(teacher2, period, classA, aisha, "not mine")).status).toBe(403);
    expect((await comment(teacher, period, classA, bilal, "not in this class")).status).toBe(400);
    expect((await comment(owner, period, classOther, aisha, "other school")).status).toBe(400);
    expect((await comment(teacher, period, classA, aisha, "x".repeat(1001))).status).toBe(400);
    expect((await as(teacher).put(`/report-periods/${period}/comments`, { classId: classA, studentId: aisha, comment: "x", extra: 1 })).status).toBe(400);
    expect((await comment(finance, period, classA, aisha, "finance")).status).toBe(403);
    expect((await comment(outsider, period, classA, aisha, "out")).status).toBe(404);
    expect((await admin.query("select comment from report_comments where student_id = $1 and class_id = $2", [aisha, classA])).rows[0].comment).toBe("Works hard and asks good questions.");
  });
  it("another teacher sees no comments for a class they do not teach; staff see all", async () => {
    expect((await as(teacher2).get(`/report-periods/${period}/comments?classId=${classA}`)).json.rows).toEqual([]);
    expect((await as(owner).get(`/report-periods/${period}/comments?classId=${classA}`)).json.rows).toHaveLength(2);
    expect((await as(owner).get(`/report-periods/${period}/comments`)).status).toBe(400);
  });
});

describe("publishing freezes a snapshot", () => {
  beforeAll(async () => {
    const a = (s: string, cls: string, d: string, st: string) => admin.query("insert into attendance (org_id,class_id,student_id,on_date,status) values ($1,$2,$3,$4,$5)", [orgId, cls, s, d, st]);
    // Aisha in Maths A: inside the period (inclusive ends) present x2, late, absent, excused; outside: one day before and after
    for (const [d, st] of [[day(-60), "present"], [day(-30), "present"], [day(-20), "late"], [day(-10), "absent"], [day(-11), "excused"], [day(-61), "absent"], [day(-9), "absent"]] as const) await a(aisha, classA, d, st);
    await a(aisha, classB, day(-30), "present");
    const q = async (cls: string, title: string, max: number, d: string) => (await admin.query("insert into assessments (org_id,class_id,title,max_points,held_on) values ($1,$2,$3,$4,$5) returning id", [orgId, cls, title, max, d])).rows[0].id as string;
    const g = (aid: string, s: string, cls: string, score: number | null) => admin.query("insert into grades (assessment_id,student_id,org_id,class_id,score) values ($1,$2,$3,$4,$5)", [aid, s, orgId, cls, score]);
    const q1 = await q(classA, "Quiz 1", 20, day(-40)), q2 = await q(classA, "Test 1", 10, day(-15)), q3 = await q(classA, "Ungraded", 10, day(-14)), q4 = await q(classA, "Before term", 10, day(-70)), q5 = await q(classA, "After term", 10, day(-5));
    await g(q1, aisha, classA, 17.5); await g(q2, aisha, classA, 8); await g(q3, aisha, classA, null); await g(q4, aisha, classA, 10); await g(q5, aisha, classA, 10); await g(q1, yusuf, classA, 12);
  });
  it("only staff publish; teachers, finance and outsiders are refused", async () => {
    for (const u of [teacher, finance]) expect((await as(u).post(`/report-periods/${period}/publish`)).status).toBe(403);
    expect((await as(outsider).post(`/report-periods/${period}/publish`)).status).toBe(404);
    expect((await admin.query("select published_at from report_periods where id = $1", [period])).rows[0].published_at).toBeNull();
  });
  it("creates a card for each active student enrolled in a class of the school (not withdrawn, not class-less, not another school's)", async () => {
    const r = await as(owner).post(`/report-periods/${period}/publish`);
    expect(r.json).toEqual({ published: 3 });
    expect((await as(owner).get(`/report-periods/${period}/cards`)).json.cards.map((c: any) => c.fullName)).toEqual(["Aisha Khan", "Bilal Khan", "Yusuf Ali"]);
    expect((await as(owner).get("/report-periods")).json.periods[0]).toMatchObject({ published: true, cards: 3 });
  });
  it("the card holds attendance and scored grades inside the period only (ends included), the average, and the comment, per class", async () => {
    const c = await card(period, aisha);
    expect(c.student).toEqual({ name: "Aisha Khan", grade: "3" });
    expect(c.school).toBe("Reports School");
    expect(c.period).toEqual({ name: "Term 1", startsOn: day(-60), endsOn: day(-10) });
    const maths = c.classes.find((x: any) => x.name === "Maths A");
    expect(maths.attendance).toEqual({ present: 2, late: 1, absent: 1, excused: 1 });                // day(-61) and day(-9) are outside
    expect(maths.grades).toEqual([{ title: "Quiz 1", heldOn: day(-40), score: 17.5, max: 20 }, { title: "Test 1", heldOn: day(-15), score: 8, max: 10 }]);   // ungraded, before and after are out
    expect(maths.averagePercent).toBe(85);                                                          // (17.5 + 8) / 30
    expect(maths.comment).toBe("Works hard and asks good questions.");
    const arabic = c.classes.find((x: any) => x.name === "Arabic B");
    expect(arabic).toMatchObject({ attendance: { present: 1, late: 0, absent: 0, excused: 0 }, grades: [], averagePercent: null, comment: null });
    expect(c.classes.map((x: any) => x.name)).toEqual(["Arabic B", "Maths A"]);
  });
  it("no trace of other students or of staff-only data in a card", async () => {
    const text = JSON.stringify(await card(period, aisha));
    for (const other of ["Yusuf", "Bilal", "Gone Kid", "Elsewhere"]) expect(text).not.toContain(other);
  });
  it("publishing twice is refused; comments can no longer change; the card is frozen against later corrections; late enrolments get no card", async () => {
    expect((await as(owner).post(`/report-periods/${period}/publish`)).status).toBe(409);
    expect((await comment(teacher, period, classA, aisha, "too late")).status).toBe(409);
    const before = JSON.stringify(await card(period, aisha));
    await admin.query("update grades set score = 1 where student_id = $1 and score = 17.5", [aisha]);
    await admin.query("insert into attendance (org_id,class_id,student_id,on_date,status) values ($1,$2,$3,$4,'absent')", [orgId, classA, aisha, day(-25)]);
    expect(JSON.stringify(await card(period, aisha))).toBe(before);
    await admin.query("insert into class_students (class_id,student_id,org_id) values ($1,$2,$3)", [classA, loner, orgId]);
    expect((await as(owner).get(`/report-periods/${period}/cards/${loner}`)).status).toBe(404);
  });
  it("8 parallel publishes of a fresh period make exactly one set of cards", async () => {
    const p2 = (await as(owner).post("/report-periods", { schoolId: school, name: "Race term", startsOn: day(-60), endsOn: day(-10) })).json.id;
    const rs = await Promise.all(Array.from({ length: 8 }, () => as(owner).post(`/report-periods/${p2}/publish`)));
    expect(rs.filter((r) => r.status === 200)).toHaveLength(1);
    expect(rs.filter((r) => r.status === 409)).toHaveLength(7);
    expect((await admin.query("select count(*)::int n from report_cards where period_id = $1", [p2])).rows[0].n).toBe(4);   // loner joined Maths A meanwhile
  });
});

describe("who may read cards", () => {
  it("staff only for the staff routes; teachers, finance, outsiders and parents are refused; another organisation sees nothing", async () => {
    for (const u of [teacher, finance]) { expect((await as(u).get(`/report-periods/${period}/cards`)).status).toBe(403); expect((await as(u).get(`/report-periods/${period}/cards/${aisha}`)).status).toBe(403); }
    expect((await as(outsider).get(`/report-periods/${period}/cards`)).status).toBe(404);
    expect((await as(mona).get(`/report-periods/${period}/cards/${aisha}`)).status).toBe(404);
    expect((await call("GET", `${base}/report-periods/${period}/cards`)).status).toBe(401);
    const org2 = (await call("POST", "/v1/orgs", { token: other.token, body: { name: "Other Rc Org" } })).json.id;
    expect((await call("GET", `/v1/orgs/${org2}/school/report-periods/${period}/cards/${aisha}`, { token: other.token })).status).toBe(404);
    expect((await call("POST", `/v1/orgs/${org2}/school/report-periods/${period}/publish`, { token: other.token })).status).toBe(403);
    expect((await call("GET", `/v1/orgs/${org2}/school/report-periods`, { token: other.token })).json.periods).toEqual([]);
  });
  it("the database: teachers read comments of their classes only, cards are staff-only, parents and strangers see no rows and cannot publish or comment", async () => {
    const stranger = await signIn("rc-stranger@x.test");
    const rows = (uid: string, t: string) => withUser(pool, uid, async (c) => (await c.query(`select * from ${t}`)).rowCount);
    expect(await rows(teacher.id, "report_comments")).toBeGreaterThan(0);
    expect(await rows(teacher2.id, "report_comments")).toBe(0);
    for (const uid of [teacher.id, finance.id, mona.id, stranger.id]) expect(await rows(uid, "report_cards"), "cards").toBe(0);
    for (const uid of [mona.id, stranger.id, finance.id]) { expect(await rows(uid, "report_periods"), "periods").toBe(0); expect(await rows(uid, "report_comments"), "comments").toBe(0); }
    await expect(withUser(pool, teacher.id, (c) => c.query("select publish_report_period($1)", [period]))).rejects.toMatchObject({ code: "42501" });
    await expect(withUser(pool, stranger.id, (c) => c.query("select set_report_comment($1,$2,$3,'x')", [period, classA, aisha]))).rejects.toMatchObject({ code: "42501" });
    await expect(withUser(pool, stranger.id, (c) => c.query("select create_report_period($1,'x',current_date,current_date)", [school]))).rejects.toMatchObject({ code: "42501" });
  });
});

describe("parents see published cards of their own children", () => {
  beforeAll(async () => {
    // link Mona to Aisha only (the setup's insert may not have matched a guardian), via a guardian record
    const g = (await admin.query("insert into guardians (org_id,student_id,full_name,email) values ($1,$2,'Mona','mona@rc.test') returning id", [orgId, aisha])).rows[0].id;
    await admin.query("insert into portal_links (org_id,guardian_id,user_id) values ($1,$2,$3) on conflict do nothing", [orgId, g, mona.id]);
  });
  it("the portal returns the frozen cards of a linked child, newest period first, and nothing about other children", async () => {
    const r = await call("GET", `/v1/portal/children/${aisha}/reports`, { token: mona.token });
    expect(r.status).toBe(200);
    expect(r.json.reports.map((x: any) => x.periodName)).toEqual(["Race term", "Term 1"]);          // same end date: by name
    const c = r.json.reports.find((x: any) => x.periodName === "Term 1").snapshot;
    expect(c.classes.find((x: any) => x.name === "Maths A")).toMatchObject({ averagePercent: 85, comment: "Works hard and asks good questions." });
    expect(JSON.stringify(r.json)).not.toMatch(/Yusuf|Bilal/);
  });
  it("an unpublished period is invisible; another family's child and an unlinked parent get 404", async () => {
    await as(owner).post("/report-periods", { schoolId: school, name: "Term 2", startsOn: day(-5), endsOn: day(30) });
    expect((await call("GET", `/v1/portal/children/${aisha}/reports`, { token: mona.token })).json.reports.map((x: any) => x.periodName)).toEqual(["Race term", "Term 1"]);   // Term 2 is not published: invisible
    expect((await call("GET", `/v1/portal/children/${yusuf}/reports`, { token: mona.token })).status).toBe(404);
    expect((await call("GET", `/v1/portal/children/${aisha}/reports`, { token: other.token })).status).toBe(404);
    expect((await call("GET", `/v1/portal/children/${aisha}/reports`)).status).toBe(401);
  });
});
