import { describe, expect, it } from "vitest";
import { pickLocale, renderEmail } from "../src/index.ts";

const link = "https://app.example.com/verify-email?token=abc_DEF-123";
describe("localised emails", () => {
  it.each(["verify_email", "reset_password"] as const)("%s: every language contains the link exactly once and a subject", (kind) => {
    for (const lg of ["en", "ar", "ur"]) {
      const m = renderEmail(kind, lg, { link });
      expect(m.subject.length).toBeGreaterThan(3);
      expect(m.text.split(link)).toHaveLength(2);
      expect(m.text).not.toContain("{link}");
    }
  });
  it("org_invite: names the organisation in every language, keeps the link once, and a '$&' in the name or link stays literal", () => {
    for (const lg of ["en", "ar", "ur"]) {
      const m = renderEmail("org_invite", lg, { link, org: "Al Noor $& {link} Foundation" });
      expect(m.subject).toContain("Al Noor $& {link} Foundation");
      expect(m.text).toContain("Al Noor $& {link} Foundation");
      expect(m.text.split(link)).toHaveLength(2);
      expect(m.text).not.toMatch(/\{org\}/);
    }
  });
  it("absence: names the child, class, school and date in every language, one line subject, and hostile values stay literal", () => {
    for (const lg of ["en", "ar", "ur"]) {
      const m = renderEmail("absence", lg, { student: "Zayd $& {link}", klass: "Quran 1", school: "Al Noor", date: "2026-11-22" });
      for (const v of ["Zayd $& {link}", "2026-11-22"]) expect(m.subject).toContain(v);
      for (const v of ["Zayd $& {link}", "Quran 1", "Al Noor", "2026-11-22"]) expect(m.text).toContain(v);
      expect(m.subject).not.toMatch(/[\r\n]/);
      expect(m.text).not.toMatch(/\{(student|klass|school|date)\}/);
    }
    expect(renderEmail("absence", "ar", { student: "x", klass: "y", school: "z", date: "d" }).subject).toMatch(/[\u0600-\u06FF]/);
  });
  it("fee_invoice and fee_reminder: item, amount, date, student, school and the link appear once in every language; values stay literal", () => {
    for (const kind of ["fee_invoice", "fee_reminder"] as const) for (const lg of ["en", "ar", "ur"]) {
      const m = renderEmail(kind, lg, { student: "Aisha $&", school: "Al Noor", item: "Term {link}", amount: "$250.00", date: "2026-12-01", link });
      expect(m.text.split(link)).toHaveLength(2);
      for (const v of ["Aisha $&", "Al Noor", "Term {link}", "$250.00", "2026-12-01"]) expect(m.text).toContain(v);
      expect(m.subject).toContain("Aisha $&"); expect(m.subject).not.toMatch(/[\r\n]/);
      expect(m.text).not.toMatch(/\{(student|school|item|amount|date)\}/);
    }
  });
  it("Arabic and Urdu are really in Arabic script; English is not", () => {
    expect(renderEmail("verify_email", "ar", { link }).subject).toMatch(/[؀-ۿ]/);
    expect(renderEmail("reset_password", "ur", { link }).text).toMatch(/[؀-ۿ]/);
    expect(renderEmail("verify_email", "en", { link }).subject).not.toMatch(/[؀-ۿ]/);
  });
  it("an unknown or hostile locale falls back to English", () => {
    for (const bad of [undefined, null, "fr", "", "__proto__", { toString: () => "ar" }, 5]) expect(renderEmail("verify_email", bad, { link }).subject).toBe("Verify your email");
  });
  it("special replacement patterns in the link stay literal", () => {
    expect(renderEmail("verify_email", "en", { link: "https://x/?a=$&b=$1$$" }).text).toContain("https://x/?a=$&b=$1$$");
  });
  it("Accept-Language parsing", () => {
    for (const [h, o] of [["ar-SA,en;q=0.8", "ar"], ["ur", "ur"], ["fr-FR,fr;q=0.9,en;q=0.8", "en"], ["en-US", "en"], ["", "en"], [undefined, "en"], ["fr, ar;q=0.5", "ar"], ["*", "en"]] as const) expect(pickLocale(h)).toBe(o);
  });
});
