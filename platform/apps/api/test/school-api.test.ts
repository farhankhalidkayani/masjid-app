import { randomBytes } from "node:crypto";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { base32Decode, createAuth, stepOf, totpCode } from "@platform/auth";
import { createTestDb, withUser } from "@platform/db";
import { createApp } from "../src/index.ts";

let admin: pg.Client, pool: pg.Pool, close: () => Promise<void>, app: ReturnType<typeof createApp>;
const mails: { to: string; text: string }[] = [];
const sent: { to: string; subject: string; text: string }[] = [];   // emails sent by the app itself (absence notices, invitations)
let failMail = false;
const PW = "correct-horse-battery", ORIGIN = "http://localhost:5173";
type U = { token: string; id: string };
const day = (offset = 0) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

async function call(method: string, path: string, o: { token?: string; body?: unknown } = {}) {
  const res = await app.request(path, { method, headers: { ...(o.body !== undefined ? { "content-type": "application/json" } : {}), ...(o.token ? { authorization: `Bearer ${o.token}` } : {}) }, body: method === "GET" ? undefined : o.body === undefined ? undefined : JSON.stringify(o.body) });
  const text = await res.text();
  return { status: res.status, json: text && res.headers.get("content-type")?.includes("json") ? JSON.parse(text) : null, text };
}
async function signIn(email: string, mfa = false): Promise<U> {
  await call("POST", "/v1/auth/signup", { body: { email, password: PW } });
  await call("POST", "/v1/auth/verify-email", { body: { token: new URL(mails.at(-1)!.text.match(/https?:\S+/)![0]).searchParams.get("token")! } });
  const token = (await call("POST", "/v1/auth/login", { body: { email, password: PW } })).json.token as string;
  if (mfa) {
    const e = await call("POST", "/v1/auth/mfa/enroll", { token });
    expect((await call("POST", "/v1/auth/mfa/confirm", { token, body: { code: totpCode(base32Decode(e.json.secret), stepOf(Date.now())) } })).status).toBe(200);
  }
  return { token, id: (await admin.query("select id from users where email = $1", [email])).rows[0].id };
}

let owner: U, teacher: U, teacher2: U, finance: U, outsider: U, orgId: string, base: string;
let school: string, classA: string, classB: string, s1: string, s2: string, s3: string;
const as = (u: U) => ({ get: (p: string) => call("GET", base + p, { token: u.token }), post: (p: string, body?: unknown) => call("POST", base + p, { token: u.token, body }), put: (p: string, body?: unknown) => call("PUT", base + p, { token: u.token, body }), patch: (p: string, body?: unknown) => call("PATCH", base + p, { token: u.token, body }), del: (p: string) => call("DELETE", base + p, { token: u.token }) });

beforeAll(async () => {
  const db = await createTestDb("platform_test_school");
  admin = db.admin; pool = db.pool; close = db.close;
  const auth = createAuth({ pool: db.pool, secretKey: randomBytes(32), baseUrl: "https://app.test", cost: { N: 2 ** 12, r: 8, p: 1 }, mailer: { send: async (m) => void mails.push(m) } });
  app = createApp({ pool: db.pool, auth, publicOrigin: ORIGIN, mailer: { send: async (m) => { if (failMail) throw new Error("relay down"); sent.push(m); } }, rateLimit: false, log: () => {} });
  owner = await signIn("owner@school.test", true);
  teacher = await signIn("teacher@school.test"); teacher2 = await signIn("teacher2@school.test");
  finance = await signIn("fin@school.test", true); outsider = await signIn("out@school.test");
  orgId = (await call("POST", "/v1/orgs", { token: owner.token, body: { name: "Al Noor School" } })).json.id;
  base = `/v1/orgs/${orgId}/school`;
  for (const [u, role] of [[teacher, "teacher"], [teacher2, "teacher"], [finance, "finance"]] as const) await admin.query("insert into memberships (org_id,user_id,role) values ($1,$2,$3)", [orgId, u.id, role]);
});
afterAll(() => close());

