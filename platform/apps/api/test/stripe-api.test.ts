import { randomBytes } from "node:crypto";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAuth } from "@platform/auth";
import { createTestDb } from "@platform/db";
import { recordOnlineDonation, recordOnlineRefund } from "@platform/masjid-domain";
import { createStripeProvider, signStripeWebhook } from "@platform/payments";
import { createApp } from "../src/index.ts";

const SK = "sk_test_ABCDEFGH12345678", WH = "whsec_TESTSECRET1234567890", ORIGIN = "https://app.test";
let admin: pg.Client, pool: pg.Pool, close: () => Promise<void>, app: ReturnType<typeof createApp>, bare: ReturnType<typeof createApp>;
let campaign: string, org: string;
const stripeCalls: { url: string; form: URLSearchParams; headers: Headers }[] = [];
let stripeReply: () => Response = () => new Response(JSON.stringify({ id: "cs_test_A", url: "https://checkout.stripe.com/c/pay/cs_test_A" }), { status: 200 });
let n = 0;

beforeAll(async () => {
  ({ admin, pool, close } = await createTestDb("platform_test_stripe"));
  const auth = createAuth({ pool, secretKey: randomBytes(32), baseUrl: ORIGIN, mailer: { send: async () => {} }, cost: { N: 2 ** 12, r: 8, p: 1 } });
  const fakeStripeApi: typeof fetch = async (u, init) => { stripeCalls.push({ url: String(u), form: new URLSearchParams(String(init?.body)), headers: new Headers(init?.headers) }); return stripeReply(); };
  const provider = createStripeProvider({ secretKey: SK, webhookSecret: WH, fetch: fakeStripeApi });
  app = createApp({ pool, auth, publicOrigin: ORIGIN, payments: { provider, currency: "USD" }, rateLimit: false, log: () => {} });
  bare = createApp({ pool, auth, publicOrigin: ORIGIN, rateLimit: false, log: () => {} });
  org = (await admin.query("insert into organizations (name) values ('Al Noor') returning id")).rows[0].id;
  await admin.query("insert into masjids (org_id,name,slug,latitude,longitude,time_zone) values ($1,'Al Noor','al-noor',1,1,'UTC')", [org]);
  campaign = (await admin.query("insert into campaigns (org_id,name,goal_cents,fund) values ($1,'New roof',100000,'construction') returning id", [org])).rows[0].id;
});
afterAll(() => close());

