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
let owner: U, teacher: U, teacher2: U, finance: U, outsider: U, orgId: string, base: string, classA: string, classB: string, s1: string, s2: string, s3: string, s4: string;
const as = (u: U) => ({ get: (p: string) => call("GET", base + p, { token: u.token }), post: (p: string, body?: unknown) => call("POST", base + p, { token: u.token, body }), put: (p: string, body?: unknown) => call("PUT", base + p, { token: u.token, body }), del: (p: string) => call("DELETE", base + p, { token: u.token }) });
const quiz = async (cls = classA, u = teacher, title = "Quiz", max = 20) => { const r = await as(u).post(`/classes/${cls}/assessments`, { title, maxPoints: max, heldOn: day(-1) }); expect(r.status).toBe(201); return r.json.id as string; };
const grade = (id: string, marks: { studentId: string; score: number | null; note?: string }[], u = teacher) => as(u).put(`/assessments/${id}/grades`, { marks });

beforeAll(async () => {
  const db = await createTestDb("platform_test_grades"); admin = db.admin; pool = db.pool; close = db.close;
  const auth = createAuth({ pool, secretKey: randomBytes(32), baseUrl: ORIGIN, mailer: { send: async (m) => void authMails.push(m) }, cost: { N: 2 ** 12, r: 8, p: 1 } });
  app = createApp({ pool, auth, publicOrigin: ORIGIN, rateLimit: false, log: () => {} });
  owner = await signIn("owner@gr.test", true); teacher = await signIn("teacher@gr.test"); teacher2 = await signIn("teacher2@gr.test"); finance = await signIn("fin@gr.test", true); outsider = await signIn("out@gr.test");
  orgId = (await call("POST", "/v1/orgs", { token: owner.token, body: { name: "Grades Org" } })).json.id; base = `/v1/orgs/${orgId}/school`;
  for (const [u, r] of [[teacher, "teacher"], [teacher2, "teacher"], [finance, "finance"]] as const) await admin.query("insert into memberships (org_id,user_id,role) values ($1,$2,$3)", [orgId, u.id, r]);
  const school = (await admin.query("insert into schools (org_id,name) values ($1,'S') returning id", [orgId])).rows[0].id;
  const mk = async (name: string) => (await admin.query("insert into students (org_id,school_id,full_name) values ($1,$2,$3) returning id", [orgId, school, name])).rows[0].id as string;
  classA = (await admin.query("insert into classes (org_id,school_id,name) values ($1,$2,'Maths A') returning id", [orgId, school])).rows[0].id;
  classB = (await admin.query("insert into classes (org_id,school_id,name) values ($1,$2,'Maths B') returning id", [orgId, school])).rows[0].id;
  [s1, s2, s3, s4] = [await mk("Aisha Khan"), await mk("Yusuf Ali"), await mk("Maryam Hassan"), await mk("Other Class Kid")];
  for (const s of [s1, s2, s3]) await admin.query("insert into class_students (class_id,student_id,org_id) values ($1,$2,$3)", [classA, s, orgId]);
  await admin.query("insert into class_students (class_id,student_id,org_id) values ($1,$2,$3)", [classB, s4, orgId]);
  await admin.query("insert into class_teachers (class_id,org_id,user_id) values ($1,$2,$3), ($4,$2,$5)", [classA, orgId, teacher.id, classB, teacher2.id]);
});
afterAll(() => close());