describe("staff set up a school", () => {
  it("creates a school, students with guardians, classes, enrolment and teachers", async () => {
    const o = as(owner);
    school = (await o.post("/schools", { name: "Main campus" })).json.id;
    expect((await o.get("/schools")).json.schools).toEqual([{ id: school, name: "Main campus", notifyAbsent: false, notifyLang: "en", remindOverdue: false, slug: null, acceptingApplications: false }]);
    s1 = (await o.post("/students", { schoolId: school, fullName: "Aisha Khan", grade: "3", dateOfBirth: "2016-04-02" })).json.id;
    s2 = (await o.post("/students", { schoolId: school, fullName: "=HYPERLINK(\"http://evil\")", grade: "3" })).json.id;
    s3 = (await o.post("/students", { schoolId: school, fullName: "Yusuf Ali" })).json.id;
    expect((await o.post(`/students/${s1}/guardians`, { fullName: "Mona Khan", relationship: "mother", phone: "+1 555 0100", email: "Mona@X.test", isPrimary: true })).status).toBe(201);
    expect((await o.post(`/students/${s1}/guardians`, { fullName: "Omar Khan", relationship: "father", isPrimary: true })).status).toBe(201);
    const d = (await o.get(`/students/${s1}`)).json;
    expect(d.guardians.map((g: any) => [g.fullName, g.isPrimary])).toEqual([["Omar Khan", true], ["Mona Khan", false]]); // one primary at a time
    expect(d.guardians.find((g: any) => g.fullName === "Mona Khan").email).toBe("mona@x.test");
    classA = (await o.post("/classes", { schoolId: school, name: "Quran 1" })).json.id;
    classB = (await o.post("/classes", { schoolId: school, name: "Arabic 2" })).json.id;
    for (const s of [s1, s2]) expect((await o.post(`/classes/${classA}/students`, { studentId: s })).status).toBe(201);
    expect((await o.post(`/classes/${classB}/students`, { studentId: s3 })).status).toBe(201);
    expect((await o.post(`/classes/${classA}/teachers`, { userId: teacher.id })).status).toBe(201);
    expect((await o.post(`/classes/${classB}/teachers`, { userId: teacher2.id })).status).toBe(201);
    const k = (await o.get(`/classes/${classA}`)).json;
    expect(k.class).toMatchObject({ name: "Quran 1", students: 2 });
    expect(k.teachers.map((t: any) => t.email)).toEqual(["teacher@school.test"]);
    expect((await o.get("/classes")).json.classes.map((c: any) => [c.name, c.students])).toEqual([["Arabic 2", 1], ["Quran 1", 2]]);
  });
  it("edits and withdraws a student, searches, filters by class; withdrawn students cannot be enrolled", async () => {
    const o = as(owner);
    expect((await o.patch(`/students/${s3}`, { grade: "4", fullName: "Yusuf A. Ali" })).status).toBe(200);
    expect((await o.get("/students?q=yusuf")).json.students.map((s: any) => [s.fullName, s.grade])).toEqual([["Yusuf A. Ali", "4"]]);
    expect((await o.get(`/students?classId=${classA}`)).json.students).toHaveLength(2);
    const w = (await o.post("/students", { schoolId: school, fullName: "Left School" })).json.id;
    await o.patch(`/students/${w}`, { status: "withdrawn" });
    expect((await o.get("/students?status=withdrawn")).json.students.map((s: any) => s.fullName)).toEqual(["Left School"]);
    expect((await o.post(`/classes/${classA}/students`, { studentId: w })).status).toBe(409);
    expect((await o.patch(`/students/${w}`, {})).status).toBe(400);
    expect((await o.patch("/students/00000000-0000-4000-8000-000000000000", { grade: "1" })).status).toBe(404);
  });
  it("a student of another school cannot be enrolled; only teachers of the organisation can be assigned", async () => {
    const o = as(owner);
    const other = (await o.post("/schools", { name: "Weekend school" })).json.id;
    const x = (await o.post("/students", { schoolId: other, fullName: "Weekend Kid" })).json.id;
    expect((await o.post(`/classes/${classA}/students`, { studentId: x })).status).toBe(400);
    expect((await o.post(`/classes/${classA}/teachers`, { userId: finance.id })).status).toBe(400);
    expect((await o.post(`/classes/${classA}/teachers`, { userId: outsider.id })).status).toBe(400);
    expect((await o.post(`/classes/${classA}/teachers`, { userId: owner.id })).status).toBe(201); // owners and admins may teach too
    expect((await o.del(`/classes/${classA}/teachers/${owner.id}`)).status).toBe(204);
  });
  it("validates input strictly", async () => {
    const o = as(owner);
    expect((await o.post("/students", { schoolId: school, fullName: "" })).status).toBe(400);
    expect((await o.post("/students", { schoolId: "nope", fullName: "X" })).status).toBe(400);
    expect((await o.post("/students", { schoolId: school, fullName: "X", status: "withdrawn" })).status).toBe(400);
    expect((await o.post("/students", { schoolId: "00000000-0000-4000-8000-000000000000", fullName: "X" })).status).toBe(400); // unknown school: foreign key
    expect((await o.post("/classes", { schoolId: school, name: "Quran 1" })).status).toBe(409); // duplicate name in the school
    expect((await o.get("/students?status=nope")).status).toBe(400);
  });
});

