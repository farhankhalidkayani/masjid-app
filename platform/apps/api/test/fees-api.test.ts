import { randomBytes } from "node:crypto";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { base32Decode, createAuth, stepOf, totpCode } from "@platform/auth";
import { createTestDb, withUser } from "@platform/db";
import { createStripeProvider, signStripeWebhook } from "@platform/payments";
import { createApp } from "../src/index.ts";

let admin: pg.Client, pool: pg.Pool, close: () => Promise<void>, app: ReturnType<typeof createApp>, bare: ReturnType<typeof createApp>;
const authMails: { to: string; text: string }[] = [];
const sent: { to: string; subject: string; text: string }[] = [];
const stripeCalls: { form: URLSearchParams }[] = [];
let stripeFails = false, failMail = false;
const PW = "correct-horse-battery", ORIGIN = "https://app.test", WH = "whsec_TESTSECRET1234567890", SK = "sk_test_ABCDEFGH12345678";
type U = { token: string; id: string };
const day = (o = 0) => new Date(Date.now() + o * 86_400_000).toISOString().slice(0, 10);

async function call(method: string, path: string, o: { token?: string; body?: unknown; headers?: Record<string, string> } = {}, a = app) {
  const res = await a.request(path, { method, headers: { ...(o.body !== undefined ? { "content-type": "application/json" } : {}), ...(o.token ? { authorization: `Bearer ${o.token}` } : {}), ...o.headers }, body: method === "GET" ? undefined : o.body === undefined ? undefined : JSON.stringify(o.body) });
  const text = await res.text();
  return { status: res.status, json: text && res.headers.get("content-type")?.includes("json") ? JSON.parse(text) : null, text };
}
async function signIn(email: string, mfa = false): Promise<U> {
  await call("POST", "/v1/auth/signup", { body: { email, password: PW } });
  await call("POST", "/v1/auth/verify-email", { body: { token: new URL(authMails.at(-1)!.text.match(/https?:\S+/)![0]).searchParams.get("token")! } });
  const token = (await call("POST", "/v1/auth/login", { body: { email, password: PW } })).json.token as string;
  if (mfa) {
    const e = await call("POST", "/v1/auth/mfa/enroll", { token });
    expect((await call("POST", "/v1/auth/mfa/confirm", { token, body: { code: totpCode(base32Decode(e.json.secret), stepOf(Date.now())) } })).status).toBe(200);
  }
  return { token, id: (await admin.query("select id from users where email = $1", [email])).rows[0].id };
}
let owner: U, teacher: U, finance: U, outsider: U, orgId: string, base: string, school: string, klass: string, s1: string, s2: string;
const as = (u: U) => ({ get: (p: string) => call("GET", base + p, { token: u.token }), post: (p: string, body?: unknown) => call("POST", base + p, { token: u.token, body }) });
const money = async (id: string) => (await admin.query("select coalesce(sum(amount_cents),0)::int paid from charge_payments where charge_id = $1", [id])).rows[0].paid as number;
const newCharge = async (student = s1, amount = 30000, due = day(10), desc = "Term fee") => { const r = await as(owner).post("/fees", { studentIds: [student], description: desc, amountCents: amount, dueOn: due }); expect(r.status).toBe(201); return (await admin.query("select id from charges where student_id = $1 and description = $2 order by created_at desc limit 1", [student, desc])).rows[0].id as string; };
const status = async (id: string) => (await as(owner).get("/fees")).json.charges.find((c: any) => c.id === id);
const webhook = (type: string, object: Record<string, unknown>, id = "evt_" + Math.random(), sig?: string, a = app) => { const raw = JSON.stringify({ id, type, created: Math.floor(Date.now() / 1000), data: { object } }); return call("POST", "/v1/webhooks/stripe", { body: JSON.parse(raw), headers: { "stripe-signature": sig ?? signStripeWebhook(WH, raw, Math.floor(Date.now() / 1000)) } }, a).then((r) => r); };

