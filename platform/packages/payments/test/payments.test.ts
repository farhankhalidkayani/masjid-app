import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb } from "@platform/db";
import { createFakeProvider, pgEventStore, processWebhook, signFakeWebhook, WebhookError, type EventStore, type PaymentEvent } from "../src/index.ts";

const SECRET = "whsec_test_secret";
const NOW = 1_700_000_000_000;
const provider = createFakeProvider({ secret: SECRET, now: () => NOW });
const ts = Math.floor(NOW / 1000);
const body = (o: object = {}) => JSON.stringify({ id: "evt_1", type: "checkout.completed", checkoutId: "chk_1", amountCents: 5000, currency: "USD", metadata: { memberId: "m1" }, ...o });
const signed = (raw: string, t = ts, secret = SECRET) => ({ "x-signature": signFakeWebhook(secret, raw, t) });

const memoryStore = (): EventStore & { seen: Set<string> } => {
  const seen = new Set<string>();
  return { seen, claim: async (p, id) => { const k = `${p}:${id}`; if (seen.has(k)) return false; seen.add(k); return true; }, release: async (p, id) => void seen.delete(`${p}:${id}`) };
};

describe("webhook signature verification", () => {
  it("accepts an authentic delivery and maps it to an event", () => {
    const raw = body();
    expect(provider.parseWebhook(raw, signed(raw))).toMatchObject({ id: "evt_1", type: "checkout.completed", amountCents: 5000, metadata: { memberId: "m1" } });
  });
  it("rejects a wrong secret, a tampered body and a tampered signature", () => {
    const raw = body();
    expect(() => provider.parseWebhook(raw, signed(raw, ts, "other-secret"))).toThrow(WebhookError);
    expect(() => provider.parseWebhook(body({ amountCents: 1 }), signed(raw))).toThrow(/bad signature/);
    const h = signed(raw); h["x-signature"] = h["x-signature"].slice(0, -1) + (h["x-signature"].endsWith("0") ? "1" : "0");
    expect(() => provider.parseWebhook(raw, h)).toThrow(/bad signature/);
  });
  it("rejects replays: timestamps too old or too far in the future", () => {
    const raw = body();
    expect(() => provider.parseWebhook(raw, signed(raw, ts - 301))).toThrow(/replay/);
    expect(() => provider.parseWebhook(raw, signed(raw, ts + 301))).toThrow(/replay/);
    expect(provider.parseWebhook(raw, signed(raw, ts - 299)).id).toBe("evt_1");
  });
  it("rejects missing or malformed signature headers", () => {
    const raw = body();
    for (const h of [{}, { "x-signature": "" }, { "x-signature": "garbage" }, { "x-signature": `t=${ts}` }, { "x-signature": `t=${ts},v1=zz` }, { "x-signature": `t=abc,v1=${"0".repeat(64)}` }, { "x-signature": `t=${ts},v1=${"0".repeat(63)}` }]) expect(() => provider.parseWebhook(raw, h as never)).toThrow(WebhookError);
  });
  it("rejects authentic signatures over unexpected content", () => {
    for (const raw of ["not json", JSON.stringify({ id: 5 }), body({ type: "card.stolen" }), body({ amountCents: 1.5 }), JSON.stringify([])]) expect(() => provider.parseWebhook(raw, signed(raw))).toThrow(WebhookError);
  });
  it("the signature covers the timestamp: reusing a signature with another timestamp fails", () => {
    const raw = body();
    const sig = signed(raw)["x-signature"].split(",v1=")[1];
    expect(() => provider.parseWebhook(raw, { "x-signature": `t=${ts - 10},v1=${sig}` })).toThrow(/bad signature/);
  });
});

describe("checkout", () => {
  const input = { orgId: "o", amountCents: 5000, currency: "USD", description: "Membership", successUrl: "https://a/ok", cancelUrl: "https://a/no", metadata: { memberId: "m1" }, idempotencyKey: "k1" };
  it("the same idempotency key returns the same checkout (a double click is one charge)", async () => {
    const a = await provider.createCheckout(input), b = await provider.createCheckout(input);
    expect(b).toEqual(a);
    expect(provider.checkouts.size).toBe(1);
    expect((await provider.createCheckout({ ...input, idempotencyKey: "k2" })).id).not.toBe(a.id);
  });
  it("refuses zero, negative and fractional amounts", async () => {
    for (const amountCents of [0, -5, 1.5, NaN]) await expect(provider.createCheckout({ ...input, amountCents })).rejects.toThrow(/positive whole number/);
  });
});