describe("a teacher sees only their own classes", () => {
  it("lists only assigned classes and their students; other classes and students are 404, not 403", async () => {
    const t = as(teacher);
    expect((await t.get("/classes")).json.classes.map((c: any) => c.name)).toEqual(["Quran 1"]);
    expect((await t.get("/students")).json.students.map((s: any) => s.fullName).sort()).toEqual(["=HYPERLINK(\"http://evil\")", "Aisha Khan"]);
    expect((await t.get(`/classes/${classB}`)).status).toBe(404);
    expect((await t.get(`/students/${s3}`)).status).toBe(404);
    expect((await t.get(`/classes/${classB}/attendance`)).json.roster).toEqual([]);
    const own = (await t.get(`/students/${s1}`)).json;
    expect(own.guardians).toHaveLength(2);                      // contact details of their own students
    expect(own.classes.map((c: any) => c.name)).toEqual(["Quran 1"]);
    expect((await as(teacher2).get("/classes")).json.classes.map((c: any) => c.name)).toEqual(["Arabic 2"]);
  });
  it("cannot create, edit, enrol, assign or download", async () => {
    const t = as(teacher);
    expect((await t.post("/students", { schoolId: school, fullName: "X" })).status).toBe(403);
    expect((await t.patch(`/students/${s1}`, { grade: "9" })).status).toBe(403);
    expect((await t.post("/classes", { schoolId: school, name: "X" })).status).toBe(403);
    expect((await t.post(`/classes/${classA}/students`, { studentId: s3 })).status).toBe(403);
    expect((await t.post(`/classes/${classA}/teachers`, { userId: teacher2.id })).status).toBe(403);
    expect((await t.post(`/students/${s1}/guardians`, { fullName: "X" })).status).toBe(403);
    expect((await t.get(`/classes/${classA}/attendance/export.csv`)).status).toBe(403);
    expect((await t.post("/schools", { name: "X" })).status).toBe(403);
    expect((await admin.query("select grade from students where id = $1", [s1])).rows[0].grade).toBe("3");
  });
  it("a teacher also works without a second factor (it is not required for teachers)", async () => {
    expect((await as(teacher).get("/classes")).status).toBe(200);
  });
});