beforeAll(async () => {
  const db = await createTestDb("platform_test_fees"); admin = db.admin; pool = db.pool; close = db.close;
  const auth = createAuth({ pool, secretKey: randomBytes(32), baseUrl: ORIGIN, mailer: { send: async (m) => void authMails.push(m) }, cost: { N: 2 ** 12, r: 8, p: 1 } });
  const provider = createStripeProvider({ secretKey: SK, webhookSecret: WH, fetch: async (_u, init) => { stripeCalls.push({ form: new URLSearchParams(String(init?.body)) }); return stripeFails ? new Response("{}", { status: 401 }) : new Response(JSON.stringify({ id: "cs_fee_" + stripeCalls.length, url: "https://checkout.stripe.com/c/pay/x" }), { status: 200 }); } });
  const mailer = { send: async (m: { to: string; subject: string; text: string }) => { if (failMail) throw new Error("relay down"); sent.push(m); } };
  app = createApp({ pool, auth, publicOrigin: ORIGIN, mailer, payments: { provider, currency: "USD" }, rateLimit: false, log: () => {} });
  bare = createApp({ pool, auth, publicOrigin: ORIGIN, mailer, rateLimit: false, log: () => {} });
  owner = await signIn("owner@fees.test", true); teacher = await signIn("teacher@fees.test"); finance = await signIn("fin@fees.test", true); outsider = await signIn("out@fees.test");
  orgId = (await call("POST", "/v1/orgs", { token: owner.token, body: { name: "Fees School" } })).json.id; base = `/v1/orgs/${orgId}/school`;
  for (const [u, r] of [[teacher, "teacher"], [finance, "finance"]] as const) await admin.query("insert into memberships (org_id,user_id,role) values ($1,$2,$3)", [orgId, u.id, r]);
  school = (await admin.query("insert into schools (org_id,name) values ($1,'Fees School Main') returning id", [orgId])).rows[0].id;
  klass = (await admin.query("insert into classes (org_id,school_id,name) values ($1,$2,'Year 3') returning id", [orgId, school])).rows[0].id;
  s1 = (await admin.query("insert into students (org_id,school_id,full_name) values ($1,$2,'Aisha Khan') returning id", [orgId, school])).rows[0].id;
  s2 = (await admin.query("insert into students (org_id,school_id,full_name) values ($1,$2,'Yusuf Ali') returning id", [orgId, school])).rows[0].id;
  for (const s of [s1, s2]) await admin.query("insert into class_students (class_id,student_id,org_id) values ($1,$2,$3)", [klass, s, orgId]);
  await admin.query("insert into guardians (org_id,student_id,full_name,email) values ($1,$2,'Mona Khan','mona@x.test'), ($1,$2,'No Mail Dad',null)", [orgId, s1]);
});
afterAll(() => close());

