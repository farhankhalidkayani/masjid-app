import { createHmac, timingSafeEqual } from "node:crypto";
import { WebhookError, WebhookIgnored, type CheckoutInput, type PaymentEvent, type PaymentProvider } from "./types.ts";

// Stripe over its REST API (https://docs.stripe.com/api/checkout/sessions/create) and the documented webhook signature
// (https://docs.stripe.com/webhooks#verify-manually). No SDK: one POST, one HMAC.

export interface StripeConfig {
  /** sk_test_... / sk_live_... or a restricted key (rk_...) allowed to write Checkout Sessions. */
  secretKey: string;
  /** whsec_... from the webhook endpoint in the Stripe dashboard. */
  webhookSecret: string;
  fetch?: typeof fetch;
  now?: () => number;
  baseUrl?: string;
  timeoutMs?: number;
}

const TOLERANCE_SECS = 300;
const obj = (x: unknown): Record<string, unknown> => (typeof x === "object" && x !== null && !Array.isArray(x) ? (x as Record<string, unknown>) : {});
const text = (x: unknown) => (typeof x === "string" ? x : undefined);

/** The header Stripe sends: tests and local tools use this to produce an authentic delivery. */
export const signStripeWebhook = (secret: string, rawBody: string, timestamp: number) =>
  `t=${timestamp},v1=${createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest("hex")}`;

export function createStripeProvider(cfg: StripeConfig): PaymentProvider {
  if (!/^(sk|rk)_(test|live)_[A-Za-z0-9]{8,}$/.test(cfg.secretKey)) throw new Error("Stripe secret key must look like sk_test_... or sk_live_...");
  if (!/^whsec_[A-Za-z0-9+/=_-]{8,}$/.test(cfg.webhookSecret)) throw new Error("Stripe webhook secret must look like whsec_...");
  const doFetch = cfg.fetch ?? fetch;
  const now = cfg.now ?? (() => Date.now());
  const base = cfg.baseUrl ?? "https://api.stripe.com";
  const redact = (s: string) => s.split(cfg.secretKey).join("[key]").split(cfg.webhookSecret).join("[secret]");

  return {
    name: "stripe",

    async createCheckout(input: CheckoutInput) {
      if (!Number.isInteger(input.amountCents) || input.amountCents <= 0) throw new Error("amount must be a positive whole number of cents");
      if (!/^[A-Za-z]{3}$/.test(input.currency)) throw new Error("currency must be a 3-letter code");
      const f = new URLSearchParams();
      f.set("mode", "payment");
      f.set("success_url", input.successUrl);
      f.set("cancel_url", input.cancelUrl);
      f.set("line_items[0][quantity]", "1");
      f.set("line_items[0][price_data][currency]", input.currency.toLowerCase());
      f.set("line_items[0][price_data][unit_amount]", String(input.amountCents));
      f.set("line_items[0][price_data][product_data][name]", input.description.slice(0, 250));
      // Metadata goes on the session (checkout events) and on the payment, so charge events (refunds) carry it too.
      for (const [k, v] of Object.entries(input.metadata)) { f.set(`metadata[${k}]`, v); f.set(`payment_intent_data[metadata][${k}]`, v); }
      let res: Response;
      try {
        res = await doFetch(`${base}/v1/checkout/sessions`, {
          method: "POST",
          headers: { authorization: `Bearer ${cfg.secretKey}`, "content-type": "application/x-www-form-urlencoded", "idempotency-key": input.idempotencyKey },
          body: f.toString(),
          signal: AbortSignal.timeout(cfg.timeoutMs ?? 15_000),
        });
      } catch (e) {
        throw new Error((e as Error)?.name === "TimeoutError" ? "Stripe request timed out" : "Stripe request failed (network)");
      }
      const j = obj(await res.json().catch(() => ({})));
      if (!res.ok) throw new Error(`Stripe rejected the checkout (${res.status})${text(obj(j.error).message) ? `: ${redact(text(obj(j.error).message)!.slice(0, 200))}` : ""}`);
      const id = text(j.id), url = text(j.url);
      if (!id || !url || !url.startsWith("https://")) throw new Error("Stripe returned an unexpected checkout response");
      return { id, url };
    },

    parseWebhook(rawBody: string, headers: Record<string, string | undefined>): PaymentEvent {
      const header = headers["stripe-signature"] ?? "";
      let ts = NaN; const sigs: string[] = [];
      for (const part of header.split(",")) {
        const [k, v] = [part.slice(0, part.indexOf("=")).trim(), part.slice(part.indexOf("=") + 1).trim()];
        if (k === "t" && /^\d{1,12}$/.test(v)) ts = Number(v);
        else if (k === "v1" && /^[0-9a-f]{64}$/.test(v)) sigs.push(v);
      }
      if (!Number.isFinite(ts) || !sigs.length) throw new WebhookError("missing or malformed signature");
      if (Math.abs(now() / 1000 - ts) > TOLERANCE_SECS) throw new WebhookError("timestamp outside the tolerance window (possible replay)");
      const expected = createHmac("sha256", cfg.webhookSecret).update(`${ts}.${rawBody}`).digest();
      if (!sigs.some((s) => timingSafeEqual(Buffer.from(s, "hex"), expected))) throw new WebhookError("bad signature"); // Stripe sends several v1 values while a secret is being rolled

      let parsed: unknown;
      try { parsed = JSON.parse(rawBody); } catch { throw new WebhookError("body is not JSON"); }
      const ev = obj(parsed), o = obj(obj(ev.data).object), id = text(ev.id), type = text(ev.type);
      if (!id || !type) throw new WebhookError("unexpected event shape");
      const meta: Record<string, string> = {};
      for (const [k, v] of Object.entries(obj(o.metadata))) if (typeof v === "string") meta[k] = v;
      const at = new Date((typeof ev.created === "number" ? ev.created : ts) * 1000);
      const cur = (text(o.currency) ?? "usd").toUpperCase();
      const done = (t: PaymentEvent["type"], checkoutId: string, amountCents: unknown): PaymentEvent => {
        if (typeof amountCents !== "number" || !Number.isInteger(amountCents) || amountCents < 0) throw new WebhookError("unexpected event shape");
        const d = obj(o.customer_details);
        const email = text(d.email) ?? text(o.customer_email), name = text(d.name);
        return { id: id!, type: t, checkoutId, amountCents, currency: cur, metadata: meta, occurredAt: at, ...(email && { customerEmail: email }), ...(name && { customerName: name }) };
      };
      switch (type) {
        case "checkout.session.completed":
        case "checkout.session.async_payment_succeeded":
          if (text(o.payment_status) !== "paid") throw new WebhookIgnored("payment not settled yet (a later event will say)");
          return done("checkout.completed", text(o.id) ?? "", o.amount_total);
        case "checkout.session.async_payment_failed":
        case "checkout.session.expired":
          return done("checkout.failed", text(o.id) ?? "", o.amount_total);
        case "charge.refunded": // amount_refunded is the charge's running total; the recorder takes only the new part
          return done("refund.created", text(o.id) ?? "", o.amount_refunded);
        default:
          throw new WebhookIgnored(`event type ${type.slice(0, 60)} is not used`);
      }
    },
  };
}
