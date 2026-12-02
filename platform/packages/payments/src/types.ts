// Shared by the provider adapters and the receiver (kept apart so adapters never import the index: no import cycle).

export interface CheckoutInput {
  orgId: string;
  amountCents: number;
  currency: string;
  description: string;
  successUrl: string;
  cancelUrl: string;
  /** Echoed back on the webhook so the payment can be matched to a donation, membership or fee. */
  metadata: Record<string, string>;
  /** Same key = same checkout: a double click or a retry must not create two charges. */
  idempotencyKey: string;
}

export type PaymentEventType = "checkout.completed" | "checkout.failed" | "refund.created";
export interface PaymentEvent {
  id: string;
  type: PaymentEventType;
  checkoutId: string;
  amountCents: number;
  currency: string;
  metadata: Record<string, string>;
  occurredAt: Date;
  /** From the processor, when it collected them at checkout. */
  customerEmail?: string;
  customerName?: string;
}

export interface PaymentProvider {
  readonly name: string;
  createCheckout(input: CheckoutInput): Promise<{ id: string; url: string }>;
  /** Verifies the signature of a webhook delivery and returns the event. Throws WebhookError when it is not authentic. */
  parseWebhook(rawBody: string, headers: Record<string, string | undefined>): PaymentEvent;
}

export class WebhookError extends Error {}
/** An authentic delivery of an event type we do not act on: answered 200 so the processor stops retrying it. */
export class WebhookIgnored extends WebhookError {}