describe("billing", () => {
  it("bills a whole class at once; the list shows balances and statuses; filters work", async () => {
    const r = await as(owner).post("/fees", { classId: klass, description: "Term 1 tuition", amountCents: 30000, dueOn: day(-3) });
    expect(r.json).toEqual({ created: 2 });
    const list = (await as(owner).get("/fees")).json.charges;
    expect(list.map((c: any) => [c.studentName, c.balanceCents, c.status])).toEqual([["Aisha Khan", 30000, "overdue"], ["Yusuf Ali", 30000, "overdue"]]);
    expect((await as(owner).get(`/fees?studentId=${s2}`)).json.charges).toHaveLength(1);
    expect((await as(owner).get(`/fees?classId=${klass}&status=overdue`)).json.charges).toHaveLength(2);
    expect((await as(owner).get("/fees?status=paid")).json.charges).toEqual([]);
    expect((await as(owner).get("/fees?status=nope")).status).toBe(400);
  });
  it("bills chosen students; rejects unknown or withdrawn students, bad amounts, and ambiguous requests", async () => {
    expect((await as(owner).post("/fees", { studentIds: [s1], description: "Books", amountCents: 1500, dueOn: day(5) })).json).toEqual({ created: 1 });
    expect((await as(owner).post("/fees", { studentIds: [s1, s1], description: "Dup ids", amountCents: 100, dueOn: day(5) })).json).toEqual({ created: 1 });   // the same student twice is one charge
    const bad = [
      { description: "x", amountCents: 100, dueOn: day() },                                         // neither
      { studentIds: [s1], classId: klass, description: "x", amountCents: 100, dueOn: day() },       // both
      { studentIds: [s1], description: "", amountCents: 100, dueOn: day() },
      { studentIds: [s1], description: "x", amountCents: 0, dueOn: day() },
      { studentIds: [s1], description: "x", amountCents: -5, dueOn: day() },
      { studentIds: [s1], description: "x", amountCents: 1.5, dueOn: day() },
      { studentIds: [s1], description: "x", amountCents: 100, dueOn: "2026-02-30" },
      { studentIds: ["00000000-0000-4000-8000-000000000000"], description: "x", amountCents: 100, dueOn: day() },
      { studentIds: [], description: "x", amountCents: 100, dueOn: day() },
      { studentIds: [s1], description: "x", amountCents: 100, dueOn: day(), currency: "EUR" },     // currency is not the caller's choice
    ];
    for (const b of bad) expect((await as(owner).post("/fees", b)).status).toBe(400);
    await admin.query("update students set status = 'withdrawn' where id = $1", [s2]);
    expect((await as(owner).post("/fees", { studentIds: [s2], description: "x", amountCents: 100, dueOn: day() })).status).toBe(400);
    await admin.query("update students set status = 'active' where id = $1", [s2]);
    expect((await as(owner).post("/fees", { classId: "00000000-0000-4000-8000-000000000000", description: "x", amountCents: 100, dueOn: day() })).status).toBe(404);
  });
});

describe("payments by staff", () => {
  it("partial then full payment: gap-free receipts, balances and statuses follow", async () => {
    const id = await newCharge(s1, 30000, day(10), "Ledger fee");
    expect((await status(id))).toMatchObject({ balanceCents: 30000, status: "open" });
    const r1 = await as(owner).post(`/fees/${id}/payments`, { amountCents: 10000, method: "cash", note: "first instalment" });
    const r2 = await as(owner).post(`/fees/${id}/payments`, { amountCents: 20000, method: "check" });
    expect([r1.status, r2.status]).toEqual([201, 201]);
    expect(r1.json.receiptNo).toMatch(/^\d{4}-\d{6}$/);
    expect(Number(r2.json.receiptNo.slice(5))).toBe(Number(r1.json.receiptNo.slice(5)) + 1);
    expect(await status(id)).toMatchObject({ paidCents: 30000, balanceCents: 0, status: "paid" });
  });
  it("refuses overpayment, zero, a refund bigger than what was paid, unknown methods and unknown fields", async () => {
    const id = await newCharge(s1, 5000, day(10), "Small fee");
    for (const b of [{ amountCents: 5001, method: "cash" }, { amountCents: 0, method: "cash" }, { amountCents: -1, method: "cash" }, { amountCents: 100, method: "bitcoin" }, { amountCents: 100, method: "cash", extra: 1 }, { amountCents: 1.5, method: "cash" }])
      expect((await as(owner).post(`/fees/${id}/payments`, b)).status).toBe(400);
    expect(await money(id)).toBe(0);
  });
  it("a refund is a negative row that reopens the balance, never beyond what was paid", async () => {
    const id = await newCharge(s1, 10000, day(10), "Refund fee");
    await as(owner).post(`/fees/${id}/payments`, { amountCents: 10000, method: "bank" });
    expect((await as(owner).post(`/fees/${id}/payments`, { amountCents: -4000, method: "bank" })).status).toBe(201);
    expect(await status(id)).toMatchObject({ paidCents: 6000, balanceCents: 4000 });
    expect((await as(owner).post(`/fees/${id}/payments`, { amountCents: -6001, method: "bank" })).status).toBe(400);
  });
  it("voiding: allowed only before any payment; a void charge takes no payments and shows no balance", async () => {
    const paid = await newCharge(s1, 1000, day(10), "Paid then void?");
    await as(owner).post(`/fees/${paid}/payments`, { amountCents: 100, method: "cash" });
    expect((await as(owner).post(`/fees/${paid}/void`)).status).toBe(409);
    const open = await newCharge(s1, 1000, day(10), "Void me");
    expect((await as(owner).post(`/fees/${open}/void`)).status).toBe(200);
    expect(await status(open)).toMatchObject({ status: "void", balanceCents: 0 });
    expect((await as(owner).post(`/fees/${open}/payments`, { amountCents: 100, method: "cash" })).status).toBe(409);
  });
  it("parallel full payments: exactly one wins, the others are refused, the balance is never exceeded", async () => {
    const id = await newCharge(s1, 7000, day(10), "Race fee");
    const rs = await Promise.all(Array.from({ length: 8 }, () => as(owner).post(`/fees/${id}/payments`, { amountCents: 7000, method: "cash" })));
    expect(rs.filter((r) => r.status === 201)).toHaveLength(1);
    expect(rs.filter((r) => r.status === 400)).toHaveLength(7);
    expect(await money(id)).toBe(7000);
  });
});