describe("assessments", () => {
  it("a teacher creates one for their own class; the list shows it with how many are graded; they cannot for another class", async () => {
    const id = await quiz(classA, teacher, "Quiz 1", 20);
    const list = (await as(teacher).get(`/classes/${classA}/assessments`)).json.assessments;
    expect(list).toEqual([{ id, classId: classA, title: "Quiz 1", maxPoints: 20, heldOn: day(-1), graded: 0, enrolled: 3, averagePercent: null }]);
    expect((await as(teacher).post(`/classes/${classB}/assessments`, { title: "x", maxPoints: 10, heldOn: day() })).status).toBe(403);
    expect((await as(owner).post(`/classes/${classB}/assessments`, { title: "Staff quiz", maxPoints: 10, heldOn: day() })).status).toBe(201);   // staff: any class
  });
  it("validates: title, maximum (more than 0, at most 10000, two decimals), a real date, no unknown fields", async () => {
    const ok = { title: "T", maxPoints: 10, heldOn: day() };
    for (const bad of [{ ...ok, title: "" }, { ...ok, title: "x".repeat(101) }, { ...ok, maxPoints: 0 }, { ...ok, maxPoints: -5 }, { ...ok, maxPoints: 10001 }, { ...ok, maxPoints: "10" }, { ...ok, heldOn: "2026-02-30" }, { ...ok, extra: 1 }, { title: "T" }])
      expect((await as(teacher).post(`/classes/${classA}/assessments`, bad)).status).toBe(400);
    expect((await as(teacher).post(`/classes/${classA}/assessments`, { ...ok, maxPoints: 12.5 })).status).toBe(201);
  });
  it("a teacher or staff can delete one with its grades; the audit trail remembers; others cannot", async () => {
    const id = await quiz(classA, teacher, "Delete me"); await grade(id, [{ studentId: s1, score: 5 }]);
    expect((await as(teacher2).del(`/assessments/${id}`)).status).toBe(403);
    expect((await as(teacher).del(`/assessments/${id}`)).status).toBe(204);
    expect((await admin.query("select count(*)::int n from grades where assessment_id = $1", [id])).rows[0].n).toBe(0);
    expect((await as(owner).del(`/assessments/${id}`)).status).toBe(404);
    expect((await admin.query("select 1 from audit_log where action = 'assessment.delete' and entity_id = $1", [id])).rowCount).toBe(1);
  });
});

describe("scores", () => {
  let id: string;
  it("saves scores (decimals, blanks, a note), shows every active enrolled student, and correcting overwrites", async () => {
    id = await quiz(classA, teacher, "Scores quiz", 20);
    expect((await grade(id, [{ studentId: s1, score: 17.5, note: "great work" }, { studentId: s2, score: null }])).json).toEqual({ saved: 2 });
    const gb = (await as(teacher).get(`/assessments/${id}`)).json;
    expect(gb.assessment).toMatchObject({ title: "Scores quiz", maxPoints: 20 });
    expect(gb.rows.map((r: any) => [r.fullName, r.score, r.note])).toEqual([["Aisha Khan", 17.5, "great work"], ["Maryam Hassan", null, null], ["Yusuf Ali", null, null]]);
    await grade(id, [{ studentId: s1, score: 18 }, { studentId: s2, score: 0 }]);
    const rows = (await as(teacher).get(`/assessments/${id}`)).json.rows;
    expect(rows.find((r: any) => r.studentId === s1)).toMatchObject({ score: 18, note: null });
    expect(rows.find((r: any) => r.studentId === s2).score).toBe(0);                       // zero is a score, not "not graded"
    expect((await admin.query("select count(*)::int n from grades where assessment_id = $1", [id])).rows[0].n).toBe(2);
  });
  it("refuses a score above the maximum or below zero, a student outside the class, and bad shapes: all or nothing", async () => {
    const before = (await admin.query("select count(*)::int n from grades")).rows[0].n;
    for (const marks of [[{ studentId: s3, score: 5 }, { studentId: s1, score: 20.01 }], [{ studentId: s1, score: -1 }], [{ studentId: s4, score: 5 }], [{ studentId: "nope", score: 5 }], [{ studentId: s1, score: "A" }], [{ studentId: s1 }], [{ studentId: s1, score: 5, extra: 1 }]])
      expect((await as(teacher).put(`/assessments/${id}/grades`, { marks })).status).toBe(400);
    expect((await as(teacher).put(`/assessments/${id}/grades`, { marks: Array.from({ length: 301 }, () => ({ studentId: s1, score: 1 })) })).status).toBe(400);
    expect((await admin.query("select count(*)::int n from grades")).rows[0].n).toBe(before);                       // nothing partial, s3's valid row included
  });
  it("a student who was withdrawn drops from the gradebook but keeps their scores in the summary", async () => {
    await admin.query("update students set status = 'withdrawn' where id = $1", [s2]);
    expect((await as(teacher).get(`/assessments/${id}`)).json.rows.map((r: any) => r.fullName)).toEqual(["Aisha Khan", "Maryam Hassan"]);
    expect((await as(teacher).get(`/classes/${classA}/grades/summary`)).json.students.map((x: any) => x.fullName)).toContain("Yusuf Ali");
    await admin.query("update students set status = 'active' where id = $1", [s2]);
  });
  it("12 parallel saves leave one row per student and no error", async () => {
    const race = await quiz(classA, teacher, "Race quiz", 10);
    const rs = await Promise.allSettled(Array.from({ length: 12 }, (_, i) => withUser(pool, teacher.id, (c) => c.query("select set_grades($1, $2::jsonb)", [race, JSON.stringify([{ studentId: s1, score: i % 10 }, { studentId: s2, score: 3 }])]))));
    expect(rs.every((r) => r.status === "fulfilled")).toBe(true);
    expect((await admin.query("select count(*)::int n from grades where assessment_id = $1", [race])).rows[0].n).toBe(2);
  });
});

