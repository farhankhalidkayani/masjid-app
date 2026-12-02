import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAuth } from "@platform/auth";
import { createTestDb } from "@platform/db";
import { createSmtpMailer, renderEmail } from "@platform/messaging";
import { createApp } from "../src/index.ts";
import { startFakeSmtp } from "../../../packages/messaging/test/fake-smtp.ts";

const ORIGIN = "http://localhost:5173";
const post = (app: ReturnType<typeof createApp>, path: string, body: unknown, headers: Record<string, string> = {}) =>
  app.request(path, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

describe("the API passes the language of the page to emails", () => {
  const calls: [string, string, string | undefined][] = [];
  const app = createApp({
    pool: {} as never, publicOrigin: ORIGIN, rateLimit: false, log: () => {},
    auth: { signUp: async (e: string, p: string, l?: string) => void calls.push(["signup", e, l]), requestPasswordReset: async (e: string, l?: string) => void calls.push(["forgot", e, l]), getSession: async () => null } as never,
  });
  const last = () => calls[calls.length - 1]!;
  it("an explicit lang in the body wins", async () => {
    expect((await post(app, "/v1/auth/signup", { email: "a@b.co", password: "x", lang: "ur" }, { "accept-language": "ar" })).status).toBe(202);
    expect(last()).toEqual(["signup", "a@b.co", "ur"]);
    await post(app, "/v1/auth/password/forgot", { email: "a@b.co", lang: "ar" });
    expect(last()).toEqual(["forgot", "a@b.co", "ar"]);
  });
  it("otherwise the browser's Accept-Language decides, then English", async () => {
    await post(app, "/v1/auth/signup", { email: "a@b.co", password: "x" }, { "accept-language": "ar-SA,en;q=0.8" });
    expect(last()[2]).toBe("ar");
    await post(app, "/v1/auth/password/forgot", { email: "a@b.co" }, { "accept-language": "fr-FR" });
    expect(last()[2]).toBe("en");
    await post(app, "/v1/auth/signup", { email: "a@b.co", password: "x" });
    expect(last()[2]).toBe("en");
  });
  it("an unsupported lang value is a validation error, not silently ignored", async () => {
    for (const path of ["/v1/auth/signup", "/v1/auth/password/forgot"]) {
      const r = await post(app, path, { email: "a@b.co", password: "x", lang: "klingon" });
      expect(r.status).toBe(400);
    }
  });
});

describe("end to end: an Arabic sign-up is delivered as an Arabic email over real SMTP", () => {
  let close: () => Promise<void>, smtp: Awaited<ReturnType<typeof startFakeSmtp>>, app: ReturnType<typeof createApp>;
  beforeAll(async () => {
    const db = await createTestDb("platform_test_mail");
    smtp = await startFakeSmtp();
    close = async () => { await smtp.close(); await db.close(); };
    const mailer = createSmtpMailer({ host: "127.0.0.1", port: smtp.port, from: "noreply@mosque.org", timeoutMs: 2000 });
    const auth = createAuth({ pool: db.pool, secretKey: randomBytes(32), baseUrl: "https://app.example.com", cost: { N: 2 ** 12, r: 8, p: 1 }, mailer, compose: (k, v) => renderEmail(k, v.locale, { link: v.link }) });
    app = createApp({ pool: db.pool, auth, publicOrigin: ORIGIN, rateLimit: false, log: () => {} });
  });
  afterAll(() => close());
  const decode = (data: string) => Buffer.from(data.split("\r\n\r\n")[1]!.replace(/\r\n/g, ""), "base64").toString();
  /** Unfold the header block and decode RFC 2047 words the way a mail client does (whitespace between adjacent encoded words is dropped). */
  const subject = (data: string) => {
    const head = data.split("\r\n\r\n")[0]!.replace(/\r\n[ \t]/g, " ");
    const v = /^Subject: (.*)$/m.exec(head)![1]!;
    return v.split(/(=\?UTF-8\?B\?[^?]*\?=)(?:\s+(?==\?UTF-8))?/).filter(Boolean).map((w) => (/^=\?UTF-8\?B\?(.*)\?=$/.exec(w) ? Buffer.from(/^=\?UTF-8\?B\?(.*)\?=$/.exec(w)![1]!, "base64").toString() : w)).join("");
  };

  it("Arabic page -> Arabic email with a working link", async () => {
    expect((await post(app, "/v1/auth/signup", { email: "sara@example.com", password: "correct-horse-battery", lang: "ar" })).status).toBe(202);
    expect(smtp.mails).toHaveLength(1);
    const m = smtp.mails[0]!;
    expect(m.to).toEqual(["sara@example.com"]);
    expect(subject(m.data)).toBe("تحقق من بريدك الإلكتروني");
    const text = decode(m.data);
    expect(text).toMatch(/[\u0600-\u06FF]/);
    const link = /https:\/\/app\.example\.com\/verify-email\?token=[\w-]+/.exec(text)![0];
    const token = new URL(link).searchParams.get("token")!;
    expect((await post(app, "/v1/auth/verify-email", { token })).status).toBe(200);
    expect((await post(app, "/v1/auth/login", { email: "sara@example.com", password: "correct-horse-battery" })).status).toBe(200);
  });
  it("Urdu password reset, and the unknown address gets nothing and no hint", async () => {
    smtp.mails.length = 0;
    expect((await post(app, "/v1/auth/password/forgot", { email: "sara@example.com", lang: "ur" })).status).toBe(202);
    expect(subject(smtp.mails[0]!.data)).toBe("پاس ورڈ ری سیٹ کریں");
    expect((await post(app, "/v1/auth/password/forgot", { email: "ghost@example.com", lang: "ur" })).status).toBe(202);
    expect(smtp.mails).toHaveLength(1);
  });
  it("a mail relay that is down does not change the response (still 202) or break the account", async () => {
    await smtp.close();
    const r = await post(app, "/v1/auth/signup", { email: "later@example.com", password: "correct-horse-battery", lang: "en" });
    expect(r.status).toBe(202);
    expect(await r.json()).toEqual({ ok: true });
  });
});