describe("the database serialises payments by itself", () => {
  it("12 parallel direct payments of the full balance: exactly one succeeds", async () => {
    const id = await newCharge(s1, 9000, day(10), "DB race fee");
    const rs = await Promise.allSettled(Array.from({ length: 12 }, () => withUser(pool, owner.id, (c) => c.query("select record_charge_payment($1, 9000, 'cash', current_date, null)", [id]))));
    expect(rs.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await money(id)).toBe(9000);
  });
});

describe("invoices by email and the private pay link", () => {
  let id: string, token: string;
  it("emails every guardian that has an address, with a link that is not in the API response; amounts show the balance", async () => {
    id = await newCharge(s1, 30000, day(14), "Invoice fee");
    await as(owner).post(`/fees/${id}/payments`, { amountCents: 5000, method: "cash" });
    const before = sent.length;
    const r = await as(owner).post(`/fees/${id}/send`);
    expect(r.json).toEqual({ sent: 1, failed: 0 });
    expect(JSON.stringify(r.json)).not.toMatch(/token|pay\//);
    const m = sent.slice(before).find((x) => x.to === "mona@x.test")!;
    expect(m.subject).toBe("Fee invoice for Aisha Khan: Invoice fee");
    expect(m.text).toContain("Amount due: $250.00");
    expect(m.text).toContain(`Due date: ${day(14)}`);
    token = m.text.match(/https:\/\/app\.test\/pay\/([\w-]+)/)![1]!;
    const stored = (await admin.query("select pay_token_hash from charges where id = $1", [id])).rows[0].pay_token_hash;
    expect(stored).toMatch(/^[0-9a-f]{64}$/); expect(stored).not.toContain(token);
  });
  it("the public page shows only what a guardian needs, never internal ids; unknown or malformed tokens are 404", async () => {
    const r = await call("GET", `/v1/public/pay/${token}`);
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ schoolName: "Fees School Main", studentName: "Aisha Khan", description: "Invoice fee", amountCents: 30000, currency: "USD", dueOn: day(14), balanceCents: 25000, paid: false, online: true });
    for (const t of ["x".repeat(43), "short", "a/../b", "%00" + "a".repeat(30)]) expect((await call("GET", `/v1/public/pay/${t}`)).status).toBe(404);
  });
  it("sending again issues a new link: the old one stops working", async () => {
    const before = sent.length;
    await as(owner).post(`/fees/${id}/send`);
    const t2 = sent.slice(before).find((x) => x.to === "mona@x.test")!.text.match(/\/pay\/([\w-]+)/)![1]!;
    expect(t2).not.toBe(token);
    expect((await call("GET", `/v1/public/pay/${token}`)).status).toBe(404);
    expect((await call("GET", `/v1/public/pay/${t2}`)).status).toBe(200);
    token = t2;
  });
  it("paying starts a Stripe Checkout for exactly the balance, tagged so the webhook can find the charge", async () => {
    const r = await call("POST", `/v1/public/pay/${token}/checkout`);
    expect(r.status).toBe(201); expect(r.json).toEqual({ url: "https://checkout.stripe.com/c/pay/x" });
    const f = stripeCalls.at(-1)!.form;
    expect(f.get("line_items[0][price_data][unit_amount]")).toBe("25000");
    expect(f.get("metadata[kind]")).toBe("school_fee"); expect(f.get("metadata[chargeId]")).toBe(id);
    expect(f.get("payment_intent_data[metadata][chargeId]")).toBe(id);
    expect(f.get("success_url")).toBe(`${ORIGIN}/pay/${token}?status=thanks`);
    expect(f.get("line_items[0][price_data][product_data][name]")).toBe("Invoice fee - Aisha Khan");
    expect((await admin.query("select count(*)::int n from charge_payments where charge_id = $1 and method = 'card'", [id])).rows[0].n).toBe(0);   // nothing recorded until the webhook
  });
  it("a Stripe outage is a calm 502; without Stripe the page says so and checkout is 503", async () => {
    stripeFails = true; expect((await call("POST", `/v1/public/pay/${token}/checkout`)).status).toBe(502); stripeFails = false;
    expect((await call("POST", `/v1/public/pay/${token}/checkout`, {}, bare)).status).toBe(503);
    expect((await call("GET", `/v1/public/pay/${token}`, {}, bare)).json.online).toBe(false);
  });
  it("no guardian email, a paid charge, a void charge: each is refused clearly", async () => {
    const noMail = await newCharge(s2, 1000, day(5), "No mail fee");
    expect((await as(owner).post(`/fees/${noMail}/send`)).status).toBe(409);
    const paid = await newCharge(s1, 1000, day(5), "Paid fee");
    await as(owner).post(`/fees/${paid}/payments`, { amountCents: 1000, method: "cash" });
    expect((await as(owner).post(`/fees/${paid}/send`)).status).toBe(409);
    const v = await newCharge(s1, 1000, day(5), "Void fee"); await as(owner).post(`/fees/${v}/void`);
    expect((await as(owner).post(`/fees/${v}/send`)).status).toBe(409);
  });
  it("a mail failure is reported (sent 0, failed 1), not hidden, and the link was still issued", async () => {
    const f = await newCharge(s1, 1000, day(5), "Mail fail fee");
    failMail = true; const r = await as(owner).post(`/fees/${f}/send`); failMail = false;
    expect(r.status).toBe(200); expect(r.json).toEqual({ sent: 0, failed: 1 });
    expect((await admin.query("select pay_token_hash is not null as has from charges where id = $1", [f])).rows[0].has).toBe(true);
  });
  it("voiding a charge kills its link", async () => {
    const v = await newCharge(s1, 1000, day(5), "Link void");
    const before = sent.length; await as(owner).post(`/fees/${v}/send`);
    const t = sent.slice(before).find((x) => x.to === "mona@x.test")!.text.match(/\/pay\/([\w-]+)/)![1]!;
    expect((await call("GET", `/v1/public/pay/${t}`)).status).toBe(200);
    await as(owner).post(`/fees/${v}/void`);
    expect((await call("GET", `/v1/public/pay/${t}`)).status).toBe(404);
    expect((await call("POST", `/v1/public/pay/${t}/checkout`)).status).toBe(404);
  });
  it("a fully paid charge's page says paid and refuses checkout", async () => {
    const p = await newCharge(s1, 2000, day(5), "Pay page paid"); const before = sent.length; await as(owner).post(`/fees/${p}/send`);
    const t = sent.slice(before).find((x) => x.to === "mona@x.test")!.text.match(/\/pay\/([\w-]+)/)![1]!;
    await as(owner).post(`/fees/${p}/payments`, { amountCents: 2000, method: "cash" });
    expect((await call("GET", `/v1/public/pay/${t}`)).json).toMatchObject({ paid: true, balanceCents: 0 });
    expect((await call("POST", `/v1/public/pay/${t}/checkout`)).status).toBe(409);
  });
});

