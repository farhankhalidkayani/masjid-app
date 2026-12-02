import { randomBytes } from "node:crypto";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { base32Decode, createAuth, stepOf, totpCode } from "@platform/auth";
import { createTestDb, withUser } from "@platform/db";
import { createApp } from "../src/index.ts";

let admin: pg.Client, pool: pg.Pool, close: () => Promise<void>, app: ReturnType<typeof createApp>;
const authMails: { to: string; text: string }[] = [];
const sent: { to: string; subject: string; text: string }[] = [];
let failMail = false;
const PW = "correct-horse-battery", ORIGIN = "https://app.test";
type U = { token: string; id: string };

async function call(method: string, path: string, o: { token?: string; body?: unknown } = {}) {
  const res = await app.request(path, { method, headers: { ...(o.body !== undefined ? { "content-type": "application/json" } : {}), ...(o.token ? { authorization: `Bearer ${o.token}` } : {}) }, body: method === "GET" ? undefined : o.body === undefined ? undefined : JSON.stringify(o.body) });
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
let owner: U, teacher: U, finance: U, outsider: U, orgId: string, base: string, school: string, klass: string;
const as = (u: U) => ({ get: (p: string) => call("GET", base + p, { token: u.token }), post: (p: string, body?: unknown) => call("POST", base + p, { token: u.token, body }), patch: (p: string, body?: unknown) => call("PATCH", base + p, { token: u.token, body }) });
const apply = (b: Record<string, unknown> = {}, slug = "al-noor-school") => call("POST", `/v1/public/schools/${slug}/apply`, { body: { childName: "Aisha Khan", guardianName: "Mona Khan", guardianEmail: "mona@x.test", ...b } });
const apps = async (status?: string) => (await as(owner).get(`/applications${status ? `?status=${status}` : ""}`)).json.applications as any[];
const find = async (child: string) => (await apps()).find((a) => a.childName === child);
const confirmations = (to: string) => sent.filter((m) => m.to === to && /application|درخواست|التقديم/.test(m.subject));

beforeAll(async () => {
  const db = await createTestDb("platform_test_admissions"); admin = db.admin; pool = db.pool; close = db.close;
  const auth = createAuth({ pool, secretKey: randomBytes(32), baseUrl: ORIGIN, mailer: { send: async (m) => void authMails.push(m) }, cost: { N: 2 ** 12, r: 8, p: 1 } });
  app = createApp({ pool, auth, publicOrigin: ORIGIN, mailer: { send: async (m) => { if (failMail) throw new Error("relay down"); sent.push(m); } }, rateLimit: false, log: () => {} });
  owner = await signIn("owner@adm.test", true); teacher = await signIn("teacher@adm.test"); finance = await signIn("fin@adm.test", true); outsider = await signIn("out@adm.test");
  orgId = (await call("POST", "/v1/orgs", { token: owner.token, body: { name: "Admissions Org" } })).json.id; base = `/v1/orgs/${orgId}/school`;
  for (const [u, r] of [[teacher, "teacher"], [finance, "finance"]] as const) await admin.query("insert into memberships (org_id,user_id,role) values ($1,$2,$3)", [orgId, u.id, r]);
  school = (await admin.query("insert into schools (org_id,name) values ($1,'Al Noor School') returning id", [orgId])).rows[0].id;
  klass = (await admin.query("insert into classes (org_id,school_id,name) values ($1,$2,'Year 1') returning id", [orgId, school])).rows[0].id;
});
afterAll(() => close());

describe("opening the application page", () => {
  it("is closed by default: the public page and the form both say not found, and nothing is stored", async () => {
    expect((await call("GET", "/v1/public/schools/al-noor-school/admissions")).status).toBe(404);
    expect((await apply()).status).toBe(404);
    expect((await admin.query("select count(*)::int n from applications")).rows[0].n).toBe(0);
  });
  it("staff open it with a public address name; opening needs a name; names are unique and well-formed", async () => {
    expect((await as(owner).patch(`/schools/${school}`, { acceptingApplications: true })).status).toBe(400);         // no slug yet
    expect((await as(owner).patch(`/schools/${school}`, { slug: "Bad Slug!" })).status).toBe(400);
    expect((await as(owner).patch(`/schools/${school}`, { slug: "ab" })).status).toBe(400);
    expect((await as(owner).patch(`/schools/${school}`, { slug: "al-noor-school", acceptingApplications: true })).status).toBe(200);
    const other = (await admin.query("insert into schools (org_id,name) values ($1,'Second School') returning id", [orgId])).rows[0].id;
    expect((await as(owner).patch(`/schools/${other}`, { slug: "al-noor-school" })).status).toBe(409);
    expect((await as(owner).get("/schools")).json.schools.find((s: any) => s.id === school)).toMatchObject({ slug: "al-noor-school", acceptingApplications: true });
    expect((await call("GET", "/v1/public/schools/al-noor-school/admissions")).json).toEqual({ schoolName: "Al Noor School", lang: "en" });
  });
  it("only school staff can change it", async () => {
    for (const u of [teacher, finance]) expect((await as(u).patch(`/schools/${school}`, { acceptingApplications: false })).status).toBe(403);
    expect((await as(outsider).patch(`/schools/${school}`, { acceptingApplications: false })).status).toBe(404);
    expect((await admin.query("select accepting_applications from schools where id = $1", [school])).rows[0].accepting_applications).toBe(true);
  });
});

describe("a guardian applies (no login)", () => {
  it("is accepted with the same neutral answer, stored, and confirmed by email once", async () => {
    const r = await apply({ dateOfBirth: "2016-04-02", grade: "1", guardianPhone: "+1 555 0100", notes: "Allergic to nuts", guardianEmail: "Mona@X.test" });
    expect(r.status).toBe(202); expect(r.json).toEqual({ ok: true });
    const a = await find("Aisha Khan");
    expect(a).toMatchObject({ status: "new", guardianName: "Mona Khan", guardianEmail: "mona@x.test", dateOfBirth: "2016-04-02", grade: "1", guardianPhone: "+1 555 0100", notes: "Allergic to nuts", studentId: null });
    const m = confirmations("mona@x.test");
    expect(m).toHaveLength(1);
    expect(m[0]!.subject).toBe("We received the application for Aisha Khan");
    expect(m[0]!.text).toContain("applying to Al Noor School");
  });
  it("the same child and guardian applying again while open is one application (and no second email); a sibling or another child is separate", async () => {
    expect((await apply({ guardianEmail: "MONA@x.test", childName: "  aisha khan " })).status).toBe(202);
    expect((await apps()).filter((a) => a.childName === "Aisha Khan")).toHaveLength(1);
    expect(confirmations("mona@x.test")).toHaveLength(1);
    await apply({ childName: "Yusuf Khan" });
    expect((await apps()).map((a) => a.childName).sort()).toEqual(["Aisha Khan", "Yusuf Khan"]);
  });
  it("a bot that fills the hidden field gets the same answer and nothing is stored or emailed", async () => {
    const before = (await apps()).length, mails = sent.length;
    const r = await apply({ childName: "Bot Kid", guardianEmail: "bot@x.test", website: "http://spam.example" });
    expect(r.status).toBe(202); expect(r.json).toEqual({ ok: true });
    expect((await apps()).length).toBe(before); expect(sent.length).toBe(mails);
  });
  it("a failing mail relay never loses the application", async () => {
    failMail = true; const r = await apply({ childName: "Offline Kid", guardianEmail: "offline@x.test" }); failMail = false;
    expect(r.status).toBe(202);
    expect(await find("Offline Kid")).toBeTruthy();
  });
  it("validates strictly: required fields, email, dates, lengths, unknown fields; unknown or malformed school names are 404", async () => {
    const before = (await apps()).length;
    for (const bad of [{ childName: "" }, { guardianName: "" }, { guardianEmail: "nope" }, { guardianEmail: "" }, { dateOfBirth: "2016-02-30" }, { childName: "x".repeat(201) }, { notes: "x".repeat(1001) }, { grade: "g".repeat(51) }, { extra: 1 }, { childName: 5 }])
      expect((await apply(bad as never)).status).toBe(400);
    expect((await apply({}, "no-such-school")).status).toBe(404);
    expect((await apply({}, "Bad_Slug")).status).toBe(404);
    expect((await call("POST", "/v1/public/schools/al-noor-school/apply", { body: "not json" as never })).status).toBe(400);
    expect((await apps()).length).toBe(before);
  });
  it("text is stored as plain text (markup in a name is not interpreted by the API) and the school's language chooses the email language", async () => {
    await admin.query("update schools set notify_lang = 'ar' where id = $1", [school]);
    await apply({ childName: "<img src=x onerror=alert(1)>", guardianEmail: "xss@x.test" });
    await admin.query("update schools set notify_lang = 'en' where id = $1", [school]);
    expect((await find("<img src=x onerror=alert(1)>"))).toBeTruthy();
    expect(confirmations("xss@x.test")[0]!.subject).toMatch(/[؀-ۿ]/);
  });
  it("closing the page stops new applications but keeps the ones received", async () => {
    await as(owner).patch(`/schools/${school}`, { acceptingApplications: false });
    expect((await apply({ childName: "Late Kid", guardianEmail: "late@x.test" })).status).toBe(404);
    expect((await call("GET", "/v1/public/schools/al-noor-school/admissions")).status).toBe(404);
    expect(await find("Aisha Khan")).toBeTruthy();
    await as(owner).patch(`/schools/${school}`, { acceptingApplications: true });
  });
});

describe("staff work the applications", () => {
  it("lists newest first, filters by status, and moves an application along", async () => {
    const a = await find("Aisha Khan");
    expect((await as(owner).patch(`/applications/${a.id}`, { status: "contacted" })).status).toBe(200);
    expect((await apps("contacted")).map((x) => x.childName)).toEqual(["Aisha Khan"]);
    expect((await apps("new")).map((x) => x.childName)).not.toContain("Aisha Khan");
    expect((await as(owner).get("/applications?status=nope")).status).toBe(400);
    expect((await as(owner).patch(`/applications/${a.id}`, { status: "enrolled" })).status).toBe(400);   // only enrolling enrols
    expect((await as(owner).patch(`/applications/${a.id}`, { status: "bogus" })).status).toBe(400);
    expect((await as(owner).patch("/applications/00000000-0000-4000-8000-000000000000", { status: "accepted" })).status).toBe(404);
    expect((await admin.query("select data from audit_log where action = 'application.status'")).rows.at(-1).data).toEqual({ from: "new", to: "contacted" });
  });
  it("only an accepted application can be enrolled; enrolling creates the student, the primary guardian and the class place", async () => {
    const a = await find("Aisha Khan");
    expect((await as(owner).post(`/applications/${a.id}/enroll`, {})).status).toBe(409);            // still contacted
    await as(owner).patch(`/applications/${a.id}`, { status: "accepted" });
    const r = await as(owner).post(`/applications/${a.id}/enroll`, { classId: klass });
    expect(r.status).toBe(200);
    const sid = r.json.studentId;
    expect((await admin.query("select full_name, date_of_birth::text, grade, school_id from students where id = $1", [sid])).rows[0]).toEqual({ full_name: "Aisha Khan", date_of_birth: "2016-04-02", grade: "1", school_id: school });
    expect((await admin.query("select full_name, email, phone, is_primary from guardians where student_id = $1", [sid])).rows).toEqual([{ full_name: "Mona Khan", email: "mona@x.test", phone: "+1 555 0100", is_primary: true }]);
    expect((await admin.query("select 1 from class_students where class_id = $1 and student_id = $2", [klass, sid])).rowCount).toBe(1);
    expect(await find("Aisha Khan")).toMatchObject({ status: "enrolled", studentId: sid });
    // enrolling again returns the same student; an enrolled application is final
    expect((await as(owner).post(`/applications/${a.id}/enroll`, {})).json.studentId).toBe(sid);
    expect((await admin.query("select count(*)::int n from students where full_name = 'Aisha Khan'")).rows[0].n).toBe(1);
    expect((await as(owner).patch(`/applications/${a.id}`, { status: "rejected" })).status).toBe(409);
  });
  it("a class of another school is refused and nothing is created", async () => {
    const other = (await admin.query("insert into schools (org_id,name) values ($1,'Elsewhere') returning id", [orgId])).rows[0].id;
    const foreign = (await admin.query("insert into classes (org_id,school_id,name) values ($1,$2,'Elsewhere 1') returning id", [orgId, other])).rows[0].id;
    const y = await find("Yusuf Khan"); await as(owner).patch(`/applications/${y.id}`, { status: "accepted" });
    const before = (await admin.query("select count(*)::int n from students")).rows[0].n;
    expect((await as(owner).post(`/applications/${y.id}/enroll`, { classId: foreign })).status).toBe(400);
    expect((await as(owner).post(`/applications/${y.id}/enroll`, { classId: "00000000-0000-4000-8000-000000000000" })).status).toBe(400);
    expect((await admin.query("select count(*)::int n from students")).rows[0].n).toBe(before);
    expect((await find("Yusuf Khan")).status).toBe("accepted");
  });
  it("8 parallel enrolments of one application make exactly one student", async () => {
    await apply({ childName: "Race Kid", guardianEmail: "race@x.test" });
    const r = await find("Race Kid"); await as(owner).patch(`/applications/${r.id}`, { status: "accepted" });
    const rs = await Promise.all(Array.from({ length: 8 }, () => as(owner).post(`/applications/${r.id}/enroll`, {})));
    expect(new Set(rs.map((x) => x.json.studentId)).size).toBe(1);
    expect((await admin.query("select count(*)::int n from students where full_name = 'Race Kid'")).rows[0].n).toBe(1);
  });
  it("the database serialises enrolment by itself: 12 parallel enrol calls make one student", async () => {
    await apply({ childName: "DB Race Kid", guardianEmail: "dbrace@x.test" });
    const r = await find("DB Race Kid"); await as(owner).patch(`/applications/${r.id}`, { status: "accepted" });
    const rs = await Promise.allSettled(Array.from({ length: 12 }, () => withUser(pool, owner.id, (c) => c.query("select enroll_application($1, null) as id", [r.id]))));
    expect(rs.every((x) => x.status === "fulfilled")).toBe(true);
    expect((await admin.query("select count(*)::int n from students where full_name = 'DB Race Kid'")).rows[0].n).toBe(1);
  });
  it("rejected applications can be reopened (new) but not enrolled directly", async () => {
    const a = await find("Offline Kid");
    await as(owner).patch(`/applications/${a.id}`, { status: "rejected" });
    expect((await as(owner).post(`/applications/${a.id}/enroll`, {})).status).toBe(409);
    expect((await as(owner).patch(`/applications/${a.id}`, { status: "new" })).status).toBe(200);
  });
});

describe("who may see applications (children's and parents' personal data)", () => {
  it("only owners and admins; teachers and finance are refused, outsiders learn nothing, anonymous is 401", async () => {
    const a = await find("Offline Kid");
    const calls: [string, string, unknown?][] = [["get", "/applications"], ["patch", `/applications/${a.id}`, { status: "accepted" }], ["post", `/applications/${a.id}/enroll`, {}]];
    for (const [m, p, b] of calls) {
      for (const u of [teacher, finance]) expect((await (as(u) as any)[m](p, b)).status).toBe(403);
      expect((await (as(outsider) as any)[m](p, b)).status).toBe(404);
      expect((await call(m.toUpperCase(), base + p, { body: b })).status).toBe(401);
    }
  });
  it("another organisation's admin cannot read, move or enrol our applications", async () => {
    const other = await signIn("adm-other@x.test", true);
    const org2 = (await call("POST", "/v1/orgs", { token: other.token, body: { name: "Other Adm Org" } })).json.id;
    const a = await find("Offline Kid");
    expect((await call("GET", `/v1/orgs/${org2}/school/applications`, { token: other.token })).json.applications).toEqual([]);
    expect((await call("PATCH", `/v1/orgs/${org2}/school/applications/${a.id}`, { token: other.token, body: { status: "accepted" } })).status).toBe(403);
    expect((await call("POST", `/v1/orgs/${org2}/school/applications/${a.id}/enroll`, { token: other.token, body: {} })).status).toBe(403);
    expect((await find("Offline Kid")).status).toBe("new");
  });
  it("the database refuses people with no role, and finance, for every admissions function", async () => {
    const stranger = await signIn("adm-stranger@x.test");
    const a = await find("Offline Kid");
    for (const uid of [stranger.id, finance.id, teacher.id]) {
      await expect(withUser(pool, uid, (c) => c.query("select set_application_status($1, 'accepted')", [a.id]))).rejects.toMatchObject({ code: "42501" });
      await expect(withUser(pool, uid, (c) => c.query("select enroll_application($1, null)", [a.id]))).rejects.toMatchObject({ code: "42501" });
      expect((await withUser(pool, uid, (c) => c.query("select * from applications"))).rowCount).toBe(0);   // row-level security hides them too
    }
  });
});