describe("attendance", () => {
  const marks = (a: string, b: string) => [{ studentId: s1, status: a }, { studentId: s2, status: b }];
  it("a teacher marks their class; the roster shows it; correcting a day overwrites it", async () => {
    const t = as(teacher), d = day();
    expect((await t.put(`/classes/${classA}/attendance`, { date: d, marks: marks("present", "absent") })).json).toEqual({ saved: 2, notified: 0 });
    let r = (await t.get(`/classes/${classA}/attendance?date=${d}`)).json;
    expect(r.roster.map((x: any) => [x.fullName, x.status])).toEqual([["=HYPERLINK(\"http://evil\")", "absent"], ["Aisha Khan", "present"]]);
    expect((await t.put(`/classes/${classA}/attendance`, { date: d, marks: [{ studentId: s2, status: "late", note: "bus" }] })).json.saved).toBe(1);
    r = (await t.get(`/classes/${classA}/attendance?date=${d}`)).json;
    expect(r.roster.find((x: any) => x.studentId === s2)).toMatchObject({ status: "late", note: "bus" });
    expect(r.roster.find((x: any) => x.studentId === s1).status).toBe("present");     // untouched
    expect((await admin.query("select count(*)::int n from attendance where class_id = $1 and on_date = $2", [classA, d])).rows[0].n).toBe(2); // corrected, not duplicated
    expect((await admin.query("select count(*)::int n from audit_log where action = 'attendance.set' and actor_id = $1", [teacher.id])).rows[0].n).toBe(2);
  });
  it("a day nobody marked yet shows every student as unmarked", async () => {
    expect((await as(teacher).get(`/classes/${classA}/attendance?date=${day(-1)}`)).json.roster.map((x: any) => x.status)).toEqual([null, null]);
  });
  it("not another teacher's class, not a student outside the class, not unknown statuses, not the future", async () => {
    const t = as(teacher);
    expect((await as(teacher2).put(`/classes/${classA}/attendance`, { date: day(), marks: marks("present", "present") })).status).toBe(403);
    expect((await t.put(`/classes/${classB}/attendance`, { date: day(), marks: [{ studentId: s3, status: "present" }] })).status).toBe(403);
    expect((await t.put(`/classes/${classA}/attendance`, { date: day(), marks: [{ studentId: s3, status: "present" }] })).status).toBe(400); // s3 is not in class A
    expect((await t.put(`/classes/${classA}/attendance`, { date: day(), marks: [{ studentId: s1, status: "asleep" }] })).status).toBe(400);
    expect((await t.put(`/classes/${classA}/attendance`, { date: day(5), marks: marks("present", "present") })).status).toBe(400);
    expect((await t.put(`/classes/${classA}/attendance`, { date: day(), marks: [{ studentId: s1, status: "present", extra: 1 }] })).status).toBe(400);
    expect((await t.put(`/classes/${classA}/attendance`, { date: "2026-02-30", marks: [] })).status).toBe(400);
    expect((await t.put(`/classes/${classA}/attendance`, { date: day(), marks: "x" })).status).toBe(400);
  });
  it("all or nothing: one bad row saves none of them", async () => {
    const before = (await admin.query("select count(*)::int n from attendance where on_date = $1", [day(-2)])).rows[0].n;
    expect((await as(teacher).put(`/classes/${classA}/attendance`, { date: day(-2), marks: [{ studentId: s1, status: "present" }, { studentId: s3, status: "present" }] })).status).toBe(400);
    expect((await admin.query("select count(*)::int n from attendance where on_date = $1", [day(-2)])).rows[0].n).toBe(before);
  });
  it("a teacher can correct the last 30 days but not older; staff can correct any past day", async () => {
    expect((await as(teacher).put(`/classes/${classA}/attendance`, { date: day(-30), marks: [{ studentId: s1, status: "present" }] })).status).toBe(200);
    expect((await as(teacher).put(`/classes/${classA}/attendance`, { date: day(-31), marks: [{ studentId: s1, status: "present" }] })).status).toBe(403);
    expect((await as(owner).put(`/classes/${classA}/attendance`, { date: day(-200), marks: [{ studentId: s1, status: "excused" }] })).status).toBe(200);
  });
  it("withdrawn students leave the daily roster but keep their history in the summary", async () => {
    const o = as(owner);
    await o.patch(`/students/${s2}`, { status: "withdrawn" });
    expect((await o.get(`/classes/${classA}/attendance?date=${day()}`)).json.roster.map((x: any) => x.fullName)).toEqual(["Aisha Khan"]);
    expect((await o.get(`/classes/${classA}/attendance/summary?from=${day(-1)}&to=${day()}`)).json.rows.map((r: any) => r.fullName)).toContain("=HYPERLINK(\"http://evil\")");
    await o.patch(`/students/${s2}`, { status: "active" });
  });
  it("the summary counts each status and the rate counts present and late over present, late and absent (excused is neutral)", async () => {
    const o = as(owner), d1 = day(-10), d2 = day(-9), d3 = day(-8), d4 = day(-7);
    await o.put(`/classes/${classA}/attendance`, { date: d1, marks: marks("present", "absent") });
    await o.put(`/classes/${classA}/attendance`, { date: d2, marks: marks("late", "absent") });
    await o.put(`/classes/${classA}/attendance`, { date: d3, marks: marks("absent", "excused") });
    await o.put(`/classes/${classA}/attendance`, { date: d4, marks: marks("present", "present") });
    const rows = (await as(teacher).get(`/classes/${classA}/attendance/summary?from=${d1}&to=${d4}`)).json.rows;
    expect(rows.find((r: any) => r.studentId === s1)).toMatchObject({ present: 2, late: 1, absent: 1, excused: 0, marked: 4, ratePercent: 75 });
    expect(rows.find((r: any) => r.studentId === s2)).toMatchObject({ present: 1, late: 0, absent: 2, excused: 1, marked: 4, ratePercent: 33 });
    expect((await o.get(`/classes/${classA}/attendance/summary?from=${d4}&to=${d1}`)).status).toBe(400);
    expect((await o.get(`/classes/${classA}/attendance/summary?from=garbage`)).status).toBe(400);
  });
  it("the CSV is for staff only, guards against spreadsheet formulas, and is audited", async () => {
    const r = await as(owner).get(`/classes/${classA}/attendance/export.csv?from=${day(-10)}&to=${day(-7)}`);
    expect(r.status).toBe(200);
    expect(r.text.split("\r\n")[0]).toBe("Student,Present,Late,Absent,Excused,Marked days,Attendance %");
    expect(r.text).toContain("'=HYPERLINK");
    expect(r.text).not.toMatch(/(^|\r\n)=HYPERLINK/);
    expect(r.text).toContain("Aisha Khan,2,1,1,0,4,75");
    expect((await admin.query("select data from audit_log where action = 'school.export'")).rows[0].data).toMatchObject({ kind: "attendance" });
  });
});