describe("averages", () => {
  it("per student: earned over possible on what they were graded on (ungraded is skipped, not zero); the class average is the mean of those", async () => {
    const q1 = await quiz(classA, teacher, "Avg quiz 1", 20), q2 = await quiz(classA, teacher, "Avg quiz 2", 10);
    await grade(q1, [{ studentId: s1, score: 17.5 }, { studentId: s2, score: 10 }, { studentId: s3, score: null }]);
    await grade(q2, [{ studentId: s1, score: 8 }]);
    const sum = (await as(teacher).get(`/classes/${classA}/grades/summary`)).json;
    const by = Object.fromEntries(sum.students.map((x: any) => [x.fullName, x]));
    // earlier tests also left scores for Aisha (18/20) and Yusuf (0/20): recompute the expectation from the database
    const db = (await admin.query("select s.full_name, sum(g.score)::float e, sum(a.max_points)::float p from grades g join assessments a on a.id = g.assessment_id join students s on s.id = g.student_id where g.score is not null and g.class_id = $1 group by s.full_name", [classA])).rows;
    for (const r of db) expect(by[r.full_name].percent).toBe(Math.round((r.e * 1000) / r.p) / 10);
    expect(by["Maryam Hassan"].percent).toBeNull();                     // never graded: no percentage, not 0%
    expect(sum.classAveragePercent).toBe(Math.round((Object.values(by).filter((x: any) => x.percent !== null).reduce((s: number, x: any) => s + x.percent, 0) * 10) / Object.values(by).filter((x: any) => x.percent !== null).length) / 10);
    const list = (await as(teacher).get(`/classes/${classA}/assessments`)).json.assessments;
    expect(list.find((a: any) => a.title === "Avg quiz 1")).toMatchObject({ graded: 2, averagePercent: 68.8 });   // (87.5 + 50) / 2
  });
});

