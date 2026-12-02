import { describe, expect, it } from "vitest";
import { assertAddress, buildMessage, dotStuff, encodeHeader, MailInputError } from "../src/mime.ts";

const decodeWords = (h: string) => h.split(/\r\n /).map((w) => Buffer.from(/^=\?UTF-8\?B\?(.*)\?=$/.exec(w)![1]!, "base64").toString()).join("");

describe("addresses", () => {
  it.each(["a@b.co", "first.last+tag@sub.example.org", "x_y@z-w.io"])("accepts %s", (a) => expect(assertAddress(a)).toBe(a));
  it.each(["", "no-at", "a@b", "a b@c.co", "<a@b.co>", "a@b.co>", "a,b@c.co", "a@b.co;c@d.co", '"a"@b.co', "a@@b.co", "x".repeat(250) + "@b.co"])("rejects %j", (a) => {
    expect(() => assertAddress(a)).toThrow(MailInputError);
  });
  it("rejects real CR/LF/NUL injected into an otherwise valid address", () => {
    for (const evil of ["a@b.co\r\nBcc: x@y.co", "a@b.co\nRCPT TO:<x@y.co>", "a\r@b.co", "a@b.co\u0000"]) expect(() => assertAddress(evil)).toThrow(MailInputError);
  });
});

describe("header encoding", () => {
  it("leaves plain ASCII alone", () => expect(encodeHeader("Reset your password")).toBe("Reset your password"));
  it("encodes Arabic, Urdu and emoji as UTF-8 encoded-words that decode back exactly", () => {
    for (const s of ["تحقق من بريدك الإلكتروني", "اپنے ای میل کی تصدیق کریں", "Café ☕ résumé", "混合 mixed текст"]) {
      const h = encodeHeader(s);
      expect(h).toMatch(/^=\?UTF-8\?B\?/);
      expect(decodeWords(h)).toBe(s);
      for (const line of h.split("\r\n")) expect(line.length).toBeLessThanOrEqual(76);
    }
  });
  it("never splits a multi-byte character across encoded-words", () => {
    const s = "ع".repeat(80);
    const words = encodeHeader(s).split(/\r\n /);
    expect(words.length).toBeGreaterThan(1);
    for (const w of words) expect(Buffer.from(/\?B\?(.*)\?=/.exec(w)![1]!, "base64").toString()).not.toContain("�");
  });
  it("refuses a subject containing a line break (header injection)", () => {
    for (const evil of ["Hi\r\nBcc: evil@x.co", "Hi\nBcc: evil@x.co", "Hi\rX: y", "a\u0000b"]) expect(() => encodeHeader(evil)).toThrow(MailInputError);
  });
});

describe("message and dot-stuffing", () => {
  const m = { from: "noreply@mosque.org", to: "user@x.co", subject: "Hello", text: "line one\nline two\n.starts with dot\n..two dots" };
  it("builds a MIME message with CRLF, base64 UTF-8 body and the expected headers", () => {
    const raw = buildMessage({ ...m, date: new Date("2026-01-15T12:00:00Z") });
    const [head, body] = raw.split("\r\n\r\n") as [string, string];
    expect(head).toContain("From: noreply@mosque.org");
    expect(head).toContain("To: user@x.co");
    expect(head).toContain("Subject: Hello");
    expect(head).toContain("Date: Thu, 15 Jan 2026 12:00:00 +0000");
    expect(head).toMatch(/Message-ID: <[0-9a-f-]{36}@mosque\.org>/);
    expect(head).toContain("Content-Type: text/plain; charset=utf-8");
    expect(head).toContain("Content-Transfer-Encoding: base64");
    expect(head).toContain("Auto-Submitted: auto-generated");
    expect(raw).not.toMatch(/(?<!\r)\n/); // every line ends in CRLF
    expect(Buffer.from(body.replace(/\r\n/g, ""), "base64").toString()).toBe(m.text.replace(/\n/g, "\r\n"));
  });
  it("base64 lines are at most 76 characters", () => {
    const raw = buildMessage({ ...m, text: "x".repeat(5000) });
    for (const l of raw.split("\r\n")) expect(l.length).toBeLessThanOrEqual(998);
    for (const l of raw.split("\r\n\r\n")[1]!.split("\r\n")) expect(l.length).toBeLessThanOrEqual(76);
  });
  it("a body line that would end the SMTP data section cannot do so", () => {
    const raw = buildMessage({ ...m, text: "before\r\n.\r\nQUIT\r\nafter" }); // base64 hides it entirely
    expect(raw).not.toContain("\r\n.\r\n");
  });
  it("dotStuff doubles a leading dot on every line and normalises line endings", () => {
    expect(dotStuff(".a\n.\nb\r\n..c")).toBe("..a\r\n..\r\nb\r\n...c");
  });
  it("validates both addresses and the subject before building anything", () => {
    expect(() => buildMessage({ ...m, to: "bad" })).toThrow(MailInputError);
    expect(() => buildMessage({ ...m, from: "bad" })).toThrow(MailInputError);
    expect(() => buildMessage({ ...m, subject: "x\r\nBcc: y@z.co" })).toThrow(MailInputError);
  });
});
