import { randomBytes } from "node:crypto";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { base32Decode, createAuth, stepOf, totpCode } from "@platform/auth";
import { createTestDb, withUser } from "@platform/db";
import { createApp } from "../src/index.ts";
import { sendFeeReminders, startReminderJob } from "../src/reminders.ts";

let admin: pg.Client, pool: pg.Pool, close: () => Promise<void>, app: ReturnType<typeof createApp>;
const authMails: { to: string; text: string }[] = [];
const sent: { to: string; subject: string; text: string }[] = [];
const logs: Record<string, unknown>[] = [];
let failTo: string | null = null;
const PW = "correct-horse-battery", ORIGIN = "https://app.test";
type U = { token: string; id: string };
const day = (o = 0) => new Date(Date.now() + o * 86_400_000).toISOString().slice(0, 10);
const mailer = { send: async (m: { to: string; subject: string; text: string }) => { if (failTo === m.to) throw new Error("relay down"); sent.push(m); } };
const deps = () => ({ pool, mailer, publicOrigin: ORIGIN, log: (l: Record<string, unknown>) => void logs.push(l) });

async function call(method: string, path: string, o: { token?: string; body?: unknown } = {}) {
  const res = await app.request(path, { method, headers: { ...(o.body !== undefined ? { "content-type": "application/json" } : {}), ...(o.token ? { authorization: `Bearer ${o.token}` } : {}) }, body: method === "GET" ? undefined : o.body === undefined ? undefined : JSON.stringify(o.body) });
  const text = await res.text();
  return { status: res.status, json: text && res.headers.get("content-type")?.includes("json") ? JSON.parse(text) : null };
}
async function signIn(email: string, mfa = false): Promise<U> {
  await call("POST", "/v1/auth/signup", { body: { email, password: PW } });
  await call("POST", "/v1/auth/verify-email", { body: { token: new URL(authMails.at(-1)!.text.match(/https?:\S+/)![0]).searchParams.get("token")! } });
  const token = (await call("POST", "/v1/auth/login", { body: { email, password: PW } })).json.token as string;
  if (mfa) { const e = await call("POST", "/v1/auth/mfa/enroll", { token }); expect((await call("POST", "/v1/auth/mfa/confirm", { token, body: { code: totpCode(base32Decode(e.json.secret), stepOf(Date.now())) } })).status).toBe(200); }
  return { token, id: (await admin.query("select id from users where email = $1", [email])).rows[0].id };
}
let owner: U, teacher: U, finance: U, outsider: U, orgId: string, schoolId: string, base: string;
const as = (u: U) => ({ post: (p: string, body?: unknown) => call("POST", base + p, { token: u.token, body }), patch: (p: string, body?: unknown) => call("PATCH", base + p, { token: u.token, body }) });
let n = 0;
/** A student with guardians (emails) and one charge. */
async function fixture(o: { emails?: (string | null)[]; due?: string; amount?: number; name?: string; desc?: string } = {}) {
  const name = o.name ?? `Kid ${++n}`;
  const s = (await admin.query("insert into students (org_id,school_id,full_name) values ($1,$2,$3) returning id", [orgId, schoolId, name])).rows[0].id;
  for (const e of o.emails ?? [`parent${n}@x.test`]) await admin.query("insert into guardians (org_id,student_id,full_name,email) values ($1,$2,'P',$3)", [orgId, s, e]);
  const c = (await admin.query("insert into charges (org_id,student_id,description,amount_cents,due_on) values ($1,$2,$3,$4,$5) returning id", [orgId, s, o.desc ?? "Term fee", o.amount ?? 30000, o.due ?? day(-5)])).rows[0].id;
  return { student: s as string, charge: c as string, name };
}
const mailsTo = (addr: string) => sent.filter((m) => m.to === addr && /Reminder|تذكير|یاد دہانی/.test(m.subject));
const tokenOf = (m: { text: string }) => m.text.match(/\/pay\/([\w-]+)/)![1]!;
const optIn = (on = true) => admin.query("update schools set remind_overdue = $2 where id = $1", [schoolId, on]);
const age = (charge: string, days: number) => admin.query("update charges set reminded_at = now() - make_interval(days => $2) where id = $1", [charge, days]);