describe("nobody else sees children's data", () => {
  it("finance, outsiders and anonymous callers are refused on every school route", async () => {
    const paths = ["/schools", "/students", `/students/${s1}`, "/classes", `/classes/${classA}`, `/classes/${classA}/attendance`, `/classes/${classA}/attendance/summary`];
    for (const p of paths) {
      expect((await as(finance).get(p)).status).toBe(403);
      expect((await as(outsider).get(p)).status).toBe(404);
      expect((await call("GET", base + p)).status).toBe(401);
    }
    expect((await as(finance).put(`/classes/${classA}/attendance`, { date: day(), marks: [] })).status).toBe(403);
  });
  it("another organisation's admin cannot read, enrol or mark across the boundary", async () => {
    const other = await signIn("owner2@school.test", true);
    const org2 = (await call("POST", "/v1/orgs", { token: other.token, body: { name: "Other School" } })).json.id;
    const b2 = `/v1/orgs/${org2}/school`;
    const sch2 = (await call("POST", `${b2}/schools`, { token: other.token, body: { name: "S" } })).json.id;
    const cls2 = (await call("POST", `${b2}/classes`, { token: other.token, body: { schoolId: sch2, name: "C" } })).json.id;
    expect((await call("GET", `${b2}/students`, { token: other.token })).json.students).toEqual([]);
    expect((await call("GET", `${b2}/students/${s1}`, { token: other.token })).status).toBe(404);
    expect((await call("POST", `${b2}/classes/${cls2}/students`, { token: other.token, body: { studentId: s1 } })).status).toBe(404);   // their class, our student
    expect((await call("POST", `${b2}/classes/${classA}/students`, { token: other.token, body: { studentId: s1 } })).status).toBe(403);  // our class: forbidden by the database
    expect((await call("PUT", `${b2}/classes/${classA}/attendance`, { token: other.token, body: { date: day(), marks: [{ studentId: s1, status: "present" }] } })).status).toBe(403);
    expect((await call("GET", `/v1/orgs/${orgId}/school/students`, { token: other.token })).status).toBe(404);
  });
  it("set_attendance itself refuses a caller with no role in the organisation (a null role must not slip through)", async () => {
    const stranger = await signIn("stranger@school.test");
    const before = (await admin.query("select count(*)::int n from attendance")).rows[0].n;
    await expect(withUser(pool, stranger.id, (c) => c.query("select set_attendance($1, current_date, $2::jsonb)", [classA, JSON.stringify([{ studentId: s1, status: "absent" }])]))).rejects.toMatchObject({ code: "42501" });
    expect((await admin.query("select count(*)::int n from attendance")).rows[0].n).toBe(before);
  });
  it("the database refuses a student, class and school from different organisations", async () => {
    const o2 = (await admin.query("insert into organizations (name) values ('Rogue') returning id")).rows[0].id;
    await expect(admin.query("insert into students (org_id,school_id,full_name) values ($1,$2,'x')", [o2, school])).rejects.toThrow(/foreign key/);
    await expect(admin.query("insert into attendance (org_id,class_id,student_id,on_date,status) values ($1,$2,$3,'2020-01-01','present')", [o2, classA, s1])).rejects.toThrow(/foreign key/);
  });
});

describe("teacher role administration", () => {
  it("a teacher can be invited by email and can be set on an existing member", async () => {
    const inv = await call("POST", `/v1/orgs/${orgId}/invites`, { token: owner.token, body: { email: "newteach@school.test", role: "teacher" } });
    expect(inv.status).toBe(201);
    expect((await call("PATCH", `/v1/orgs/${orgId}/members/${teacher2.id}`, { token: owner.token, body: { role: "teacher" } })).status).toBe(200);
  });
  it("removing a teacher from the organisation removes their access at once", async () => {
    const t3 = await signIn("temp-teacher@school.test");
    await admin.query("insert into memberships (org_id,user_id,role) values ($1,$2,'teacher')", [orgId, t3.id]);
    await as(owner).post(`/classes/${classA}/teachers`, { userId: t3.id });
    expect((await as(t3).get("/classes")).json.classes).toHaveLength(1);
    expect((await call("DELETE", `/v1/orgs/${orgId}/members/${t3.id}`, { token: owner.token })).status).toBe(204);
    expect((await as(t3).get("/classes")).status).toBe(404);
  });
});

