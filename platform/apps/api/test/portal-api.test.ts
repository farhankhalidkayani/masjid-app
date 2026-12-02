import { randomBytes } from "node:crypto";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { base32Decode, createAuth, stepOf, totpCode } from "@platform/auth";
import { createTestDb, withUser } from "@platform/db";
import { createStripeProvider } from "@platform/payments";
import { createApp } from "../src/index.ts";

let admin: pg.Client, pool: pg.Pool, close: () => Promise<void>, app: ReturnType<typeof createApp>, bare: ReturnType<typeof createApp>;
const authMails: { to: string; text: string }[] = [];
const sent: { to: string; subject: string; text: string }[] = [];
const stripeCalls: { form: URLSearchParams }[] = [];
let failMail = false;
const PW = "correct-horse-battery", ORIGIN = "https://app.test", WH = "whsec_TESTSECRET1234567890", SK = "sk_test_ABCDEFGH12345678";
type U = { token: string; id: string };
const day = (o = 0) => new Date(Date.now() + o * 86_400_000).toISOString().slice(0, 10);

async function call(method: string, path: string, o: { token?: string; body?: unknown } = {}, a = app) {
  const res = await a.request(path, { method, headers: { ...(o.body !== undefined ? { "content-type": "application/json" } : {}), ...(o.token ? { authorization: `Bearer ${o.token}` } : {}) }, body: method === "GET" || method === "DELETE" ? undefined : o.body === undefined ? undefined : JSON.stringify(o.body) });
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
let owner: U, teacher: U, finance: U, outsider: U, mona: U, omar: U, nobody: U, orgId: string, base: string;
let aisha: string, bilal: string, yusuf: string, gMona: string, gMona2: string, gOmar: string, gNoMail: string;
let chAisha: string, chBilal: string, chYusuf: string;
const as = (u: U) => ({ get: (p: string) => call("GET", base + p, { token: u.token }), post: (p: string, body?: unknown) => call("POST", base + p, { token: u.token, body }), del: (p: string) => call("DELETE", base + p, { token: u.token }) });
const portal = (u: U) => ({ get: (p: string) => call("GET", `/v1/portal${p}`, { token: u.token }), post: (p: string, body?: unknown) => call("POST", `/v1/portal${p}`, { token: u.token, body }) });
const tokenOfLast = (to: string) => sent.filter((m) => m.to === to && /portal-invite/.test(m.text)).at(-1)!.text.match(/portal-invite\?token=([\w-]+)/)![1]!;

beforeAll(async () => {
  const db = await createTestDb("platform_test_portal"); admin = db.admin; pool = db.pool; close = db.close;
  const auth = createAuth({ pool, secretKey: randomBytes(32), baseUrl: ORIGIN, mailer: { send: async (m) => void authMails.push(m) }, cost: { N: 2 ** 12, r: 8, p: 1 } });
  const provider = createStripeProvider({ secretKey: SK, webhookSecret: WH, fetch: async (_u, init) => { stripeCalls.push({ form: new URLSearchParams(String(init?.body)) }); return new Response(JSON.stringify({ id: "cs_p_" + stripeCalls.length, url: "https://checkout.stripe.com/c/pay/x" }), { status: 200 }); } });
  const mailer = { send: async (m: { to: string; subject: string; text: string }) => { if (failMail) throw new Error("relay down"); sent.push(m); } };
  app = createApp({ pool, auth, publicOrigin: ORIGIN, mailer, payments: { provider, currency: "USD" }, rateLimit: false, log: () => {} });
  bare = createApp({ pool, auth, publicOrigin: ORIGIN, mailer, rateLimit: false, log: () => {} });
  owner = await signIn("owner@pt.test", true); teacher = await signIn("teacher@pt.test"); finance = await signIn("fin@pt.test", true); outsider = await signIn("out@pt.test");
  mona = await signIn("mona@x.test"); omar = await signIn("omar@x.test"); nobody = await signIn("nobody@x.test");
  orgId = (await call("POST", "/v1/orgs", { token: owner.token, body: { name: "Portal School" } })).json.id; base = `/v1/orgs/${orgId}/school`;
  for (const [u, r] of [[teacher, "teacher"], [finance, "finance"]] as const) await admin.query("insert into memberships (org_id,user_id,role) values ($1,$2,$3)", [orgId, u.id, r]);
  const school = (await admin.query("insert into schools (org_id,name) values ($1,'Portal School Main') returning id", [orgId])).rows[0].id;
  const klass = (await admin.query("insert into classes (org_id,school_id,name) values ($1,$2,'Year 3') returning id", [orgId, school])).rows[0].id;
  const mk = async (n: string) => (await admin.query("insert into students (org_id,school_id,full_name,grade) values ($1,$2,$3,'3') returning id", [orgId, school, n])).rows[0].id as string;
  [aisha, bilal, yusuf] = [await mk("Aisha Khan"), await mk("Bilal Khan"), await mk("Yusuf Ali")];
  for (const s of [aisha, bilal, yusuf]) await admin.query("insert into class_students (class_id,student_id,org_id) values ($1,$2,$3)", [klass, s, orgId]);
  const g = async (s: string, name: string, email: string | null) => (await admin.query("insert into guardians (org_id,student_id,full_name,email) values ($1,$2,$3,$4) returning id", [orgId, s, name, email])).rows[0].id as string;
  gMona = await g(aisha, "Mona Khan", "mona@x.test"); gMona2 = await g(bilal, "Mona Khan", "mona@x.test"); gOmar = await g(yusuf, "Omar Ali", "omar@x.test"); gNoMail = await g(yusuf, "No Mail Aunt", null);
  // attendance: recent for everyone, one 120 days old for Aisha
  for (const [s, st] of [[aisha, "absent"], [bilal, "present"], [yusuf, "late"]] as const) await admin.query("insert into attendance (org_id,class_id,student_id,on_date,status,note) values ($1,$2,$3,current_date,$4,$5)", [orgId, klass, s, st, s === aisha ? "bus broke down" : null]);
  await admin.query("insert into attendance (org_id,class_id,student_id,on_date,status) values ($1,$2,$3,current_date - 120,'absent')", [orgId, klass, aisha]);
  // grades: Aisha 17.5/20, Aisha ungraded on a second quiz, Bilal 9/10, Yusuf 12/20
  const q1 = (await admin.query("insert into assessments (org_id,class_id,title,max_points,held_on) values ($1,$2,'Quiz 1',20,current_date - 2) returning id", [orgId, klass])).rows[0].id;
  const q2 = (await admin.query("insert into assessments (org_id,class_id,title,max_points,held_on) values ($1,$2,'Quiz 2',10,current_date - 1) returning id", [orgId, klass])).rows[0].id;
  for (const [a, s, sc] of [[q1, aisha, 17.5], [q1, yusuf, 12], [q2, aisha, null], [q2, bilal, 9]] as const) await admin.query("insert into grades (assessment_id,student_id,org_id,class_id,score) values ($1,$2,$3,$4,$5)", [a, s, orgId, klass, sc]);
  // fees: Aisha part paid, Bilal open, Yusuf overdue, plus a void one for Aisha
  const ch = async (s: string, d: string, amt: number, due: string) => (await admin.query("insert into charges (org_id,student_id,description,amount_cents,due_on) values ($1,$2,$3,$4,$5) returning id", [orgId, s, d, amt, due])).rows[0].id as string;
  chAisha = await ch(aisha, "Term 1 tuition", 30000, day(10)); chBilal = await ch(bilal, "Books", 5000, day(10)); chYusuf = await ch(yusuf, "Term 1 tuition", 30000, day(-5));
  const voided = await ch(aisha, "Cancelled trip", 1000, day(3)); await admin.query("update charges set voided_at = now() where id = $1", [voided]);
  await admin.query("insert into charge_payments (org_id,charge_id,amount_cents,method,paid_on,receipt_no) values ($1,$2,10000,'cash',current_date,'2026-800001')", [orgId, chAisha]);
});
afterAll(() => close());

describe("staff invite a guardian", () => {
  it("emails the guardian a link that is not in the response; the guardian shows as invited; a guardian without an email cannot be invited", async () => {
    const r = await as(owner).post(`/students/${aisha}/guardians/${gMona}/portal-invite`);
    expect(r.status).toBe(201); expect(r.json).toEqual({ emailed: true });
    const m = sent.find((x) => x.to === "mona@x.test")!;
    expect(m.subject).toBe("Your parent portal access for Aisha Khan");
    expect(m.text).toContain("Portal School Main");
    const stored = (await admin.query("select token_hash from portal_invites where guardian_id = $1", [gMona])).rows[0].token_hash;
    expect(stored).toMatch(/^[0-9a-f]{64}$/); expect(stored).not.toContain(tokenOfLast("mona@x.test"));
    expect((await as(owner).get(`/students/${aisha}`)).json.guardians.find((g: any) => g.id === gMona).portal).toBe("invited");
    expect((await as(owner).post(`/students/${yusuf}/guardians/${gNoMail}/portal-invite`)).status).toBe(400);
  });
  it("a mail failure is reported and the invitation still exists; inviting again replaces the old link", async () => {
    const first = tokenOfLast("mona@x.test");
    failMail = true; expect((await as(owner).post(`/students/${aisha}/guardians/${gMona}/portal-invite`)).json).toEqual({ emailed: false }); failMail = false;
    await as(owner).post(`/students/${aisha}/guardians/${gMona}/portal-invite`);
    const second = tokenOfLast("mona@x.test");
    expect(second).not.toBe(first);
    expect((await portal(mona).post("/accept", { token: first })).status).toBe(404);   // the old link died
    expect((await admin.query("select count(*)::int n from portal_invites where guardian_id = $1 and accepted_at is null", [gMona])).rows[0].n).toBe(1);
  });
  it("only owners and admins invite or revoke; teachers and finance are refused, outsiders learn nothing, anonymous is 401, parents have no staff access", async () => {
    for (const [m, p] of [["post", `/students/${aisha}/guardians/${gMona}/portal-invite`], ["del", `/students/${aisha}/guardians/${gMona}/portal`]] as const) {
      for (const u of [teacher, finance]) expect((await (as(u) as any)[m](p)).status).toBe(403);
      expect((await (as(outsider) as any)[m](p)).status).toBe(404);
      expect((await (as(mona) as any)[m](p)).status).toBe(404);            // a parent is not a member of the organisation
      expect((await call(m === "del" ? "DELETE" : "POST", base + p)).status).toBe(401);
    }
  });
});

describe("a parent accepts", () => {
  it("with a verified account on the invited address: all children with that address are linked (siblings), once", async () => {
    const token = tokenOfLast("mona@x.test");
    const r = await portal(mona).post("/accept", { token });
    expect(r.status).toBe(200); expect(r.json).toEqual({ children: 2 });
    expect((await portal(mona).post("/accept", { token })).status).toBe(404);                 // single use
    expect((await admin.query("select count(*)::int n from portal_links where user_id = $1", [mona.id])).rows[0].n).toBe(2);
    expect((await admin.query("select data from audit_log where action = 'portal.accept'")).rows[0].data).toEqual({ linked: 2 });
    expect((await as(owner).get(`/students/${aisha}`)).json.guardians.find((g: any) => g.id === gMona).portal).toBe("linked");
  });
  it("every other attempt is the same 404: wrong account, bad token, unverified address, expired link, anonymous is 401", async () => {
    await as(owner).post(`/students/${yusuf}/guardians/${gOmar}/portal-invite`);
    const token = tokenOfLast("omar@x.test");
    const bad = await portal(omar).post("/accept", { token: "nope" });
    const wrong = await portal(nobody).post("/accept", { token });
    expect(wrong.status).toBe(404); expect(wrong.json).toEqual(bad.json);
    await admin.query("update credentials set email_verified_at = null where user_id = $1", [omar.id]);
    expect((await portal(omar).post("/accept", { token })).status).toBe(404);
    await admin.query("update credentials set email_verified_at = now() where user_id = $1", [omar.id]);
    await admin.query("update portal_invites set expires_at = now() - interval '1 second' where guardian_id = $1", [gOmar]);
    expect((await portal(omar).post("/accept", { token })).status).toBe(404);
    expect((await call("POST", "/v1/portal/accept", { body: { token } })).status).toBe(401);
    expect((await admin.query("select count(*)::int n from portal_links where user_id = $1", [omar.id])).rows[0].n).toBe(0);
    await as(owner).post(`/students/${yusuf}/guardians/${gOmar}/portal-invite`);   // a fresh one for later tests
  });
  it("8 parallel acceptances of one invitation: exactly one wins", async () => {
    const token = tokenOfLast("omar@x.test");
    const rs = await Promise.all(Array.from({ length: 8 }, () => portal(omar).post("/accept", { token })));
    expect(rs.filter((r) => r.status === 200)).toHaveLength(1);
    expect(rs.filter((r) => r.status === 404)).toHaveLength(7);
    expect((await admin.query("select count(*)::int n from portal_links where user_id = $1", [omar.id])).rows[0].n).toBe(1);
  });
});

describe("the database serialises acceptance by itself", () => {
  it("12 parallel direct acceptances of one invitation: exactly one succeeds, the rest are refused (not silently counted as zero)", async () => {
    await as(owner).post(`/students/${aisha}/guardians/${gMona}/portal-invite`);
    const { createHash } = await import("node:crypto");
    const hash = createHash("sha256").update(tokenOfLast("mona@x.test")).digest("hex");
    await admin.query("delete from portal_links where user_id = $1", [mona.id]);
    const rs = await Promise.allSettled(Array.from({ length: 12 }, () => withUser(pool, mona.id, (c) => c.query("select accept_portal_invite($1) as n", [hash]))));
    expect(rs.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect((rs.find((r) => r.status === "fulfilled") as PromiseFulfilledResult<any>).value.rows[0].n).toBe(2);
    expect((await admin.query("select count(*)::int n from portal_links where user_id = $1", [mona.id])).rows[0].n).toBe(2);
  });
});

describe("what a linked parent sees: their own children only", () => {
  it("lists their children with school and classes; someone with no link sees nobody", async () => {
    expect((await portal(mona).get("/children")).json.children.map((c: any) => [c.fullName, c.schoolName, c.classes])).toEqual([["Aisha Khan", "Portal School Main", ["Year 3"]], ["Bilal Khan", "Portal School Main", ["Year 3"]]]);
    expect((await portal(omar).get("/children")).json.children.map((c: any) => c.fullName)).toEqual(["Yusuf Ali"]);
    expect((await portal(nobody).get("/children")).json.children).toEqual([]);
    expect((await call("GET", "/v1/portal/children")).status).toBe(401);
  });
  it("shows a child's recent attendance, scored grades and fees, and nothing about any other child", async () => {
    const o = (await portal(mona).get(`/children/${aisha}`)).json;
    expect(o.attendance).toEqual([{ date: day(), status: "absent", class: "Year 3", note: "bus broke down" }]);        // the 120-day-old row is left out
    expect(o.grades).toEqual([{ title: "Quiz 1", class: "Year 3", heldOn: day(-2), score: 17.5, max: 20 }]);         // the ungraded quiz is left out
    expect(o.fees).toEqual([{ id: chAisha, description: "Term 1 tuition", amountCents: 30000, currency: "USD", dueOn: day(10), paidCents: 10000, status: "open" }]);   // the void charge is hidden
    const text = JSON.stringify(o);
    for (const other of ["Yusuf", "Bilal", "Omar", "No Mail", "Quiz 2"]) expect(text).not.toContain(other);
    expect((await portal(mona).get(`/children/${bilal}`)).json.grades[0]).toMatchObject({ title: "Quiz 2", score: 9, max: 10 });   // the sibling is hers too
  });
  it("another family's child and an unknown id are both 404 (never 403: nothing tells them apart); a malformed id is a plain 400", async () => {
    for (const id of [yusuf, "00000000-0000-4000-8000-000000000000"]) expect((await portal(mona).get(`/children/${id}`)).status).toBe(404);
    expect((await portal(mona).get("/children/not-a-uuid")).status).toBe(400);
    expect((await portal(omar).get(`/children/${aisha}`)).status).toBe(404);
    expect((await portal(nobody).get(`/children/${aisha}`)).status).toBe(404);
    expect((await call("GET", `/v1/portal/children/${aisha}`)).status).toBe(401);
  });
  it("a parent reaches no staff route and sees no organisation", async () => {
    expect((await as(mona).get("/students")).status).toBe(404);
    expect((await as(mona).get("/fees")).status).toBe(404);
    expect((await as(mona).get(`/students/${aisha}`)).status).toBe(404);
    expect((await call("GET", "/v1/orgs", { token: mona.token })).json.orgs).toEqual([]);
  });
  it("the database itself shows a parent no row of any school table, and the staff functions refuse them", async () => {
    for (const t of ["students", "guardians", "attendance", "grades", "assessments", "charges", "charge_payments", "classes", "applications", "portal_links", "portal_invites"])
      expect((await withUser(pool, mona.id, (c) => c.query(`select * from ${t}`))).rowCount, t).toBe(0);
    await expect(withUser(pool, mona.id, (c) => c.query("select * from create_portal_invite($1, 'x', 100)", [gMona]))).rejects.toMatchObject({ code: "42501" });
    await expect(withUser(pool, mona.id, (c) => c.query("select revoke_portal_access($1)", [gMona]))).rejects.toMatchObject({ code: "42501" });
    await expect(withUser(pool, nobody.id, (c) => c.query("select portal_overview($1)", [aisha]))).rejects.toMatchObject({ code: "P0002" });
    expect((await withUser(pool, null, (c) => c.query("select * from portal_children()"))).rowCount).toBe(0);               // no user: nothing
    await expect(withUser(pool, null, (c) => c.query("select portal_overview($1)", [aisha]))).rejects.toMatchObject({ code: "P0002" });
  });
});

describe("paying from the portal", () => {
  it("starts a Stripe Checkout for exactly the open balance, tagged so the webhook records it; the return page is the portal", async () => {
    const r = await portal(mona).post(`/charges/${chAisha}/checkout`);
    expect(r.status).toBe(201); expect(r.json).toEqual({ url: "https://checkout.stripe.com/c/pay/x" });
    const f = stripeCalls.at(-1)!.form;
    expect(f.get("line_items[0][price_data][unit_amount]")).toBe("20000");                 // 300.00 less the 100.00 already paid
    expect(f.get("metadata[kind]")).toBe("school_fee"); expect(f.get("metadata[chargeId]")).toBe(chAisha);
    expect(f.get("success_url")).toBe(`${ORIGIN}/portal?status=thanks`);
    expect(f.get("line_items[0][price_data][product_data][name]")).toBe("Term 1 tuition - Aisha Khan");
  });
  it("another family's charge, a void or unknown one: 404; a paid one: 409; without Stripe: 503; anonymous: 401", async () => {
    const before = stripeCalls.length;
    expect((await portal(mona).post(`/charges/${chYusuf}/checkout`)).status).toBe(404);
    expect((await portal(nobody).post(`/charges/${chAisha}/checkout`)).status).toBe(404);
    expect((await portal(mona).post("/charges/00000000-0000-4000-8000-000000000000/checkout")).status).toBe(404);
    await admin.query("insert into charge_payments (org_id,charge_id,amount_cents,method,paid_on,receipt_no) values ($1,$2,5000,'cash',current_date,'2026-800002')", [orgId, chBilal]);
    expect((await portal(mona).post(`/charges/${chBilal}/checkout`)).status).toBe(409);
    expect((await call("POST", `/v1/portal/charges/${chAisha}/checkout`, { token: mona.token }, bare)).status).toBe(503);
    expect((await call("POST", `/v1/portal/charges/${chAisha}/checkout`)).status).toBe(401);
    expect(stripeCalls.length).toBe(before);
  });
});

describe("taking access away", () => {
  it("staff revoke a guardian: the parent loses the children at once (siblings follow the same guardian record), open invitations die", async () => {
    expect((await as(owner).del(`/students/${aisha}/guardians/${gMona}/portal`)).status).toBe(204);
    expect((await portal(mona).get("/children")).json.children.map((c: any) => c.fullName)).toEqual(["Bilal Khan"]);   // the sibling's guardian record is separate
    expect((await portal(mona).get(`/children/${aisha}`)).status).toBe(404);
    expect((await as(owner).del(`/students/${bilal}/guardians/${gMona2}/portal`)).status).toBe(204);
    expect((await portal(mona).get("/children")).json.children).toEqual([]);
    expect((await portal(mona).post(`/charges/${chAisha}/checkout`)).status).toBe(404);
    expect((await admin.query("select 1 from audit_log where action = 'portal.revoke'")).rowCount).toBe(2);
  });
  it("deleting the guardian record also removes the link; a deleted account loses nothing else", async () => {
    await as(owner).post(`/students/${yusuf}/guardians/${gOmar}/portal-invite`);
    expect((await portal(omar).get("/children")).json.children).toHaveLength(1);
    await admin.query("delete from guardians where id = $1", [gOmar]);
    expect((await portal(omar).get("/children")).json.children).toEqual([]);
  });
});
