import { assertAddress, assertHeaderText } from "./mime.ts";

export interface ResendConfig {
  apiKey: string;
  /** Plain sender address on a domain verified in Resend, e.g. noreply@your-masjid.org */
  from: string;
  /** Injectable for tests. */
  fetch?: typeof fetch;
  timeoutMs?: number;
  baseUrl?: string;
}

/** A failed send. The message never contains the API key or the recipient's address. */
export class ResendError extends Error {
  readonly status: number;
  constructor(status: number, message: string) { super(message); this.name = "ResendError"; this.status = status; }
}

/** Sends through Resend's REST API (https://resend.com/docs/api-reference/emails/send-email). No SDK: one POST. */
export function createResendMailer(cfg: ResendConfig) {
  if (!/^re_[A-Za-z0-9_]{8,}$/.test(cfg.apiKey)) throw new Error("Resend API key must look like re_...");
  const from = assertAddress(cfg.from);
  const doFetch = cfg.fetch ?? fetch;
  const url = (cfg.baseUrl ?? "https://api.resend.com") + "/emails";
  return {
    async send(m: { to: string; subject: string; text: string }): Promise<void> {
      const body = JSON.stringify({ from, to: [assertAddress(m.to)], subject: assertHeaderText(m.subject), text: m.text });
      let res: Response;
      try {
        res = await doFetch(url, {
          method: "POST",
          headers: { authorization: `Bearer ${cfg.apiKey}`, "content-type": "application/json" },
          body,
          signal: AbortSignal.timeout(cfg.timeoutMs ?? 10_000),
        });
      } catch (e) {
        throw new ResendError(0, (e as Error)?.name === "TimeoutError" ? "Resend request timed out" : "Resend request failed (network)");
      }
      if (res.ok) return;
      let detail = "";
      try { const j = (await res.json()) as { message?: unknown }; if (typeof j?.message === "string") detail = j.message.slice(0, 200); } catch { /* body is not JSON */ }
      throw new ResendError(res.status, `Resend rejected the email (${res.status})${detail ? `: ${detail.split(cfg.apiKey).join("[key]")}` : ""}`);
    },
  };
}