describe("bulk import of students", () => {
  const imp = (u: U, csv: unknown, dryRun?: boolean, schoolId = school, b = base) => call("POST", `${b}/students/import`, { token: u.token, body: { schoolId, csv, ...(dryRun !== undefined && { dryRun }) } });
  const count = async () => (await admin.query("select count(*)::int n from students where org_id = $1", [orgId])).rows[0].n as number;
  const FILE = "Name,Grade,Date of Birth,Parent,Relationship,Phone,Email,Class\nImport One,5,2013-01-02,Parent One,father,+1 555 0001,p1@x.test,Quran 1\nImport Two,5,,,,,,\n";

  it("a dry run reports what would happen and creates nothing", async () => {
    const before = await count();
    const r = await imp(owner, FILE);
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ total: 2, toCreate: 2, committed: false, created: 0, errors: [], duplicates: [] });
    expect(await count()).toBe(before);
  });
  it("the real import creates students, a primary guardian and the class enrolment, and is audited", async () => {
    const before = await count();
    const r = await imp(owner, FILE, false);
    expect(r.json).toMatchObject({ committed: true, created: 2 });
    expect(await count()).toBe(before + 2);
    const one = (await admin.query("select id from students where full_name = 'Import One'")).rows[0].id;
    const g = (await admin.query("select full_name, relationship, email, is_primary from guardians where student_id = $1", [one])).rows;
    expect(g).toEqual([{ full_name: "Parent One", relationship: "father", email: "p1@x.test", is_primary: true }]);
    expect((await admin.query("select 1 from class_students where class_id = $1 and student_id = $2", [classA, one])).rowCount).toBe(1);
    expect((await admin.query("select data from audit_log where action = 'student.import'")).rows[0].data).toEqual({ created: 2, duplicates: 0 });
    // a teacher of that class now sees the imported child
    expect((await as(teacher).get("/students")).json.students.map((x: any) => x.fullName)).toContain("Import One");
  });
  it("importing the same file again creates nothing: every row is reported as a duplicate", async () => {
    const before = await count();
    const r = await imp(owner, FILE, false);
    expect(r.json).toMatchObject({ total: 2, toCreate: 0, committed: true, created: 0 });
    expect(r.json.duplicates.map((d: any) => d.name)).toEqual(["Import One", "Import Two"]);
    expect(await count()).toBe(before);
  });
  it("one bad row rejects the whole file: nothing is created, every problem is listed with its line", async () => {
    const before = await count();
    const r = await imp(owner, "Name,Date of Birth,Class\nGood Child,2014-01-01,\n,2014-01-01,\nBad Date,2014-99-99,\nBad Class,,Nowhere\n", false);
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ committed: false, created: 0, toCreate: 1 });
    expect(r.json.errors.map((e: any) => e.line)).toEqual([3, 4, 5]);
    expect(await count()).toBe(before);
    expect((await admin.query("select 1 from students where full_name = 'Good Child'")).rowCount).toBe(0);
  });
  it("a class of another school is not visible to the import (reported, nothing created)", async () => {
    const before = await count();
    const other = (await admin.query("insert into schools (org_id,name) values ($1,'Elsewhere') returning id", [orgId])).rows[0].id;
    await admin.query("insert into classes (org_id,school_id,name) values ($1,$2,'Elsewhere Class')", [orgId, other]);
    const r = await imp(owner, "Name,Class\nOther A,\nOther B,Elsewhere Class\n", false);
    expect(r.json).toMatchObject({ committed: false, created: 0 });
    expect(await count()).toBe(before);
  });
  it("a database failure part-way rolls everything back: no half-imported file", async () => {
    const before = await count();
    await admin.query("create function boom() returns trigger language plpgsql as $$ begin if new.full_name = 'Boom' then raise exception 'boom'; end if; return new; end $$");
    await admin.query("create trigger boom before insert on students for each row execute function boom()");
    try {
      const r = await imp(owner, "Name\nRollback A\nBoom\nRollback C\n", false);
      expect(r.status).toBe(500);
      expect((await admin.query("select 1 from students where full_name like 'Rollback%'")).rowCount).toBe(0);
      expect((await admin.query("select 1 from audit_log where action = 'student.import' and data->>'created' = '3'")).rowCount).toBe(0);
      expect(await count()).toBe(before);
    } finally { await admin.query("drop trigger boom on students; drop function boom()"); }
  });
  it("only school staff, only their own school, only valid input", async () => {
    const before = await count();
    expect((await imp(teacher, FILE, false)).status).toBe(403);
    expect((await imp(finance, FILE, false)).status).toBe(403);
    expect((await imp(outsider, FILE, false)).status).toBe(404);
    expect((await call("POST", `${base}/students/import`, { body: { schoolId: school, csv: FILE } })).status).toBe(401);
    expect((await imp(owner, FILE, false, "00000000-0000-4000-8000-000000000000")).status).toBe(404);
    expect((await imp(owner, "")).status).toBe(400);
    expect((await imp(owner, 5)).status).toBe(400);
    expect((await imp(owner, "x".repeat(90_001))).status).toBe(400);
    expect((await call("POST", `${base}/students/import`, { token: owner.token, body: { schoolId: school, csv: FILE, extra: 1 } })).status).toBe(400);
    expect(await count()).toBe(before);
  });
  it("another organisation cannot import into our school", async () => {
    const other = await signIn("importer@other.test", true);
    const org2 = (await call("POST", "/v1/orgs", { token: other.token, body: { name: "Importer Org" } })).json.id;
    const r = await imp(other, FILE, false, school, `/v1/orgs/${org2}/school`);
    expect(r.status).toBe(404);   // our school id does not exist in their organisation
    expect((await admin.query("select 1 from students where full_name = 'Import Two' and org_id = $1", [org2])).rowCount).toBe(0);
  });
  it("500 students import in one request within a reasonable time", async () => {
    const csv = "Name,Grade\n" + Array.from({ length: 500 }, (_, i) => `Bulk Child ${i},${i % 8 + 1}`).join("\n");
    const t0 = Date.now();
    const r = await imp(owner, csv, false);
    expect(r.json).toMatchObject({ committed: true, created: 500 });
    expect(Date.now() - t0).toBeLessThan(10_000);
  });
});