describe("the webhook receiver", () => {
  it("processes a verified event exactly once and answers 200 to repeats", async () => {
    const store = memoryStore(), seen: PaymentEvent[] = [], raw = body();
    const deps = { provider, store };
    expect(await processWebhook(deps, raw, signed(raw), async (e) => void seen.push(e))).toEqual({ status: 200, processed: true });
    expect(await processWebhook(deps, raw, signed(raw), async (e) => void seen.push(e))).toEqual({ status: 200, processed: false });
    expect(seen).toHaveLength(1);
  });
  it("an unauthentic request is refused (400) and never claims anything or runs the handler", async () => {
    const store = memoryStore(); let ran = false;
    const raw = body();
    expect(await processWebhook({ provider, store }, raw, signed(raw, ts, "wrong"), async () => void (ran = true))).toEqual({ status: 400 });
    expect(await processWebhook({ provider, store }, raw, {}, async () => void (ran = true))).toEqual({ status: 400 });
    expect([ran, store.seen.size]).toEqual([false, 0]);
  });
  it("when the handler fails the claim is released and the answer is 500, so the provider's retry succeeds", async () => {
    const store = memoryStore(), raw = body();
    let attempts = 0;
    const handler = async () => { if (++attempts === 1) throw new Error("database down"); };
    expect(await processWebhook({ provider, store }, raw, signed(raw), handler)).toEqual({ status: 500 });
    expect(store.seen.size).toBe(0);
    expect(await processWebhook({ provider, store }, raw, signed(raw), handler)).toEqual({ status: 200, processed: true });
    expect(attempts).toBe(2);
  });
  it("simultaneous deliveries of the same event are handled once", async () => {
    const store = memoryStore(), raw = body();
    let runs = 0;
    const results = await Promise.all(Array.from({ length: 8 }, () => processWebhook({ provider, store }, raw, signed(raw), async () => { await new Promise((r) => setTimeout(r, 5)); runs++; })));
    expect(runs).toBe(1);
    expect(results.filter((r) => r.status === 200 && r.processed)).toHaveLength(1);
    expect(results.every((r) => r.status === 200)).toBe(true);
  });
  it("different events are independent; a release failure does not mask the 500", async () => {
    const store = memoryStore();
    const a = body({ id: "evt_a" }), b = body({ id: "evt_b" });
    expect((await processWebhook({ provider, store }, a, signed(a), async () => {})).status).toBe(200);
    expect(await processWebhook({ provider, store }, b, signed(b), async () => {})).toEqual({ status: 200, processed: true });
    const flaky: EventStore = { claim: async () => true, release: async () => { throw new Error("release failed"); } };
    expect((await processWebhook({ provider, store: flaky }, a, signed(a), async () => { throw new Error("x"); })).status).toBe(500);
  });
});

describe("the Postgres event store", () => {
  let pool: Awaited<ReturnType<typeof createTestDb>>["pool"], close: () => Promise<void>;
  beforeAll(async () => { ({ pool, close } = await createTestDb("platform_test_payments")); });
  afterAll(() => close());

  it("claims once per (provider, event); releasing allows a retry; providers are separate", async () => {
    const s = pgEventStore(pool);
    expect(await s.claim("fake", "evt_1")).toBe(true);
    expect(await s.claim("fake", "evt_1")).toBe(false);
    expect(await s.claim("other", "evt_1")).toBe(true);
    await s.release("fake", "evt_1");
    expect(await s.claim("fake", "evt_1")).toBe(true);
  });
  it("concurrent claims of one event: exactly one wins", async () => {
    const s = pgEventStore(pool);
    const wins = await Promise.all(Array.from({ length: 12 }, () => s.claim("fake", "evt_race")));
    expect(wins.filter(Boolean)).toHaveLength(1);
  });
  it("the table cannot be read or written directly by the app role", async () => {
    for (const sql of ["select * from webhook_events", "insert into webhook_events (provider, event_id) values ('x','y')", "delete from webhook_events"]) await expect(pool.query(sql)).rejects.toMatchObject({ code: "42501" });
  });
  it("end to end with a real provider verification, a real store and a failing-then-working handler", async () => {
    const store = pgEventStore(pool), raw = body({ id: "evt_e2e" });
    let n = 0;
    const handler = async () => { if (++n === 1) throw new Error("transient"); };
    expect((await processWebhook({ provider, store }, raw, signed(raw), handler)).status).toBe(500);
    expect(await processWebhook({ provider, store }, raw, signed(raw), handler)).toEqual({ status: 200, processed: true });
    expect(await processWebhook({ provider, store }, raw, signed(raw), handler)).toEqual({ status: 200, processed: false });
    expect(n).toBe(2);
  });
});