const donate = (body: unknown, cid = campaign, a = app) => a.request(`/v1/public/masjids/al-noor/campaigns/${cid}/donate`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const event = (type: string, object: Record<string, unknown>, id = `evt_${++n}`) => JSON.stringify({ id, type, created: Math.floor(Date.now() / 1000), data: { object } });
const deliver = (raw: string, sig = signStripeWebhook(WH, raw, Math.floor(Date.now() / 1000)), a = app) => a.request("/v1/webhooks/stripe", { method: "POST", headers: { "stripe-signature": sig, "content-type": "application/json" }, body: raw });
const paid = (o: Record<string, unknown> = {}, eid?: string) => event("checkout.session.completed", { id: "cs_test_A", amount_total: 5000, currency: "usd", payment_status: "paid", metadata: { kind: "donation", campaignId: campaign }, customer_details: { email: "Donor@Example.com", name: "Sara" }, ...o }, eid);
const ledger = async () => (await admin.query("select amount_cents, receipt_no, method, donor_email, donor_name, fund, external_ref, campaign_id from donations where org_id = $1 order by receipt_no", [org])).rows;
const progress = async () => (await (await app.request("/v1/public/masjids/al-noor/campaigns")).json() as any).campaigns[0].raisedCents as number;

describe("starting a donation", () => {
  it("returns the Stripe page, asks Stripe for the right amount, and records nothing yet", async () => {
    const r = await donate({ amountCents: 5000 });
    expect(r.status).toBe(201);
    expect(await r.json()).toEqual({ url: "https://checkout.stripe.com/c/pay/cs_test_A" });
    expect(r.headers.get("cache-control")).toBe("no-store");
    const c = stripeCalls.at(-1)!;
    expect(c.url).toBe("https://api.stripe.com/v1/checkout/sessions");
    expect(c.form.get("line_items[0][price_data][unit_amount]")).toBe("5000");
    expect(c.form.get("line_items[0][price_data][currency]")).toBe("usd");
    expect(c.form.get("line_items[0][price_data][product_data][name]")).toBe("New roof");
    expect(c.form.get("metadata[campaignId]")).toBe(campaign);
    expect(c.form.get("success_url")).toBe(`${ORIGIN}/donate/al-noor?status=thanks`); // fixed by us: no redirect to caller-chosen URLs
    expect(c.headers.get("idempotency-key")).toMatch(/^[0-9a-f-]{36}$/);
    expect(await ledger()).toEqual([]);
  });
  it("validates the amount (whole cents, $1 to $50,000) and refuses unknown fields", async () => {
    const before = stripeCalls.length;
    for (const amountCents of [0, 99, 5_000_001, 12.5, "50", null]) expect((await donate({ amountCents })).status).toBe(400);
    expect((await donate({ amountCents: 500, successUrl: "https://evil.example" })).status).toBe(400);
    expect((await donate({})).status).toBe(400);
    expect(stripeCalls).toHaveLength(before);
  });
  it("404 for an unknown, inactive or another masjid's campaign; the same for a malformed id", async () => {
    const before = stripeCalls.length;
    const other = (await admin.query("insert into organizations (name) values ('Other') returning id")).rows[0].id;
    const foreign = (await admin.query("insert into campaigns (org_id,name) values ($1,'Theirs') returning id", [other])).rows[0].id;
    const off = (await admin.query("insert into campaigns (org_id,name,active) values ($1,'Closed',false) returning id", [org])).rows[0].id;
    for (const cid of ["00000000-0000-4000-8000-000000000000", foreign, off, "not-a-uuid"]) expect((await donate({ amountCents: 500 }, cid)).status).toBe(404);
    expect(stripeCalls).toHaveLength(before);
  });
  it("a Stripe outage is a calm 502 that leaks nothing", async () => {
    stripeReply = () => new Response(JSON.stringify({ error: { message: `bad key ${SK}` } }), { status: 401 });
    const r = await donate({ amountCents: 500 });
    expect(r.status).toBe(502);
    expect(JSON.stringify(await r.json())).not.toContain("sk_");
    stripeReply = () => new Response(JSON.stringify({ id: "cs_test_A", url: "https://checkout.stripe.com/c/pay/cs_test_A" }), { status: 200 });
  });
  it("the public campaign list tells the page the currency and whether online giving is on", async () => {
    const on = await (await app.request("/v1/public/masjids/al-noor/campaigns")).json() as any;
    expect(on).toMatchObject({ currency: "USD", online: true });
    const off = await (await bare.request("/v1/public/masjids/al-noor/campaigns")).json() as any;
    expect(off).toMatchObject({ currency: "USD", online: false });
    expect(off.campaigns.length).toBeGreaterThan(0);
  });
  it("without Stripe configured: donate is 503, the webhook does not exist", async () => {
    expect((await donate({ amountCents: 500 }, campaign, bare)).status).toBe(503);
    expect((await deliver(paid(), undefined, bare)).status).toBe(404);
  });
});

describe("the signed webhook records money", () => {
  it("a paid checkout becomes one card gift with the next receipt, and moves the public progress bar", async () => {
    const r = await deliver(paid());
    expect(r.status).toBe(200);
    const rows = await ledger();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ amount_cents: 5000, method: "card", donor_email: "donor@example.com", donor_name: "Sara", fund: "construction", external_ref: "cs_test_A", campaign_id: campaign });
    expect(rows[0].receipt_no).toMatch(/^\d{4}-000001$/);
    expect(await progress()).toBe(5000);
    expect((await admin.query("select actor_id, action from audit_log where org_id=$1 and action='donation.online'", [org])).rows).toEqual([{ actor_id: null, action: "donation.online" }]);
  });
  it("the same event again, and a different event for the same checkout, never double count", async () => {
    const e = paid({}, "evt_dup");
    expect((await deliver(e)).status).toBe(200);
    expect((await deliver(e)).status).toBe(200);   // processor retry
    expect((await deliver(paid({}, "evt_other"))).status).toBe(200);  // e.g. async_payment_succeeded after completed
    expect(await ledger()).toHaveLength(1);
    expect(await progress()).toBe(5000);
  });
  it("concurrent deliveries record once and leave no receipt-number gap", async () => {
    const rs = await Promise.all([1, 2, 3, 4, 5].map(() => deliver(paid({ id: "cs_race", amount_total: 700 }, "evt_race" + Math.random()))));
    expect(rs.every((r) => r.status === 200)).toBe(true);
    const rows = await ledger();
    expect(rows.map((r) => r.receipt_no)).toEqual([...new Set(rows.map((r) => r.receipt_no))].sort());
    expect(rows.filter((r) => r.external_ref === "cs_race")).toHaveLength(1);
    expect(rows.map((r) => Number(r.receipt_no.slice(5)))).toEqual(rows.map((_, i) => i + 1));
  });
  it("the database itself is race-safe: 12 parallel recordings of one checkout yield one row, one receipt, no error", async () => {
    const calls = Array.from({ length: 12 }, () => recordOnlineDonation(pool, { campaignId: campaign, amountCents: 111, currency: "USD", ref: "cs_db_race" }));
    const receipts = await Promise.all(calls);
    expect(new Set(receipts).size).toBe(1);
    expect((await ledger()).filter((r) => r.external_ref === "cs_db_race")).toHaveLength(1);
    const refunds = await Promise.all(Array.from({ length: 12 }, () => recordOnlineRefund(pool, { campaignId: campaign, chargeId: "ch_db_race", totalRefundedCents: 50, currency: "USD" })));
    expect(refunds.reduce((a, b) => a + b, 0)).toBe(50);
  });
  it("forged, tampered, stale and unsigned deliveries are 400 and record nothing", async () => {
    const before = (await ledger()).length;
    const raw = paid({ id: "cs_forged" });
    const ts = Math.floor(Date.now() / 1000);
    expect((await deliver(raw, signStripeWebhook("whsec_WRONGSECRET1234567", raw, ts))).status).toBe(400);
    expect((await deliver(raw.replace("5000", "9999999"), signStripeWebhook(WH, raw, ts))).status).toBe(400);
    expect((await deliver(raw, signStripeWebhook(WH, raw, ts - 3600))).status).toBe(400);
    expect((await deliver(raw, "")).status).toBe(400);
    expect((await app.request("/v1/webhooks/stripe", { method: "POST", body: raw })).status).toBe(400);
    expect(await ledger()).toHaveLength(before);
  });
  it("a forged delivery does not even claim the event id (a real one with that id still works)", async () => {
    const raw = paid({ id: "cs_claim", amount_total: 1200 }, "evt_claim");
    expect((await deliver(raw, signStripeWebhook("whsec_WRONGSECRET1234567", raw, Math.floor(Date.now() / 1000)))).status).toBe(400);
    expect((await deliver(raw)).status).toBe(200);
    expect((await ledger()).some((r) => r.external_ref === "cs_claim")).toBe(true);
  });
  it("unrelated, unpaid, failed or unknown-campaign events are acknowledged and ignored", async () => {
    const before = (await ledger()).length;
    expect((await deliver(event("customer.created", {}))).status).toBe(200);
    expect((await deliver(paid({ payment_status: "unpaid", id: "cs_u" }))).status).toBe(200);
    expect((await deliver(event("checkout.session.expired", { id: "cs_e", amount_total: 500, currency: "usd", metadata: { kind: "donation", campaignId: campaign } }))).status).toBe(200);
    expect((await deliver(paid({ id: "cs_membership", metadata: { kind: "membership", campaignId: campaign } }))).status).toBe(200);
    expect((await deliver(paid({ id: "cs_nometa", metadata: {} }))).status).toBe(200);
    expect((await deliver(paid({ id: "cs_baduuid", metadata: { kind: "donation", campaignId: "x'; drop table donations;--" } }))).status).toBe(200);
    expect(await ledger()).toHaveLength(before);
  });
  it("a gift for a campaign that was deleted is a retryable 500 (never silently lost), and recovers once it exists", async () => {
    const ghost = "11111111-1111-4111-8111-111111111111";
    const raw = paid({ id: "cs_ghost", metadata: { kind: "donation", campaignId: ghost } }, "evt_ghost");
    expect((await deliver(raw)).status).toBe(500);
    await admin.query("insert into campaigns (id,org_id,name) values ($1,$2,'Restored')", [ghost, org]);
    expect((await deliver(raw)).status).toBe(200); // the claim was released, so the retry is processed
    expect((await ledger()).some((r) => r.external_ref === "cs_ghost")).toBe(true);
  });
  it("odd donor data never blocks a paid gift: bad email dropped, long name cut", async () => {
    expect((await deliver(paid({ id: "cs_odd", amount_total: 300, customer_details: { email: "not an email", name: "x".repeat(500) } }))).status).toBe(200);
    const row = (await ledger()).find((r) => r.external_ref === "cs_odd")!;
    expect(row.donor_email).toBeNull();
    expect(row.donor_name).toHaveLength(200);
  });
});