describe("absence emails to guardians", () => {
  let sch: string, cls: string, a: string, b: string, c: string;
  const o = () => as(owner);
  const mark = (u: U, date: string, ...m: [string, string][]) => as(u).put(`/classes/${cls}/attendance`, { date, marks: m.map(([studentId, status]) => ({ studentId, status })) });
  const to = (addr: string) => sent.filter((m) => m.to === addr && /marked absent|غياب/.test(m.subject));
  const guardian = (sid: string, fullName: string, email?: string) => o().post(`/students/${sid}/guardians`, { fullName, ...(email && { email }) });

  beforeAll(async () => {
    sch = (await o().post("/schools", { name: "Notice School" })).json.id;
    cls = (await o().post("/classes", { schoolId: sch, name: "Notice 1" })).json.id;
    a = (await o().post("/students", { schoolId: sch, fullName: "Zayd Noor" })).json.id;
    b = (await o().post("/students", { schoolId: sch, fullName: "Layla Noor" })).json.id;
    c = (await o().post("/students", { schoolId: sch, fullName: "Omar Quiet" })).json.id;
    await guardian(a, "Parent One", "g1@x.test"); await guardian(a, "Parent Two"); await guardian(a, "Parent Three", "g3@x.test");
    await guardian(b, "Parent One", "g1@x.test");
    await guardian(c, "No Mail Parent");
    for (const s of [a, b, c]) await o().post(`/classes/${cls}/students`, { studentId: s });
    await o().post(`/classes/${cls}/teachers`, { userId: teacher.id });
  });

  it("is off by default: marking a child absent emails nobody", async () => {
    const r = await mark(owner, day(), [a, "absent"]);
    expect(r.json).toEqual({ saved: 1, notified: 0 });
    expect(sent.filter((m) => /marked absent/.test(m.subject))).toEqual([]);
    expect((await admin.query("select notified_at from attendance where student_id = $1", [a])).rows[0].notified_at).toBeNull();
  });
  it("when a school opts in, each guardian with an email address is told, with the child, class, school and date", async () => {
    expect((await o().patch(`/schools/${sch}`, { notifyAbsent: true })).status).toBe(200);
    const r = await mark(owner, day(), [a, "absent"]);
    expect(r.json).toEqual({ saved: 1, notified: 2 });
    expect(to("g1@x.test")).toHaveLength(1); expect(to("g3@x.test")).toHaveLength(1);
    const m = to("g1@x.test")[0]!;
    expect(m.subject).toBe(`Zayd Noor was marked absent on ${day()}`);
    expect(m.text).toContain("from Notice 1 at Notice School");
    expect(sent.some((x) => /Parent Two/.test(x.text))).toBe(false);
  });
  it("only once per child per day: saving again, or correcting and re-marking, sends nothing more", async () => {
    expect((await mark(owner, day(), [a, "absent"])).json.notified).toBe(0);
    await mark(owner, day(), [a, "present"]);
    expect((await mark(owner, day(), [a, "absent"])).json.notified).toBe(0);
    expect(to("g1@x.test")).toHaveLength(1);
  });
  it("siblings are separate messages; a child with no guardian email stays pending and is told once an address exists", async () => {
    expect((await mark(owner, day(), [b, "absent"], [c, "absent"])).json.notified).toBe(1);
    expect(to("g1@x.test").map((m) => m.subject)).toEqual([`Zayd Noor was marked absent on ${day()}`, `Layla Noor was marked absent on ${day()}`]);
    expect((await admin.query("select notified_at from attendance where student_id = $1", [c])).rows[0].notified_at).toBeNull();
    await guardian(c, "Reachable Parent", "late@x.test");
    expect((await mark(owner, day(), [c, "absent"])).json.notified).toBe(1);
    expect(to("late@x.test")).toHaveLength(1);
  });
  it("a teacher's save triggers the same emails", async () => {
    const before = sent.length;
    expect((await mark(teacher, day(-1), [a, "absent"])).json.notified).toBe(2);
    expect(sent.length).toBe(before + 2);
  });
  it("old days never email parents (correcting last week's register is silent); neither do absences marked late or excused", async () => {
    const before = sent.length;
    expect((await mark(owner, day(-5), [a, "absent"], [b, "absent"])).json.notified).toBe(0);
    expect((await mark(owner, day(1), [a, "late"], [b, "excused"])).json.notified).toBe(0);
    expect(sent.length).toBe(before);
    expect((await admin.query("select count(*)::int n from attendance where on_date = $1 and notified_at is not null", [day(-5)])).rows[0].n).toBe(0);
  });
  it("the school chooses the language of the email", async () => {
    await o().patch(`/schools/${sch}`, { notifyLang: "ar" });
    await mark(owner, day(1), [a, "absent"]);
    const m = to("g1@x.test").at(-1)!;
    expect(m.subject).toMatch(/[\u0600-\u06FF]/); expect(m.subject).toContain("Zayd Noor"); expect(m.subject).toContain(day(1));
    await o().patch(`/schools/${sch}`, { notifyLang: "en" });
  });
  it("a failing mail relay never loses the attendance; the absence is released and the next save retries it", async () => {
    failMail = true;
    const r = await mark(owner, day(0), [b, "present"]);   // keep b present today
    expect(r.status).toBe(200);
    const fresh = (await o().post("/students", { schoolId: sch, fullName: "Retry Kid" })).json.id;
    await guardian(fresh, "Retry Parent", "retry@x.test"); await o().post(`/classes/${cls}/students`, { studentId: fresh });
    const bad = await mark(owner, day(), [fresh, "absent"]);
    expect(bad.status).toBe(200); expect(bad.json).toEqual({ saved: 1, notified: 0 });
    expect((await admin.query("select status, notified_at from attendance where student_id = $1", [fresh])).rows[0]).toEqual({ status: "absent", notified_at: null });
    failMail = false;
    expect((await mark(owner, day(), [fresh, "absent"])).json.notified).toBe(1);
    expect(to("retry@x.test")).toHaveLength(1);
  });
  it("parallel saves of the same absence send exactly one email per guardian", async () => {
    const kid = (await o().post("/students", { schoolId: sch, fullName: "Race Kid" })).json.id;
    await guardian(kid, "Race Parent", "race@x.test"); await o().post(`/classes/${cls}/students`, { studentId: kid });
    const rs = await Promise.all(Array.from({ length: 6 }, () => mark(owner, day(), [kid, "absent"])));
    expect(rs.every((r) => r.status === 200)).toBe(true);
    expect(rs.reduce((n, r) => n + r.json.notified, 0)).toBe(1);
    expect(to("race@x.test")).toHaveLength(1);
  });
  it("the database claim is race-safe by itself: 12 parallel claims of one absence hand it out exactly once", async () => {
    const kid = (await o().post("/students", { schoolId: sch, fullName: "Claim Kid" })).json.id;
    await guardian(kid, "Claim Parent", "claim@x.test"); await o().post(`/classes/${cls}/students`, { studentId: kid });
    failMail = true; await mark(owner, day(), [kid, "absent"]); failMail = false;   // absent and unnotified (the relay refused)
    const rs = await Promise.all(Array.from({ length: 12 }, () => withUser(pool, owner.id, (cx) => cx.query("select * from claim_absence_notices($1, current_date, 100)", [cls]))));
    expect(rs.flatMap((r) => r.rows).filter((r) => r.student_name === "Claim Kid")).toHaveLength(1);
  });
  it("a name with line breaks cannot add mail headers: the subject stays on one line", async () => {
    const kid = (await o().post("/students", { schoolId: sch, fullName: "Evil\r\nBcc: x@evil.test" })).json.id;
    await guardian(kid, "P", "inj@x.test"); await o().post(`/classes/${cls}/students`, { studentId: kid });
    await mark(owner, day(), [kid, "absent"]);
    const m = to("inj@x.test")[0]!;
    expect(m.subject).not.toMatch(/[\r\n]/);
    expect(m.subject).toContain("Evil Bcc: x@evil.test");
  });
  it("only school staff change the setting; input is validated; other organisations cannot touch it", async () => {
    expect((await as(teacher).patch(`/schools/${sch}`, { notifyAbsent: false })).status).toBe(403);
    expect((await as(finance).patch(`/schools/${sch}`, { notifyAbsent: false })).status).toBe(403);
    expect((await as(outsider).patch(`/schools/${sch}`, { notifyAbsent: false })).status).toBe(404);
    expect((await o().patch(`/schools/${sch}`, { notifyLang: "fr" })).status).toBe(400);
    expect((await o().patch(`/schools/${sch}`, {})).status).toBe(400);
    expect((await o().patch(`/schools/${sch}`, { notifyAbsent: "yes" })).status).toBe(400);
    expect((await o().patch("/schools/00000000-0000-4000-8000-000000000000", { notifyAbsent: true })).status).toBe(404);
    const other = await signIn("notify-other@x.test", true);
    const org2 = (await call("POST", "/v1/orgs", { token: other.token, body: { name: "Other Notice Org" } })).json.id;
    expect((await call("PATCH", `/v1/orgs/${org2}/school/schools/${sch}`, { token: other.token, body: { notifyAbsent: false } })).status).toBe(404);
    expect((await admin.query("select notify_absent from schools where id = $1", [sch])).rows[0].notify_absent).toBe(true);
  });
  it("the claim function itself refuses people with no role or a teacher of another class", async () => {
    const stranger = await signIn("notify-stranger@x.test");
    await expect(withUser(pool, stranger.id, (cx) => cx.query("select * from claim_absence_notices($1, current_date, 10)", [cls]))).rejects.toMatchObject({ code: "42501" });
    await expect(withUser(pool, teacher2.id, (cx) => cx.query("select * from claim_absence_notices($1, current_date, 10)", [cls]))).rejects.toMatchObject({ code: "42501" });
    await expect(withUser(pool, stranger.id, (cx) => cx.query("select release_absence_notices($1::uuid[])", [[]]))).resolves.toBeDefined();
  });
});
