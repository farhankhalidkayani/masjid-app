import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.ts";

const ok = { DATABASE_URL: "postgres://u:p@localhost/db", AUTH_SECRET_KEY: "ab".repeat(32), PUBLIC_URL: "https://app.example.com" };

describe("loadConfig", () => {
  it("accepts a valid environment and applies defaults", () => {
    const c = loadConfig(ok);
    expect(c).toMatchObject({ port: 3000, publicUrl: "https://app.example.com", production: false });
    expect(c.authSecretKey).toHaveLength(32);
  });
  it("reports every problem at once", () => {
    expect(() => loadConfig({})).toThrow(/DATABASE_URL is required[\s\S]*AUTH_SECRET_KEY is required[\s\S]*PUBLIC_URL is required/);
  });
  it.each([
    [{ AUTH_SECRET_KEY: "short" }, /64 hex/],
    [{ AUTH_SECRET_KEY: "zz".repeat(32) }, /64 hex/],
    [{ DATABASE_URL: "mysql://x" }, /postgres:\/\//],
    [{ PUBLIC_URL: "https://app.example.com/" }, /origin/],
    [{ PUBLIC_URL: "app.example.com" }, /origin/],
    [{ PORT: "abc" }, /PORT/],
    [{ PORT: "70000" }, /PORT/],
    [{ PORT: "80.5" }, /PORT/],
  ])("rejects %j", (patch, re) => expect(() => loadConfig({ ...ok, ...patch })).toThrow(re));
  it("DATABASE_APP_PASSWORD connects as the restricted platform_app role instead of the owner in DATABASE_URL", () => {
    const c = loadConfig({ ...ok, DATABASE_URL: "postgres://owner:ownerpw@db.internal:5432/platform", DATABASE_APP_PASSWORD: "a+b/c=d@e:f%2 g" });
    const u = new URL(c.databaseUrl);
    expect([u.username, decodeURIComponent(u.password), u.host, u.pathname]).toEqual(["platform_app", "a+b/c=d@e:f%2 g", "db.internal:5432", "/platform"]);
    expect(loadConfig(ok).databaseUrl).toBe(ok.DATABASE_URL);
  });
  it("production without any mail provider is refused unless MAIL_LOG_ONLY=true is set explicitly", () => {
    const prod = { ...ok, NODE_ENV: "production" };
    expect(() => loadConfig(prod)).toThrow(/MAIL_LOG_ONLY/);
    expect(() => loadConfig({ ...prod, MAIL_LOG_ONLY: "yes" })).toThrow(/RESEND_API_KEY or SMTP_HOST/);
    const c = loadConfig({ ...prod, MAIL_LOG_ONLY: "true" });
    expect(c.resend).toBeUndefined(); expect(c.smtp).toBeUndefined();
  });
  it("two-factor is required by default; REQUIRE_MFA=false makes it optional; anything else is refused", () => {
    expect(loadConfig(ok).requireMfa).toBe(true);
    expect(loadConfig({ ...ok, REQUIRE_MFA: "true" }).requireMfa).toBe(true);
    expect(loadConfig({ ...ok, REQUIRE_MFA: "false" }).requireMfa).toBe(false);
    expect(() => loadConfig({ ...ok, REQUIRE_MFA: "no" })).toThrow(/REQUIRE_MFA/);
  });
  it("accepts PORT=0 (ephemeral) and explicit ports", () => {
    expect(loadConfig({ ...ok, PORT: "0" }).port).toBe(0);
    expect(loadConfig({ ...ok, PORT: "8080" }).port).toBe(8080);
  });
  it("production requires https and a mail setup", () => {
    expect(() => loadConfig({ ...ok, NODE_ENV: "production" })).toThrow(/SMTP_HOST/);
    expect(() => loadConfig({ ...ok, NODE_ENV: "production", PUBLIC_URL: "http://x.com", SMTP_HOST: "smtp.x", MAIL_FROM: "a@x.com" })).toThrow(/https/);
    expect(loadConfig({ ...ok, NODE_ENV: "production", SMTP_HOST: "smtp.x", MAIL_FROM: "noreply@x.com" }).production).toBe(true);
  });
  it("REMINDER_JOB=off disables the scheduled reminders", () => {
    expect(loadConfig({ ...ok, REMINDER_JOB: "off" }).reminderJobOff).toBe(true);
    expect(loadConfig(ok).reminderJobOff).toBeUndefined();
  });
  it("RATE_LIMIT=off is allowed for automated tests and refused in production", () => {
    expect(loadConfig({ ...ok, RATE_LIMIT: "off" }).rateLimitOff).toBe(true);
    expect(loadConfig(ok).rateLimitOff).toBeUndefined();
    expect(loadConfig({ ...ok, RATE_LIMIT: "on" }).rateLimitOff).toBeUndefined();
    expect(() => loadConfig({ ...ok, NODE_ENV: "production", RESEND_API_KEY: "re_abcdef123456", MAIL_FROM: "a@b.co", RATE_LIMIT: "off" })).toThrow(/automated tests only/);
  });
  describe("Stripe settings", () => {
    const stripe = { ...ok, STRIPE_SECRET_KEY: "sk_test_ABCDEFGH12345678", STRIPE_WEBHOOK_SECRET: "whsec_TESTSECRET1234567890" };
    it("off by default; both keys turn it on, currency defaults to USD and is upper-cased", () => {
      expect(loadConfig(ok).stripe).toBeUndefined();
      expect(loadConfig(stripe).stripe).toEqual({ secretKey: "sk_test_ABCDEFGH12345678", webhookSecret: "whsec_TESTSECRET1234567890", currency: "USD" });
      expect(loadConfig({ ...stripe, DONATION_CURRENCY: "gbp" }).stripe!.currency).toBe("GBP");
    });
    it("one key without the other, malformed keys and bad currency are startup errors", () => {
      expect(() => loadConfig({ ...stripe, STRIPE_WEBHOOK_SECRET: undefined })).toThrow(/STRIPE_WEBHOOK_SECRET/);
      expect(() => loadConfig({ ...stripe, STRIPE_SECRET_KEY: undefined })).toThrow(/STRIPE_SECRET_KEY/);
      expect(() => loadConfig({ ...stripe, STRIPE_SECRET_KEY: "pk_test_ABCDEFGH12345678" })).toThrow(/STRIPE_SECRET_KEY/);
      expect(() => loadConfig({ ...stripe, DONATION_CURRENCY: "dollars" })).toThrow(/DONATION_CURRENCY/);
    });
    it("a test key in production is refused, a live key is accepted", () => {
      const prod = { ...stripe, NODE_ENV: "production", RESEND_API_KEY: "re_abcdef123456", MAIL_FROM: "noreply@mosque.org" };
      expect(() => loadConfig(prod)).toThrow(/test key/);
      expect(loadConfig({ ...prod, STRIPE_SECRET_KEY: "sk_" + "live_ABCDEFGH12345678" /* built at runtime so the secret scanner stays strict */ }).stripe).toBeDefined();
    });
  });
  describe("Resend settings", () => {
    const resend = { ...ok, RESEND_API_KEY: "re_abcdef123456", MAIL_FROM: "noreply@mosque.org" };
    it("a key and a sender are enough, and satisfy production's mail requirement", () => {
      expect(loadConfig(resend).resend).toEqual({ apiKey: "re_abcdef123456", from: "noreply@mosque.org" });
      expect(loadConfig({ ...resend, NODE_ENV: "production" }).production).toBe(true);
      expect(loadConfig(resend).smtp).toBeUndefined();
    });
    it("rejects a malformed key, a missing or non-address sender, and both providers at once", () => {
      expect(() => loadConfig({ ...resend, RESEND_API_KEY: "not-a-key" })).toThrow(/RESEND_API_KEY must look like re_/);
      expect(() => loadConfig({ ...resend, MAIL_FROM: undefined })).toThrow(/MAIL_FROM/);
      expect(() => loadConfig({ ...resend, MAIL_FROM: "Mosque <a@b.co>" })).toThrow(/MAIL_FROM/);
      expect(() => loadConfig({ ...resend, SMTP_HOST: "smtp.x" })).toThrow(/not both/);
    });
    it("production with neither provider names both options", () => expect(() => loadConfig({ ...ok, NODE_ENV: "production" })).toThrow(/RESEND_API_KEY or SMTP_HOST/));
  });
  it("development works without SMTP (emails are printed)", () => expect(loadConfig(ok).smtp).toBeUndefined());
  describe("SMTP settings", () => {
    const smtp = { ...ok, SMTP_HOST: "smtp.relay.example", MAIL_FROM: "noreply@mosque.org" };
    it("defaults: port 587 with STARTTLS, EHLO name taken from the public URL", () => {
      expect(loadConfig(smtp).smtp).toEqual({ host: "smtp.relay.example", port: 587, secure: false, from: "noreply@mosque.org", hello: "app.example.com" });
    });
    it("port 465 means TLS from the first byte unless SMTP_SECURE says otherwise", () => {
      expect(loadConfig({ ...smtp, SMTP_PORT: "465" }).smtp!.secure).toBe(true);
      expect(loadConfig({ ...smtp, SMTP_PORT: "465", SMTP_SECURE: "false" }).smtp!.secure).toBe(false);
      expect(loadConfig({ ...smtp, SMTP_PORT: "2525", SMTP_SECURE: "true" }).smtp!.secure).toBe(true);
    });
    it("carries credentials only when a user is given", () => {
      expect(loadConfig({ ...smtp, SMTP_USER: "u", SMTP_PASS: "p" }).smtp).toMatchObject({ user: "u", pass: "p" });
      expect(loadConfig(smtp).smtp).not.toHaveProperty("user");
    });
    it.each([
      [{ MAIL_FROM: "" }, /MAIL_FROM/], [{ MAIL_FROM: "Mosque <a@b.co>" }, /MAIL_FROM/], [{ MAIL_FROM: "not-an-address" }, /MAIL_FROM/],
      [{ SMTP_PORT: "abc" }, /SMTP_PORT/], [{ SMTP_PORT: "0" }, /SMTP_PORT/], [{ SMTP_PORT: "70000" }, /SMTP_PORT/],
      [{ SMTP_USER: "u" }, /SMTP_PASS/], [{ SMTP_SECURE: "yes" }, /SMTP_SECURE/],
    ])("rejects %j", (patch, re) => expect(() => loadConfig({ ...smtp, ...patch })).toThrow(re));
    it("mail settings are optional until SMTP_HOST is set: stray values alone do not trigger validation", () => {
      expect(() => loadConfig({ ...ok, MAIL_FROM: "garbage" })).not.toThrow();
    });
  });
});
