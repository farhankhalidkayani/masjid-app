import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createStripeProvider, processWebhook, signStripeWebhook, WebhookError, WebhookIgnored, type EventStore } from "../src/index.ts";

const SK = "sk_test_ABCDEFGH12345678", WH = "whsec_TESTSECRET1234567890", NOW = 1_800_000_000_000;
let server: ReturnType<typeof createServer>, baseUrl: string;
let seen: { headers: IncomingMessage["headers"]; url: string; form: URLSearchParams }[] = [];
let reply: { status: number; body: unknown; delayMs?: number } = { status: 200, body: {} };
beforeAll(async () => {
  server = createServer((req, res) => {
    let raw = ""; req.on("data", (c) => (raw += c));
    req.on("end", () => { seen.push({ headers: req.headers, url: req.url!, form: new URLSearchParams(raw) }); setTimeout(() => { res.writeHead(reply.status, { "content-type": "application/json" }); res.end(typeof reply.body === "string" ? reply.body : JSON.stringify(reply.body)); }, reply.delayMs ?? 0); });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise((r) => server.close(r)));
const mk = (o: Record<string, unknown> = {}) => createStripeProvider({ secretKey: SK, webhookSecret: WH, baseUrl, now: () => NOW, ...o });
const input = { orgId: "o", amountCents: 2550, currency: "USD", description: "New roof", successUrl: "https://app.test/ok", cancelUrl: "https://app.test/no", metadata: { kind: "donation", campaignId: "c1" }, idempotencyKey: "idem-1" };

describe("Stripe checkout over real HTTP", () => {
  it("creates a Checkout Session with the documented form fields, bearer key and idempotency key", async () => {
    seen = []; reply = { status: 200, body: { id: "cs_test_1", url: "https://checkout.stripe.com/c/pay/cs_test_1" } };
    expect(await mk().createCheckout(input)).toEqual({ id: "cs_test_1", url: "https://checkout.stripe.com/c/pay/cs_test_1" });
    const r = seen[0]!;
    expect(r.url).toBe("/v1/checkout/sessions");
    expect(r.headers.authorization).toBe(`Bearer ${SK}`);
    expect(r.headers["idempotency-key"]).toBe("idem-1");
    expect(r.headers["content-type"]).toBe("application/x-www-form-urlencoded");
    const f = Object.fromEntries(r.form);
    expect(f).toMatchObject({
      mode: "payment", success_url: "https://app.test/ok", cancel_url: "https://app.test/no", "line_items[0][quantity]": "1",
      "line_items[0][price_data][currency]": "usd", "line_items[0][price_data][unit_amount]": "2550", "line_items[0][price_data][product_data][name]": "New roof",
      "metadata[kind]": "donation", "metadata[campaignId]": "c1", "payment_intent_data[metadata][kind]": "donation", "payment_intent_data[metadata][campaignId]": "c1",
    });
  });
  it("sends Arabic names and form-special characters intact", async () => {
    seen = []; reply = { status: 200, body: { id: "cs_2", url: "https://checkout.stripe.com/x" } };
    await mk().createCheckout({ ...input, description: "حملة & الجدار = 100%" });
    expect(seen[0]!.form.get("line_items[0][price_data][product_data][name]")).toBe("حملة & الجدار = 100%");
  });
  it("refuses bad amounts and currencies before any request", async () => {
    seen = [];
    for (const amountCents of [0, -5, 1.5, NaN]) await expect(mk().createCheckout({ ...input, amountCents })).rejects.toThrow(/amount/);
    await expect(mk().createCheckout({ ...input, currency: "DOLLARS" })).rejects.toThrow(/currency/);
    expect(seen).toHaveLength(0);
  });
  it("errors carry Stripe's reason and the status, never a key", async () => {
    reply = { status: 400, body: { error: { message: `Invalid key ${SK} and ${WH}` } } };
    const e = await mk().createCheckout(input).catch((x) => x);
    expect(e.message).toContain("(400)");
    expect(e.message).not.toContain(SK); expect(e.message).not.toContain(WH);
    reply = { status: 500, body: "<html>" };
    await expect(mk().createCheckout(input)).rejects.toThrow(/\(500\)/);
  });
  it("rejects a response without an https checkout url, and survives timeouts and a dead network", async () => {
    reply = { status: 200, body: { id: "cs", url: "http://evil.example/x" } };
    await expect(mk().createCheckout(input)).rejects.toThrow(/unexpected/);
    reply = { status: 200, body: {} };
    await expect(mk().createCheckout(input)).rejects.toThrow(/unexpected/);
    reply = { status: 200, body: { id: "cs", url: "https://x" }, delayMs: 300 };
    await expect(mk({ timeoutMs: 50 }).createCheckout(input)).rejects.toThrow(/timed out/);
    await expect(mk({ baseUrl: "http://127.0.0.1:1" }).createCheckout(input)).rejects.toThrow(/network/);
  });
  it("bad configuration fails at startup", () => {
    expect(() => createStripeProvider({ secretKey: "nope", webhookSecret: WH })).toThrow(/sk_/);
    expect(() => createStripeProvider({ secretKey: SK, webhookSecret: "nope" })).toThrow(/whsec_/);
  });
});

const completed = (o: Record<string, unknown> = {}) => JSON.stringify({ id: "evt_1", type: "checkout.session.completed", created: NOW / 1000, data: { object: {
  id: "cs_test_1", object: "checkout.session", amount_total: 2550, currency: "usd", payment_status: "paid", metadata: { kind: "donation", campaignId: "c1" },
  customer_details: { email: "Donor@Example.com", name: "Sara Ali" }, ...o } } });
const hdr = (body: string, ts = NOW / 1000, secret = WH) => ({ "stripe-signature": signStripeWebhook(secret, body, ts) });

describe("Stripe webhook verification and mapping", () => {
  it("maps a paid checkout to a completed event with the donor's details", () => {
    const b = completed();
    expect(mk().parseWebhook(b, hdr(b))).toEqual({ id: "evt_1", type: "checkout.completed", checkoutId: "cs_test_1", amountCents: 2550, currency: "USD", metadata: { kind: "donation", campaignId: "c1" }, occurredAt: new Date(NOW), customerEmail: "Donor@Example.com", customerName: "Sara Ali" });
  });
  it("rejects a forged, tampered or wrongly-signed body, and a replayed old one", () => {
    const b = completed();
    expect(() => mk().parseWebhook(b, hdr(b, NOW / 1000, "whsec_OTHERSECRET1234567"))).toThrow(WebhookError);
    expect(() => mk().parseWebhook(b.replace("2550", "9999"), hdr(b))).toThrow(/bad signature/);
    expect(() => mk().parseWebhook(b, hdr(b, NOW / 1000 - 301))).toThrow(/replay/);
    expect(() => mk().parseWebhook(b, hdr(b, NOW / 1000 + 301))).toThrow(/replay/);
    expect(() => mk().parseWebhook(b, hdr(b, NOW / 1000 - 299))).not.toThrow();
    for (const h of [undefined, "", "garbage", "t=abc,v1=00", `t=${NOW / 1000}`, `v1=${"0".repeat(64)}`]) expect(() => mk().parseWebhook(b, { "stripe-signature": h })).toThrow(WebhookError);
  });
  it("accepts any one valid v1 among several (Stripe sends two while a secret is being rolled) and ignores v0", () => {
    const b = completed(), good = signStripeWebhook(WH, b, NOW / 1000);
    const sig = (extra: string) => ({ "stripe-signature": `${good.replace(/v1=.*/, "")}v1=${"0".repeat(64)},${good.split(",")[1]},v0=ff${extra}` });
    expect(mk().parseWebhook(b, sig("")).id).toBe("evt_1");
    expect(() => mk().parseWebhook(b, { "stripe-signature": `t=${NOW / 1000},v1=${"0".repeat(64)},v0=${good.split("v1=")[1]}` })).toThrow(/bad signature/);
  });
  it("an authentic but unpaid, async or unrelated event is ignored (not an error)", () => {
    const unpaid = completed({ payment_status: "unpaid" });
    expect(() => mk().parseWebhook(unpaid, hdr(unpaid))).toThrow(WebhookIgnored);
    const other = JSON.stringify({ id: "evt_9", type: "customer.created", created: 1, data: { object: {} } });
    expect(() => mk().parseWebhook(other, hdr(other))).toThrow(WebhookIgnored);
  });
  it("failed, expired and refunded events map to the right types", () => {
    const mkEv = (type: string, object: unknown) => { const b = JSON.stringify({ id: "evt_x", type, created: 1, data: { object } }); return mk().parseWebhook(b, hdr(b)); };
    expect(mkEv("checkout.session.expired", { id: "cs_1", amount_total: 500, currency: "usd", metadata: {} }).type).toBe("checkout.failed");
    expect(mkEv("checkout.session.async_payment_failed", { id: "cs_1", amount_total: 500, currency: "usd", metadata: {} }).type).toBe("checkout.failed");
    expect(mkEv("checkout.session.async_payment_succeeded", { id: "cs_1", payment_status: "paid", amount_total: 500, currency: "eur", metadata: {} })).toMatchObject({ type: "checkout.completed", currency: "EUR" });
    expect(mkEv("charge.refunded", { id: "ch_1", amount_refunded: 700, currency: "usd", metadata: { campaignId: "c1" } })).toMatchObject({ type: "refund.created", checkoutId: "ch_1", amountCents: 700 });
  });
  it("authentic but malformed payloads are errors, not crashes", () => {
    for (const b of ["not json", "[]", "null", JSON.stringify({ id: 5, type: "x" }), JSON.stringify({ id: "e", type: "checkout.session.completed", data: { object: { payment_status: "paid", amount_total: "12" } } })])
      expect(() => mk().parseWebhook(b, hdr(b))).toThrow(WebhookError);
  });
  it("processWebhook answers 200 for ignored events without claiming or handling them, and 400 for forgeries", async () => {
    const claims: string[] = []; const store: EventStore = { claim: async (_p, id) => (claims.push(id), true), release: async () => {} };
    let handled = 0; const deps = { provider: mk(), store };
    const other = JSON.stringify({ id: "evt_9", type: "customer.created", created: 1, data: { object: {} } });
    expect(await processWebhook(deps, other, hdr(other), async () => void handled++)).toEqual({ status: 200, processed: false });
    expect(await processWebhook(deps, other, { "stripe-signature": "t=1,v1=" + "0".repeat(64) }, async () => void handled++)).toEqual({ status: 400 });
    expect(claims).toEqual([]); expect(handled).toBe(0);
  });
});
