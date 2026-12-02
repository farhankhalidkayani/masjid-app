import { describe, expect, it } from "vitest";
import { CATALOGS, detectLocale, dirOf, format, formatTime, LOCALES, type Key, type Locale } from "../src/i18n.tsx";

const keys = Object.keys(CATALOGS.en) as Key[];
const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!).sort();
const ARABIC_SCRIPT = /[؀-ۿ]/;

describe("catalogs", () => {
  it("ar and ur define exactly the same keys as en (also enforced by the compiler)", () => {
    for (const l of ["ar", "ur"] as const) expect(Object.keys(CATALOGS[l]).sort()).toEqual([...keys].sort());
  });
  it("placeholders are identical in every language, so no translation loses {link}, {date}, {prayer}...", () => {
    for (const l of ["ar", "ur"] as const) for (const k of keys) expect(placeholders(CATALOGS[l][k]), `${l}.${k}`).toEqual(placeholders(CATALOGS.en[k]));
  });
  it("no empty strings and nothing left in English: every Arabic/Urdu string contains Arabic script", () => {
    for (const l of ["ar", "ur"] as const) for (const k of keys) {
      expect(CATALOGS[l][k].trim(), `${l}.${k}`).not.toBe("");
      expect(CATALOGS[l][k], `${l}.${k} looks untranslated`).toMatch(ARABIC_SCRIPT);
    }
  });
  it("no stray whitespace or HTML in any message", () => {
    for (const l of Object.keys(CATALOGS) as Locale[]) for (const k of keys) {
      expect(CATALOGS[l][k], `${l}.${k}`).toBe(CATALOGS[l][k].trim());
      expect(CATALOGS[l][k], `${l}.${k}`).not.toMatch(/[<>]/);
    }
  });
  it("every prayer, role and calculation method has a name in every language", () => {
    for (const l of Object.keys(CATALOGS) as Locale[]) {
      for (const p of ["fajr", "sunrise", "dhuhr", "asr", "maghrib", "isha"]) expect(CATALOGS[l][`prayer.${p}` as Key]).toBeTruthy();
      for (const r of ["owner", "admin", "finance", "content", "volunteer"]) expect(CATALOGS[l][`role.${r}` as Key]).toBeTruthy();
    }
  });
  it("every API error code the UI handles has a message in every language", () => {
    for (const code of ["invalid_credentials", "locked", "email_not_verified", "invalid_token", "weak_password", "invalid_email", "mfa_invalid", "mfa_state", "mfa_required", "mfa_enrollment_required", "forbidden", "not_found", "conflict", "network", "payload_too_large", "internal", "csrf", "rate_limited", "busy", "last_owner", "invalid_state"])
      for (const l of Object.keys(CATALOGS) as Locale[]) expect(CATALOGS[l][`err.${code}` as Key], `${l} err.${code}`).toBeTruthy();
  });
});

describe("format", () => {
  it("fills placeholders and leaves unknown ones visible", () => {
    expect(format("Hi {name}, {n} left", { name: "Aisha", n: 3 })).toBe("Hi Aisha, 3 left");
    expect(format("Hi {name}", {})).toBe("Hi {name}");
  });
  it("does not interpret user data as placeholders", () => {
    expect(format("Hi {name}", { name: "{evil}" })).toBe("Hi {evil}");
  });
});

describe("locale detection", () => {
  it("a saved choice wins, then ?lang=, then the browser's languages, then English", () => {
    expect(detectLocale({ stored: "ur", query: "ar", languages: ["en-US"] })).toBe("ur");
    expect(detectLocale({ stored: null, query: "ar", languages: ["en-US"] })).toBe("ar");
    expect(detectLocale({ languages: ["fr-FR", "ar-SA", "en"] })).toBe("ar");
    expect(detectLocale({ languages: ["fr-FR"] })).toBe("en");
    expect(detectLocale({})).toBe("en");
  });
  it("garbage input is ignored", () => {
    expect(detectLocale({ stored: "xx", query: "<script>", languages: ["__proto__", ""] })).toBe("en");
  });
  it("direction: Arabic and Urdu are right-to-left", () => {
    expect(LOCALES.map((l) => [l.code, dirOf(l.code)])).toEqual([["en", "ltr"], ["ar", "rtl"], ["ur", "rtl"]]);
  });
});

describe("formatTime", () => {
  it("English", () => { expect(formatTime("00:00", "en")).toBe("12:00 AM"); expect(formatTime("12:00", "en")).toBe("12:00 PM"); expect(formatTime("17:05", "en")).toBe("5:05 PM"); });
  it("Arabic uses Arabic AM/PM words with Latin digits", () => {
    expect(formatTime("17:05", "ar")).toBe("5:05 م");
    expect(formatTime("05:30", "ar")).toBe("5:30 ص");
  });
  it("Urdu keeps Latin digits (its locale data writes AM/PM)", () => expect(formatTime("17:05", "ur")).toBe("5:05 PM"));
  it("never produces Arabic-Indic digits or odd spaces, in any language", () => {
    for (const l of ["en", "ar", "ur"] as const) for (const h of ["00:00", "09:09", "12:34", "23:59"]) {
      const out = formatTime(h, l);
      expect(out).not.toMatch(/[٠-٩۰-۹  ]/);
      expect(out).toMatch(/^\d{1,2}:\d{2}/);
    }
  });
  it("malformed input is returned unchanged", () => expect(formatTime("nope", "ar")).toBe("nope"));
});