beforeAll(async () => {
  const db = await createTestDb("platform_test_reminders"); admin = db.admin; pool = db.pool; close = db.close;
  const auth = createAuth({ pool, secretKey: randomBytes(32), baseUrl: ORIGIN, mailer: { send: async (m) => void authMails.push(m) }, cost: { N: 2 ** 12, r: 8, p: 1 } });
  app = createApp({ pool, auth, publicOrigin: ORIGIN, mailer, rateLimit: false, log: () => {} });
  owner = await signIn("owner@rem.test", true); teacher = await signIn("teacher@rem.test"); finance = await signIn("fin@rem.test", true); outsider = await signIn("out@rem.test");
  orgId = (await call("POST", "/v1/orgs", { token: owner.token, body: { name: "Reminder School" } })).json.id; base = `/v1/orgs/${orgId}/school`;
  for (const [u, r] of [[teacher, "teacher"], [finance, "finance"]] as const) await admin.query("insert into memberships (org_id,user_id,role) values ($1,$2,$3)", [orgId, u.id, r]);
  schoolId = (await admin.query("insert into schools (org_id,name) values ($1,'Reminder School Main') returning id", [orgId])).rows[0].id;
});
afterAll(() => close());

describe("the scheduled job", () => {
  it("does nothing for a school that has not opted in", async () => {
    const f = await fixture({ emails: ["optout@x.test"] });
    expect(await sendFeeReminders(deps())).toEqual({ charges: 0, sent: 0, failed: 0 });
    expect(mailsTo("optout@x.test")).toHaveLength(0);
    expect((await admin.query("select reminded_at from charges where id = $1", [f.charge])).rows[0].reminded_at).toBeNull();
  });
  it("reminds guardians of overdue charges once a week, with the balance and a working fresh link", async () => {
    await optIn();
    const f = await fixture({ emails: ["g1@x.test", "g2@x.test", null], name: "Zayd Noor" });
    await admin.query("insert into charge_payments (org_id,charge_id,amount_cents,method,paid_on,receipt_no) values ($1,$2,5000,'cash',current_date,'2026-900001')", [orgId, f.charge]);   // partial payment
    const r = await sendFeeReminders(deps());
    expect(r.sent).toBeGreaterThanOrEqual(2);
    const m = mailsTo("g1@x.test")[0]!;
    expect(m.subject).toBe("Reminder: Term fee for Zayd Noor is overdue");
    expect(m.text).toContain("Amount due: $250.00");                       // the balance, not the full amount
    expect(m.text).toContain(`was due on ${day(-5)}`);
    expect(mailsTo("g2@x.test")).toHaveLength(1);
    const link = await call("GET", `/v1/public/pay/${tokenOf(m)}`);
    expect(link.status).toBe(200); expect(link.json).toMatchObject({ studentName: "Zayd Noor", balanceCents: 25000 });
    expect((await admin.query("select pay_token_hash from charges where id = $1", [f.charge])).rows[0].pay_token_hash).not.toContain(tokenOf(m));   // only the hash is stored
    // throttle: nothing more for a week
    const before = sent.length;
    expect((await sendFeeReminders(deps())).charges).toBe(0);
    expect(sent.length).toBe(before);
    await age(f.charge, 6); expect((await sendFeeReminders(deps())).charges).toBe(0);
    // after a week: reminded again, with a new link that replaces the old one
    await age(f.charge, 8);
    await sendFeeReminders(deps());
    const m2 = mailsTo("g1@x.test").at(-1)!;
    expect(mailsTo("g1@x.test")).toHaveLength(2);
    expect(tokenOf(m2)).not.toBe(tokenOf(m));
    expect((await call("GET", `/v1/public/pay/${tokenOf(m)}`)).status).toBe(404);
    expect((await call("GET", `/v1/public/pay/${tokenOf(m2)}`)).status).toBe(200);
    expect(m2.text).toContain("replaces any earlier one");
  });
  it("skips what is not due, paid, void, for a withdrawn student, or has no guardian email (and leaves those unclaimed)", async () => {
    const notDue = await fixture({ emails: ["nd@x.test"], due: day(0) });            // due today is not overdue yet
    const future = await fixture({ emails: ["fu@x.test"], due: day(3) });
    const paid = await fixture({ emails: ["pd@x.test"] }); await admin.query("insert into charge_payments (org_id,charge_id,amount_cents,method,paid_on,receipt_no) values ($1,$2,30000,'cash',current_date,'2026-900002')", [orgId, paid.charge]);
    const voided = await fixture({ emails: ["vd@x.test"] }); await admin.query("update charges set voided_at = now() where id = $1", [voided.charge]);
    const gone = await fixture({ emails: ["gn@x.test"] }); await admin.query("update students set status = 'withdrawn' where id = $1", [gone.student]);
    const noMail = await fixture({ emails: [null] });
    const before = sent.length;
    await sendFeeReminders(deps());
    expect(sent.slice(before).filter((m) => /nd@|fu@|pd@|vd@|gn@/.test(m.to))).toEqual([]);
    expect((await admin.query("select count(*)::int n from charges where reminded_at is not null and id = any($1)", [[notDue.charge, future.charge, paid.charge, voided.charge, gone.charge, noMail.charge]])).rows[0].n).toBe(0);
    await admin.query("insert into guardians (org_id,student_id,full_name,email) values ($1,$2,'Late Parent','late@x.test')", [orgId, noMail.student]);
    await sendFeeReminders(deps());
    expect(mailsTo("late@x.test")).toHaveLength(1);   // an address added later gets the reminder
  });
  it("one failing recipient never stops the others; the charge is released and retried on the next run, with all recipients", async () => {
    const f = await fixture({ emails: ["ok@x.test", "bad@x.test"] });
    failTo = "bad@x.test";
    const r = await sendFeeReminders(deps());
    failTo = null;
    expect(r.failed).toBe(1);
    expect(mailsTo("ok@x.test")).toHaveLength(1);
    expect((await admin.query("select reminded_at from charges where id = $1", [f.charge])).rows[0].reminded_at).toBeNull();
    await sendFeeReminders(deps());
    expect(mailsTo("bad@x.test")).toHaveLength(1);
    expect(mailsTo("ok@x.test")).toHaveLength(2);     // documented: the retry resends to every guardian of that charge
  });
  it("parallel runs (several instances) remind each guardian exactly once", async () => {
    await fixture({ emails: ["race@x.test"] });
    await Promise.all(Array.from({ length: 6 }, () => sendFeeReminders(deps())));
    expect(mailsTo("race@x.test")).toHaveLength(1);
  });
  it("uses the school's language, flattens names to one line, and leaves an audit row with no user", async () => {
    await admin.query("update schools set notify_lang = 'ar' where id = $1", [schoolId]);
    const f = await fixture({ emails: ["ar@x.test"], name: "Evil\r\nBcc: x@evil.test" });
    await sendFeeReminders(deps());
    await admin.query("update schools set notify_lang = 'en' where id = $1", [schoolId]);
    const m = mailsTo("ar@x.test")[0]!;
    expect(m.subject).toMatch(/[؀-ۿ]/); expect(m.subject).not.toMatch(/[\r\n]/); expect(m.subject).toContain("Evil Bcc: x@evil.test");
    expect((await admin.query("select actor_id from audit_log where action = 'charge.reminder' and entity_id = $1", [f.charge])).rows).toEqual([{ actor_id: null }]);
  });
  it("the scheduler runs the job on a timer, never overlaps itself, and can be stopped", async () => {
    await fixture({ emails: ["timer@x.test"] });
    const stop = startReminderJob(deps(), { firstAfterMs: 20, everyMs: 30 });
    await new Promise((r) => setTimeout(r, 400));
    stop();
    expect(mailsTo("timer@x.test")).toHaveLength(1);
    await fixture({ emails: ["after-stop@x.test"] });
    await new Promise((r) => setTimeout(r, 150));
    expect(mailsTo("after-stop@x.test")).toHaveLength(0);
  });
});

