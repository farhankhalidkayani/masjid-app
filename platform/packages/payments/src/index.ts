import { createHmac, timingSafeEqual } from "node:crypto";
import type { Pool } from "pg";
import { WebhookError, WebhookIgnored, type CheckoutInput, type PaymentEvent, type PaymentEventType, type PaymentProvider } from "./types.ts";

export * from "./types.ts";

// The seam between this product and a payment processor. Product code only ever sees these types. A real adapter
// (Stripe Connect, ...) implements `PaymentProvider`; nothing else in the codebase imports a vendor SDK.

/** Settles each event once. `claim` is true the first time an event id is seen; `release` lets a failed delivery be retried. */
export interface EventStore {
  claim(provider: string, eventId: string): Promise<boolean>;
  release(provider: string, eventId: string): Promise<void>;
}

export type WebhookResult = { status: 200; processed: boolean } | { status: 400 } | { status: 500 };

/**
 * The receiver every webhook route uses. Order matters:
 *  1. verify the signature (an unauthenticated request must not touch any state, not even the claim table);
 *  2. claim the event id (duplicate deliveries stop here and still answer 200 so the provider stops retrying);
 *  3. run the handler; if it throws, release the claim and answer 500 so the provider retries later.
 */
export async function processWebhook(
  deps: { provider: PaymentProvider; store: EventStore },
  rawBody: string,
  headers: Record<string, string | undefined>,
  handle: (e: PaymentEvent) => Promise<void>,
): Promise<WebhookResult> {
  let event: PaymentEvent;
  try { event = deps.provider.parseWebhook(rawBody, headers); } catch (e) { return e instanceof WebhookIgnored ? { status: 200, processed: false } : { status: 400 }; }
  if (!(await deps.store.claim(deps.provider.name, event.id))) return { status: 200, processed: false };
  try {
    await handle(event);
    return { status: 200, processed: true };
  } catch {
    await deps.store.release(deps.provider.name, event.id).catch(() => undefined);
    return { status: 500 };
  }
}

/** The Postgres-backed event store (tables and functions in migration 0010). */
export const pgEventStore = (pool: Pool): EventStore => ({
  claim: async (p, id) => (await pool.query("select webhook_claim($1,$2) as ok", [p, id])).rows[0].ok as boolean,
  release: async (p, id) => void (await pool.query("select webhook_release($1,$2)", [p, id])),
});

// ---- A fake provider with the same signature scheme most processors use (timestamp + HMAC-SHA256 of "<ts>.<body>").
// Used by tests, and a reference for what a real adapter's verification must do.

const TOLERANCE_SECS = 300;

export const signFakeWebhook = (secret: string, rawBody: string, timestamp: number) =>
  `t=${timestamp},v1=${createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest("hex")}`;

export function createFakeProvider(o: { secret: string; now?: () => number }): PaymentProvider & { checkouts: Map<string, CheckoutInput & { id: string }> } {
  const now = o.now ?? (() => Date.now());
  const checkouts = new Map<string, CheckoutInput & { id: string }>();
  return {
    name: "fake",
    checkouts,
    async createCheckout(input) {
      if (!Number.isInteger(input.amountCents) || input.amountCents <= 0) throw new Error("amount must be a positive whole number of cents");
      const id = `chk_${[...checkouts.values()].find((c) => c.idempotencyKey === input.idempotencyKey)?.id.slice(4) ?? input.idempotencyKey}`;
      checkouts.set(id, { ...input, id });
      return { id, url: `https://pay.example/checkout/${id}` };
    },
    parseWebhook(rawBody, headers) {
      const sig = headers["x-signature"];
      const m = /^t=(\d{1,12}),v1=([0-9a-f]{64})$/.exec(sig ?? "");
      if (!m) throw new WebhookError("missing or malformed signature");
      const ts = Number(m[1]);
      if (Math.abs(now() / 1000 - ts) > TOLERANCE_SECS) throw new WebhookError("timestamp outside the tolerance window (possible replay)");
      const expected = createHmac("sha256", o.secret).update(`${ts}.${rawBody}`).digest();
      const given = Buffer.from(m[2]!, "hex");
      if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw new WebhookError("bad signature");
      let parsed: unknown;
      try { parsed = JSON.parse(rawBody); } catch { throw new WebhookError("body is not JSON"); }
      const j = (typeof parsed === "object" && parsed !== null ? parsed : {}) as Record<string, unknown>;
      const type = j.type as PaymentEventType;
      if (typeof j.id !== "string" || !["checkout.completed", "checkout.failed", "refund.created"].includes(type) || typeof j.amountCents !== "number" || !Number.isInteger(j.amountCents)) throw new WebhookError("unexpected event shape");
      const metadata = j.metadata && typeof j.metadata === "object" && !Array.isArray(j.metadata) ? (j.metadata as Record<string, string>) : {};
      return { id: j.id, type, checkoutId: String(j.checkoutId ?? ""), amountCents: j.amountCents, currency: String(j.currency ?? "USD"), metadata, occurredAt: new Date(ts * 1000) };
    },
  };
}

export { createStripeProvider, signStripeWebhook, type StripeConfig } from "./stripe.ts";