describe("the signed webhook records card payments", () => {
  let id: string;
  const paidEvt = (sessionId: string, cents: number, extra: Record<string, unknown> = {}) => ({ id: sessionId, amount_total: cents, currency: "usd", payment_status: "paid", metadata: { kind: "school_fee", chargeId: id }, customer_details: { email: "payer@x.test" }, ...extra });
  it("a paid checkout becomes one card payment with a receipt and the charge is paid; replays and a second event for the same session add nothing", async () => {
    id = await newCharge(s1, 12000, day(5), "Webhook fee");
    expect((await webhook("checkout.session.completed", paidEvt("cs_fee_A", 12000), "evt_fee_1")).status).toBe(200);
    expect((await webhook("checkout.session.completed", paidEvt("cs_fee_A", 12000), "evt_fee_1")).status).toBe(200);
    expect((await webhook("checkout.session.async_payment_succeeded", paidEvt("cs_fee_A", 12000), "evt_fee_2")).status).toBe(200);
    expect(await status(id)).toMatchObject({ paidCents: 12000, status: "paid" });
    const rows = (await admin.query("select method, external_ref, receipt_no from charge_payments where charge_id = $1", [id])).rows;
    expect(rows).toHaveLength(1); expect(rows[0]).toMatchObject({ method: "card", external_ref: "cs_fee_A" }); expect(rows[0].receipt_no).toMatch(/^\d{4}-\d{6}$/);
    expect((await admin.query("select actor_id from audit_log where action = 'charge.online_payment'")).rows[0].actor_id).toBeNull();
  });
  it("forged, tampered and unsigned deliveries are refused and record nothing", async () => {
    const before = (await admin.query("select count(*)::int n from charge_payments")).rows[0].n;
    expect((await webhook("checkout.session.completed", paidEvt("cs_fee_forged", 100), "evt_f", "t=1,v1=" + "0".repeat(64))).status).toBe(400);
    expect((await webhook("checkout.session.completed", paidEvt("cs_fee_forged", 100), "evt_f2", "")).status).toBe(400);
    expect((await admin.query("select count(*)::int n from charge_payments")).rows[0].n).toBe(before);
  });
  it("12 parallel deliveries for one session record one payment", async () => {
    const c2 = await newCharge(s1, 4000, day(5), "Parallel fee");
    const evt = { ...paidEvt("cs_fee_P", 4000), metadata: { kind: "school_fee", chargeId: c2 } };
    const rs = await Promise.all(Array.from({ length: 12 }, () => webhook("checkout.session.completed", evt)));
    expect(rs.every((r) => r.status === 200)).toBe(true);
    expect((await admin.query("select count(*)::int n from charge_payments where charge_id = $1", [c2])).rows[0].n).toBe(1);
  });
  it("partial refunds follow the running total: replays and out-of-order notices never refund twice", async () => {
    const refund = (total: number) => webhook("charge.refunded", { id: "ch_fee_1", amount_refunded: total, currency: "usd", metadata: { kind: "school_fee", chargeId: id } });
    await refund(2000); await refund(2000); await refund(5000); await refund(2000);
    expect(await status(id)).toMatchObject({ paidCents: 7000, balanceCents: 5000, status: "open" });
    expect((await admin.query("select amount_cents from charge_payments where charge_id = $1 and amount_cents < 0 order by created_at", [id])).rows.map((r: any) => r.amount_cents)).toEqual([-2000, -3000]);
  });
  it("events for other products, bad ids or unknown charges are acknowledged without effect (or retried when the charge is missing)", async () => {
    const before = (await admin.query("select count(*)::int n from charge_payments")).rows[0].n;
    expect((await webhook("checkout.session.completed", { id: "cs_x", amount_total: 100, currency: "usd", payment_status: "paid", metadata: { kind: "school_fee", chargeId: "not-a-uuid" } })).status).toBe(200);
    expect((await webhook("checkout.session.completed", { id: "cs_y", amount_total: 100, currency: "usd", payment_status: "paid", metadata: { kind: "other" } })).status).toBe(200);
    expect((await webhook("checkout.session.completed", { id: "cs_z", amount_total: 100, currency: "usd", payment_status: "paid", metadata: { kind: "school_fee", chargeId: "00000000-0000-4000-8000-000000000000" } })).status).toBe(500);   // retryable
    expect((await admin.query("select count(*)::int n from charge_payments")).rows[0].n).toBe(before);
  });
  it("a payment for a charge voided meanwhile is still recorded (the money really arrived)", async () => {
    const v = await newCharge(s1, 900, day(5), "Void then paid"); await as(owner).post(`/fees/${v}/void`);
    expect((await webhook("checkout.session.completed", { id: "cs_late", amount_total: 900, currency: "usd", payment_status: "paid", metadata: { kind: "school_fee", chargeId: v } })).status).toBe(200);
    expect(await money(v)).toBe(900);
  });
});