describe("staff: send reminders now", () => {
  it("works for a school that has not opted in, covers only this organisation, and records who did it", async () => {
    await optIn(false);
    const f = await fixture({ emails: ["manual@x.test"] });
    const r = await as(owner).post("/fees/reminders");
    expect(r.status).toBe(200);
    expect(r.json.sent).toBeGreaterThanOrEqual(1);
    expect(mailsTo("manual@x.test")).toHaveLength(1);
    expect((await admin.query("select actor_id from audit_log where action = 'charge.reminder' and entity_id = $1", [f.charge])).rows[0].actor_id).toBe(owner.id);
    expect((await as(owner).post("/fees/reminders")).json).toEqual({ charges: 0, sent: 0, failed: 0 });   // throttled
  });
  it("another organisation's admin reaches none of our charges", async () => {
    const f = await fixture({ emails: ["ours@x.test"] });
    const other = await signIn("rem-other@x.test", true);
    const org2 = (await call("POST", "/v1/orgs", { token: other.token, body: { name: "Other Reminder Org" } })).json.id;
    expect((await call("POST", `/v1/orgs/${org2}/school/fees/reminders`, { token: other.token })).json).toEqual({ charges: 0, sent: 0, failed: 0 });
    expect(mailsTo("ours@x.test")).toHaveLength(0);
    expect((await admin.query("select reminded_at from charges where id = $1", [f.charge])).rows[0].reminded_at).toBeNull();
  });
  it("only owners and admins; teachers and finance are refused, outsiders learn nothing, anonymous is 401", async () => {
    expect((await as(teacher).post("/fees/reminders")).status).toBe(403);
    expect((await as(finance).post("/fees/reminders")).status).toBe(403);
    expect((await as(outsider).post("/fees/reminders")).status).toBe(404);
    expect((await call("POST", `${base}/fees/reminders`)).status).toBe(401);
  });
  it("the school opt-in is a staff-only setting", async () => {
    expect((await as(owner).patch(`/schools/${schoolId}`, { remindOverdue: true })).status).toBe(200);
    expect((await admin.query("select remind_overdue from schools where id = $1", [schoolId])).rows[0].remind_overdue).toBe(true);
    expect((await as(teacher).patch(`/schools/${schoolId}`, { remindOverdue: false })).status).toBe(403);
    expect((await as(owner).patch(`/schools/${schoolId}`, { remindOverdue: "yes" })).status).toBe(400);
  });
});

