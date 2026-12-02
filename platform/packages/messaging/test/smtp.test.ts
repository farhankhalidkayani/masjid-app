import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { createSmtpMailer, MailInputError, SmtpError } from "../src/index.ts";
import { startFakeSmtp, type FakeOptions } from "./fake-smtp.ts";

// A throwaway self-signed certificate for the TLS tests. Created at load time: `it.skipIf(...)` is evaluated while the
// file is collected, before any beforeAll hook runs, so doing this in a hook would skip the TLS tests silently.
let key = "", cert = "", haveTls = false;
try {
  const d = mkdtempSync(join(tmpdir(), "smtp-"));
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", join(d, "k.pem"), "-out", join(d, "c.pem"), "-days", "2", "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost,IP:127.0.0.1"], { stdio: "ignore" });
  key = readFileSync(join(d, "k.pem"), "utf8"); cert = readFileSync(join(d, "c.pem"), "utf8"); haveTls = true;
} catch { haveTls = false; }

const servers: { close: () => Promise<void> }[] = [];
afterAll(async () => { for (const s of servers) await s.close(); });
async function setup(o: FakeOptions = {}, cfg: Partial<Parameters<typeof createSmtpMailer>[0]> = {}) {
  const s = await startFakeSmtp(o); servers.push(s);
  const mailer = createSmtpMailer({ host: "127.0.0.1", port: s.port, from: "noreply@mosque.org", timeoutMs: 1500, ...cfg });
  return { s, mailer };
}
const msg = { to: "user@example.com", subject: "Verify your email", text: "Open: https://app/verify?token=abc" };
const body = (data: string) => Buffer.from(data.split("\r\n\r\n")[1]!.replace(/\r\n/g, ""), "base64").toString();

describe("plain SMTP", () => {
  it("delivers one message with the right envelope, headers and body", async () => {
    const { s, mailer } = await setup();
    await mailer.send(msg);
    expect(s.mails).toHaveLength(1);
    expect(s.mails[0]).toMatchObject({ from: "noreply@mosque.org", to: ["user@example.com"] });
    expect(s.mails[0]!.data).toContain("Subject: Verify your email");
    expect(body(s.mails[0]!.data)).toBe(msg.text);
    expect(s.transcript.filter((l) => /^(EHLO|MAIL|RCPT|DATA|QUIT)/.test(l))).toEqual(["EHLO localhost", "MAIL FROM:<noreply@mosque.org>", "RCPT TO:<user@example.com>", "DATA", "QUIT"]);
  });
  it("Arabic and Urdu subjects and bodies arrive byte for byte", async () => {
    const { s, mailer } = await setup();
    const text = "تحقق من بريدك الإلكتروني: https://x/y?z=1\nاپنے ای میل کی تصدیق کریں";
    await mailer.send({ to: "u@example.com", subject: "تحقق من بريدك الإلكتروني", text });
    expect(body(s.mails[0]!.data)).toBe(text.replace(/\n/g, "\r\n"));
    expect(s.mails[0]!.data).toMatch(/Subject: =\?UTF-8\?B\?/);
  });
  it("a body line consisting of a dot cannot end the message early (and arrives intact)", async () => {
    const { s, mailer } = await setup();
    await mailer.send({ ...msg, text: "a\n.\nQUIT\n.hidden" });
    expect(s.mails).toHaveLength(1);
    expect(body(s.mails[0]!.data)).toBe("a\r\n.\r\nQUIT\r\n.hidden");
  });
  it("header and command injection never reaches the server", async () => {
    const { s, mailer } = await setup();
    for (const evil of [{ ...msg, to: "a@b.co\r\nRCPT TO:<victim@x.co>" }, { ...msg, subject: "Hi\r\nBcc: victim@x.co" }, { ...msg, to: "a@b.co>\r\nDATA" }]) await expect(mailer.send(evil)).rejects.toBeInstanceOf(MailInputError);
    expect(s.transcript).toEqual([]); // not even a connection-level command was sent
    expect(s.mails).toEqual([]);
  });
  it("handles many sends, also concurrently", async () => {
    const { s, mailer } = await setup();
    await Promise.all(Array.from({ length: 10 }, (_, i) => mailer.send({ ...msg, to: `u${i}@example.com` })));
    expect(s.mails.map((m) => m.to[0]).sort()).toEqual(Array.from({ length: 10 }, (_, i) => `u${i}@example.com`).sort());
  });
});