describe("who may see or change grades", () => {
  it("a teacher sees and grades only their own class; another teacher gets nothing and is refused", async () => {
    const id = await quiz(classA, teacher, "Private quiz", 10); await grade(id, [{ studentId: s1, score: 9 }]);
    expect((await as(teacher2).get(`/classes/${classA}/assessments`)).json.assessments).toEqual([]);   // row-level security hides them
    expect((await as(teacher2).get(`/assessments/${id}`)).status).toBe(404);
    expect((await as(teacher2).put(`/assessments/${id}/grades`, { marks: [{ studentId: s1, score: 1 }] })).status).toBe(403);
    expect((await as(teacher2).get(`/classes/${classA}/grades/summary`)).json.students).toEqual([]);
    expect((await admin.query("select score::float from grades where assessment_id = $1", [id])).rows[0].score).toBe(9);
  });
  it("row-level security itself: another class's teacher, finance and a stranger read no rows of grades or assessments; the class's teacher and staff do", async () => {
    const stranger = await signIn("gr-rls@x.test");
    const count = (uid: string, table: string) => withUser(pool, uid, async (c) => (await c.query(`select count(*)::int n from ${table} where class_id = $1`, [classA])).rows[0].n as number);
    expect((await admin.query("select count(*)::int n from grades where class_id = $1", [classA])).rows[0].n).toBeGreaterThan(0);
    for (const uid of [teacher2.id, finance.id, stranger.id]) { expect(await count(uid, "grades")).toBe(0); expect(await count(uid, "assessments")).toBe(0); }
    for (const uid of [teacher.id, owner.id]) { expect(await count(uid, "grades")).toBeGreaterThan(0); expect(await count(uid, "assessments")).toBeGreaterThan(0); }
  });
  it("finance and outsiders see nothing; anonymous is 401; the CSV is staff only", async () => {
    const id = await quiz(classA, teacher, "Perm quiz", 10);
    const calls: [string, string, unknown?][] = [["get", `/classes/${classA}/assessments`], ["post", `/classes/${classA}/assessments`, { title: "x", maxPoints: 1, heldOn: day() }], ["get", `/assessments/${id}`], ["put", `/assessments/${id}/grades`, { marks: [] }], ["del", `/assessments/${id}`], ["get", `/classes/${classA}/grades/summary`], ["get", `/classes/${classA}/grades/export.csv`]];
    for (const [m, p, b] of calls) {
      expect((await (as(finance) as any)[m](p, b)).status).toBe(403);
      expect((await (as(outsider) as any)[m](p, b)).status).toBe(404);
      expect((await call(m === "del" ? "DELETE" : m.toUpperCase(), base + p, { body: b })).status).toBe(401);
    }
    expect((await as(teacher).get(`/classes/${classA}/grades/export.csv`)).status).toBe(403);
  });
  it("the CSV lists every assessment as a column, guards against formulas, and is audited", async () => {
    await admin.query("update students set full_name = '=HYPERLINK(\"http://evil\")' where id = $1", [s3]);
    const r = await as(owner).get(`/classes/${classA}/grades/export.csv`);
    expect(r.status).toBe(200);
    const head = r.text.split("\r\n")[0]!;
    expect(head.startsWith("Student,")).toBe(true); expect(head).toContain("Avg quiz 1 (/20)"); expect(head.endsWith("Average %")).toBe(true);
    expect(r.text).toContain("'=HYPERLINK"); expect(r.text).not.toMatch(/(^|\r\n)=HYPERLINK/);
    expect((await admin.query("select 1 from audit_log where action = 'grades.export'")).rowCount).toBe(1);
    await admin.query("update students set full_name = 'Maryam Hassan' where id = $1", [s3]);
  });
  it("another organisation's admin reaches nothing, and the database refuses a caller with no role (null role)", async () => {
    const other = await signIn("gr-other@x.test", true);
    const org2 = (await call("POST", "/v1/orgs", { token: other.token, body: { name: "Other Gr Org" } })).json.id;
    const id = await quiz(classA, teacher, "Cross quiz", 10);
    const b2 = `/v1/orgs/${org2}/school`;
    expect((await call("PUT", `${b2}/assessments/${id}/grades`, { token: other.token, body: { marks: [{ studentId: s1, score: 1 }] } })).status).toBe(403);
    expect((await call("DELETE", `${b2}/assessments/${id}`, { token: other.token })).status).toBe(403);
    expect((await call("POST", `${b2}/classes/${classA}/assessments`, { token: other.token, body: { title: "x", maxPoints: 1, heldOn: day() } })).status).toBe(403);
    const stranger = await signIn("gr-stranger@x.test");
    const aid = (await admin.query("select id from assessments limit 1")).rows[0].id;
    await expect(withUser(pool, stranger.id, (c) => c.query("select create_assessment($1, 'x', 10, current_date)", [classA]))).rejects.toMatchObject({ code: "42501" });
    await expect(withUser(pool, stranger.id, (c) => c.query("select set_grades($1, '[]'::jsonb)", [aid]))).rejects.toMatchObject({ code: "42501" });
    await expect(withUser(pool, stranger.id, (c) => c.query("select delete_assessment($1)", [aid]))).rejects.toMatchObject({ code: "42501" });
  });
});