describe("the claim is race-safe by itself", () => {
  it("12 parallel claims of the scheduled job hand each overdue charge out exactly once", async () => {
    await optIn(true);
    const f = await fixture({ emails: ["dbrace@x.test"] });
    const rs = await Promise.all(Array.from({ length: 12 }, () => withUser(pool, null, (c) => c.query("select * from claim_fee_reminders(null, 100)"))));
    expect(rs.flatMap((r) => r.rows).filter((r) => r.charge_id === f.charge)).toHaveLength(1);
  });
});

describe("the database functions guard themselves", () => {
  it("the scheduled-job mode refuses any signed-in user; the staff mode refuses everyone but owners and admins, including a caller with no role", async () => {
    await expect(withUser(pool, owner.id, (c) => c.query("select * from claim_fee_reminders(null, 10)"))).rejects.toMatchObject({ code: "42501" });
    const stranger = await signIn("rem-stranger@x.test");
    for (const uid of [stranger.id, teacher.id, finance.id]) await expect(withUser(pool, uid, (c) => c.query("select * from claim_fee_reminders($1, 10)", [orgId]))).rejects.toMatchObject({ code: "42501" });
  });
  it("releasing reminders is not possible for someone who may not manage fees", async () => {
    const f = await fixture({ emails: ["rel@x.test"] });
    await admin.query("update charges set reminded_at = now() where id = $1", [f.charge]);
    await withUser(pool, teacher.id, (c) => c.query("select release_fee_reminders($1::uuid[])", [[f.charge]]));
    expect((await admin.query("select reminded_at from charges where id = $1", [f.charge])).rows[0].reminded_at).not.toBeNull();
    await withUser(pool, owner.id, (c) => c.query("select release_fee_reminders($1::uuid[])", [[f.charge]]));
    expect((await admin.query("select reminded_at from charges where id = $1", [f.charge])).rows[0].reminded_at).toBeNull();
  });
});