describe("who may see or change fees", () => {
  it("only owners and admins; teachers and finance are refused everywhere; outsiders and anonymous callers learn nothing", async () => {
    const id = await newCharge(s1, 500, day(5), "Perm fee");
    const calls: [string, string, unknown?][] = [["get", "/fees"], ["get", "/fees/export.csv"], ["post", "/fees", { studentIds: [s1], description: "x", amountCents: 1, dueOn: day() }], ["post", `/fees/${id}/payments`, { amountCents: 1, method: "cash" }], ["post", `/fees/${id}/void`], ["post", `/fees/${id}/send`]];
    for (const [m, p, b] of calls) {
      for (const u of [teacher, finance]) expect((await (as(u) as any)[m](p, b)).status).toBe(403);
      expect((await (as(outsider) as any)[m](p, b)).status).toBe(404);
      expect((await call(m.toUpperCase(), base + p, { body: b })).status).toBe(401);
    }
  });
  it("another organisation's admin cannot touch our charges, even with a valid id", async () => {
    const other = await signIn("fees-other@x.test", true);
    const org2 = (await call("POST", "/v1/orgs", { token: other.token, body: { name: "Other Fees Org" } })).json.id;
    const id = await newCharge(s1, 500, day(5), "Cross fee");
    const b2 = `/v1/orgs/${org2}/school/fees/${id}`;
    expect([(await call("POST", `${b2}/payments`, { token: other.token, body: { amountCents: 1, method: "cash" } })).status, (await call("POST", `${b2}/void`, { token: other.token })).status, (await call("POST", `${b2}/send`, { token: other.token })).status]).toEqual([403, 403, 404]);
    expect((await call("POST", `/v1/orgs/${org2}/school/fees`, { token: other.token, body: { studentIds: [s1], description: "x", amountCents: 100, dueOn: day() } })).status).toBe(400);
    expect(await money(id)).toBe(0);
  });
  it("the database refuses payments and billing from a user with no role, or finance", async () => {
    const stranger = await signIn("fees-stranger@x.test");
    const id = await newCharge(s1, 500, day(5), "DB perm fee");
    for (const uid of [stranger.id, finance.id]) {
      await expect(withUser(pool, uid, (c) => c.query("select record_charge_payment($1, 100, 'cash', current_date, null)", [id]))).rejects.toMatchObject({ code: "42501" });
      await expect(withUser(pool, uid, (c) => c.query("select create_charges($1, array[$2]::uuid[], 'x', 100, 'USD', current_date)", [orgId, s1]))).rejects.toMatchObject({ code: "42501" });
      await expect(withUser(pool, uid, (c) => c.query("select issue_pay_token($1, 'abc')", [id]))).rejects.toMatchObject({ code: "42501" });
    }
  });
  it("the CSV export is for staff, guards against formulas and is audited", async () => {
    await admin.query("update students set full_name = '=HYPERLINK(\"http://evil\")' where id = $1", [s2]);
    const r = await as(owner).get("/fees/export.csv");
    expect(r.status).toBe(200);
    expect(r.text.split("\r\n")[0]).toBe("Student,Description,Currency,Amount (cents),Paid (cents),Balance (cents),Due,Status");
    expect(r.text).toContain("'=HYPERLINK"); expect(r.text).not.toMatch(/(^|\r\n)=HYPERLINK/);
    expect((await admin.query("select data from audit_log where action = 'fees.export'")).rows[0].data.rows).toBeGreaterThan(0);
    await admin.query("update students set full_name = 'Yusuf Ali' where id = $1", [s2]);
  });
});