describe("authentication", () => {
  const auth = { user: "relay", pass: "s3cret!" };
  it("AUTH PLAIN works; LOGIN is the fallback", async () => {
    for (const methods of [["PLAIN"], ["LOGIN"], ["PLAIN", "LOGIN"]] as const) {
      const { s, mailer } = await setup({ auth: { ...auth, methods: [...methods] } }, { ...auth, requireTls: false });
      await mailer.send(msg);
      expect(s.mails, methods.join()).toHaveLength(1);
    }
  });
  it("wrong credentials fail with the server's code and send nothing", async () => {
    const { s, mailer } = await setup({ auth }, { user: "relay", pass: "wrong", requireTls: false });
    const err = await mailer.send(msg).catch((e) => e);
    expect(err).toBeInstanceOf(SmtpError);
    expect(err.code).toBe(535);
    expect(s.mails).toEqual([]);
  });
  it("credentials are never sent over an unencrypted connection by default", async () => {
    const { s, mailer } = await setup({ auth }, auth);
    await expect(mailer.send(msg)).rejects.toThrow(/unencrypted/);
    expect(s.transcript.some((l) => l.startsWith("AUTH") || l.includes("<auth-secret>"))).toBe(false);
    expect(s.mails).toEqual([]);
  });
  it("a server that requires login refuses mail without it", async () => {
    const { mailer } = await setup({ auth });
    await expect(mailer.send(msg)).rejects.toMatchObject({ code: 530 });
  });
});

describe("TLS", () => {
  it("the test certificate was created, so the TLS tests below really run", () => expect(haveTls).toBe(true));
  it.skipIf(!haveTls)("implicit TLS (port 465 style)", async () => {
    if (!haveTls) return;
    const { s, mailer } = await setup({ implicitTls: { key, cert }, auth: { user: "u", pass: "p" } }, { secure: true, user: "u", pass: "p", tlsOptions: { ca: cert } });
    await mailer.send(msg);
    expect(s.mails).toHaveLength(1);
  });
  it.skipIf(!haveTls)("STARTTLS upgrade (port 587 style) happens before credentials are sent", async () => {
    if (!haveTls) return;
    const { s, mailer } = await setup({ startTls: { key, cert }, auth: { user: "u", pass: "p" } }, { user: "u", pass: "p", tlsOptions: { ca: cert } });
    await mailer.send(msg);
    const t = s.transcript;
    expect(t.indexOf("STARTTLS")).toBeGreaterThan(-1);
    expect(t.findIndex((l) => l.startsWith("AUTH"))).toBeGreaterThan(t.indexOf("STARTTLS"));
    expect(s.mails).toHaveLength(1);
  });
  it.skipIf(!haveTls)("an untrusted certificate is refused (no sending, no credentials)", async () => {
    if (!haveTls) return;
    const { s, mailer } = await setup({ implicitTls: { key, cert }, auth: { user: "u", pass: "p" } }, { secure: true, user: "u", pass: "p" }); // no CA given
    await expect(mailer.send(msg)).rejects.toBeInstanceOf(SmtpError);
    expect(s.mails).toEqual([]);
  });
});

describe("failures", () => {
  it("a rejected recipient is reported with the server's code", async () => {
    const { mailer } = await setup({ rejectRcpt: "nobody" });
    expect(await mailer.send({ ...msg, to: "nobody@example.com" }).catch((e) => e)).toMatchObject({ code: 550 });
  });
  it("a greeting that refuses service is an error", async () => {
    const { mailer } = await setup({ greeting: "554 no service here" });
    expect(await mailer.send(msg).catch((e) => e)).toMatchObject({ code: 554 });
  });
  it("a silent server times out instead of hanging forever", async () => {
    const { mailer } = await setup({ silent: true }, { timeoutMs: 300 });
    const t = Date.now();
    await expect(mailer.send(msg)).rejects.toThrow(/timed out/);
    expect(Date.now() - t).toBeLessThan(2000);
  });
  it("a connection dropped mid-delivery is an error, not a silent success", async () => {
    const { mailer } = await setup({ dropAfterData: true });
    await expect(mailer.send(msg)).rejects.toBeInstanceOf(SmtpError);
  });
  it("nothing listening -> a clear connection error", async () => {
    const mailer = createSmtpMailer({ host: "127.0.0.1", port: 1, from: "a@b.co", timeoutMs: 800 });
    await expect(mailer.send(msg)).rejects.toThrow(/cannot connect/);
  });
  it("an invalid From address is refused when the mailer is created", () => {
    expect(() => createSmtpMailer({ host: "h", port: 25, from: "not-an-address" })).toThrow(MailInputError);
  });
  it("the error text never contains credentials", async () => {
    const { mailer } = await setup({ auth: { user: "relay", pass: "TOPSECRET" } }, { user: "relay", pass: "TOPSECRET", requireTls: false });
    const ok = await setup({ auth: { user: "relay", pass: "other" } }, { user: "relay", pass: "TOPSECRET", requireTls: false });
    const err = await ok.mailer.send(msg).catch((e) => e);
    expect(String(err.message)).not.toContain("TOPSECRET");
    void mailer;
  });
});