describe("refunds", () => {
  const charge = (total: number, o: Record<string, unknown> = {}) => event("charge.refunded", { id: "ch_1", amount_refunded: total, currency: "usd", metadata: { kind: "donation", campaignId: campaign }, ...o });
  it("a partial refund is a negative row; a later, larger running total adds only the difference; replays add nothing", async () => {
    const base = await progress();
    expect((await deliver(charge(1000))).status).toBe(200);
    expect(await progress()).toBe(base - 1000);
    expect((await deliver(charge(1000))).status).toBe(200);
    expect(await progress()).toBe(base - 1000);
    expect((await deliver(charge(2500))).status).toBe(200);
    expect(await progress()).toBe(base - 2500);
    expect((await deliver(charge(1000))).status).toBe(200);   // an out-of-order older notice must not refund again
    expect(await progress()).toBe(base - 2500);
    const refunds = (await ledger()).filter((r) => r.amount_cents < 0 && String(r.external_ref).startsWith("refund:ch_1:"));
    expect(refunds.map((r) => r.amount_cents)).toEqual([-1000, -1500]);
    expect(refunds.every((r) => r.method === "card")).toBe(true);
  });
  it("a refund of another product's charge is ignored", async () => {
    const before = (await ledger()).length;
    expect((await deliver(charge(500, { id: "ch_other", metadata: { kind: "membership", campaignId: campaign } }))).status).toBe(200);
    expect(await ledger()).toHaveLength(before);
  });
});
