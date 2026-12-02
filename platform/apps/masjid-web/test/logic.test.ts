import { describe, expect, it } from "vitest";
import { ApiError, PRAYERS, type DayView } from "../src/api.ts";
import { CATALOGS, format, formatTime, type Key } from "../src/i18n.tsx";
import { dateIn, formatMoney, parseMoney, describeError as describeWith, diffTimes, matchPath, needsMfaEnrollment, slugify, timesToForm, widgetSnippet } from "../src/logic.ts";

const t = (k: Key, p?: Record<string, string | number>) => format(CATALOGS.en[k], p);
const describeError = (e: unknown) => describeWith(e, t);

const view = (over: Partial<DayView["times"]> = {}): DayView => ({
  date: "2026-01-15", timeZone: "America/New_York",
  times: {
    fajr: { adhan: "05:58", source: "calculated" }, sunrise: { adhan: "07:18", source: "calculated" }, dhuhr: { adhan: "12:07", source: "calculated" },
    asr: { adhan: "14:35", source: "calculated" }, maghrib: { adhan: "16:53", source: "calculated" }, isha: { adhan: "18:14", source: "calculated" }, ...over,
  },
});

describe("slugify", () => {
  it.each([
    ["Al Noor Masjid", "al-noor-masjid"], ["  Masjid  Al-Haqq!! ", "masjid-al-haqq"], ["Masjid Ibn Sīnā", "masjid-ibn-sina"],
    ["مسجد", ""], ["A".repeat(100), "a".repeat(60)], ["--x--", "x"], ["Café & Co.", "cafe-co"],
  ])("%j -> %j", (i, o) => expect(slugify(i)).toBe(o));
  it("always produces something the API accepts, or empty", () => {
    for (const s of ["x y", "ÀÉÎ", "1 2 3", "a_b", "$$$"]) expect(slugify(s)).toMatch(/^([a-z0-9]+(-[a-z0-9]+)*)?$/);
  });
});

describe("times form", () => {
  it("does not prefill calculated times; prefills admin-set ones", () => {
    const f = timesToForm(view({ fajr: { adhan: "05:30", iqamah: "05:50", source: "admin" } }));
    expect(f.fajr).toEqual({ adhan: "05:30", iqamah: "05:50", after: "" });
    expect(f.dhuhr).toEqual({ adhan: "", iqamah: "", after: "" });
  });
  it("no edits -> empty diff (nothing is sent)", () => {
    const f = timesToForm(view());
    expect(diffTimes(f, structuredClone(f))).toEqual({});
  });
  it("sends only what changed", () => {
    const before = timesToForm(view());
    const after = structuredClone(before);
    after.fajr.adhan = "05:30"; after.isha.iqamah = "20:30";
    expect(diffTimes(before, after)).toEqual({ fajr: { adhan: "05:30" }, isha: { iqamah: "20:30" } });
  });
  it("clearing a field sends null (revert to calculated)", () => {
    const before = timesToForm(view({ fajr: { adhan: "05:30", iqamah: "05:50", source: "admin" } }));
    const after = structuredClone(before);
    after.fajr.adhan = ""; after.fajr.iqamah = "";
    expect(diffTimes(before, after)).toEqual({ fajr: { adhan: null, iqamah: null } });
  });
  it("sunrise never gets an iqamah", () => {
    const before = timesToForm(view());
    const after = structuredClone(before);
    after.sunrise.iqamah = "07:30";
    expect(diffTimes(before, after)).toEqual({});
  });
  it("covers all six prayers", () => expect(Object.keys(timesToForm(view()))).toEqual([...PRAYERS]));
});

describe("iqamah rules in the form", () => {
  const rule = view({ maghrib: { adhan: "16:53", iqamah: "16:58", iqamahAfter: 5, source: "calculated" } });
  it("a rule shows its minutes, and the computed time is NOT placed in the fixed field", () => {
    expect(timesToForm(rule).maghrib).toEqual({ adhan: "", iqamah: "", after: "5" });
  });
  it("0 minutes is a rule too (not treated as empty)", () => {
    expect(timesToForm(view({ asr: { adhan: "14:35", iqamah: "14:35", iqamahAfter: 0, source: "calculated" } })).asr.after).toBe("0");
  });
  it("saving without touching a rule sends nothing (it cannot silently become a fixed time)", () => {
    const f = timesToForm(rule);
    expect(diffTimes(f, structuredClone(f))).toEqual({});
  });
  it("changing the minutes sends only the rule", () => {
    const before = timesToForm(rule), after = structuredClone(before);
    after.maghrib.after = "10";
    expect(diffTimes(before, after)).toEqual({ maghrib: { iqamahAfter: 10 } });
  });
  it("switching from a rule to a fixed time clears the rule", () => {
    const before = timesToForm(rule), after = structuredClone(before);
    after.maghrib.after = ""; after.maghrib.iqamah = "17:10";
    expect(diffTimes(before, after)).toEqual({ maghrib: { iqamah: "17:10", iqamahAfter: null } });
  });
  it("switching from a fixed time to a rule clears the fixed time", () => {
    const before = timesToForm(view({ isha: { adhan: "18:14", iqamah: "19:30", source: "calculated" } })), after = structuredClone(before);
    after.isha.iqamah = ""; after.isha.after = "15";
    expect(diffTimes(before, after)).toEqual({ isha: { iqamah: null, iqamahAfter: 15 } });
  });
  it("removing a rule sends null; sunrise is never given a rule", () => {
    const before = timesToForm(rule), after = structuredClone(before);
    after.maghrib.after = ""; after.sunrise.after = "5";
    expect(diffTimes(before, after)).toEqual({ maghrib: { iqamahAfter: null } });
  });
});

describe("special event form conversion", () => {
  it("trims text and leaves out an empty note", async () => {
    const { evFromForm } = await import("../src/screens/masjid.tsx");
    expect(evFromForm({ kind: "eid_fitr", title: "  Eid prayer  ", startsOn: "2027-03-10", endsOn: "2027-03-10", time: "08:30", note: "   " })).toEqual({ kind: "eid_fitr", title: "Eid prayer", startsOn: "2027-03-10", endsOn: "2027-03-10", time: "08:30" });
    expect(evFromForm({ kind: "other", title: "x", startsOn: "2027-03-10", endsOn: "2027-03-11", time: "08:30", note: " bring water " }).note).toBe("bring water");
  });
});

describe("money", () => {
  it.each([["12", 1200], ["12.5", 1250], ["12.50", 1250], ["0", 0], ["0.05", 5], ["-5", -500], ["-5.25", -525], [" 7 ", 700], ["1,5", 150], ["1234567", 123456700]])("parses %j as %i cents", (i, c) => expect(parseMoney(i)).toBe(c));
  it.each([[""], ["abc"], ["1.234"], [".5"], ["5."], ["+5"], ["1e3"], ["12345678"], ["--5"], ["$5"], ["5 0"]])("rejects %j", (i) => expect(parseMoney(i)).toBeNull());
  it("never returns a fractional or NaN value for any accepted input", () => {
    for (const s of ["0.1", "0.01", "99.99", "1000000.00", "-0.99"]) expect(Number.isInteger(parseMoney(s))).toBe(true);
  });
  it("formats in each language with Latin digits and the right sign", () => {
    expect(formatMoney(5000, "USD", "en")).toBe("$50.00");
    expect(formatMoney(-525, "USD", "en")).toMatch(/-\$5\.25/);
    for (const lg of ["ar", "ur"]) expect(formatMoney(123456, "USD", lg)).toMatch(/1,234\.56/);
    expect(formatMoney(5000, "USD", "ar")).toBe("\u2066$50.00\u2069");   // plain "$" (not "US$"/"$US"), isolated inside right-to-left text
    expect(formatMoney(-525, "USD", "ur")).toBe("\u2066-$5.25\u2069");
    expect(formatMoney(5000, "EUR", "en")).toBe("\u20ac50.00");
    expect(formatMoney(100, "XYZ?", "en")).toBe("1.00 XYZ?"); // unknown currency code never throws
  });
  it("dateIn is plain calendar-day arithmetic", () => {
    expect(dateIn(1, Date.UTC(2026, 11, 31))).toBe("2027-01-01");
    expect(dateIn(0, Date.UTC(2026, 0, 15, 23, 59))).toBe("2026-01-15");
  });
});

describe("formatting", () => {
  it("formatTime (English)", () => {
    expect(formatTime("00:00", "en")).toBe("12:00 AM"); expect(formatTime("12:30", "en")).toBe("12:30 PM"); expect(formatTime("17:05", "en")).toBe("5:05 PM"); expect(formatTime("nope", "en")).toBe("nope");
  });
  it("widget snippet is exactly what the widget expects", () => {
    expect(widgetSnippet("https://x.org", "al-noor")).toBe('<div data-masjid-widget="al-noor" data-format="12"></div>\n<script src="https://x.org/widget.js" async></script>');
  });
});

describe("errors", () => {
  it("every API error code the UI can meet has a friendly message (no raw codes shown)", () => {
    for (const code of ["invalid_credentials", "locked", "email_not_verified", "invalid_token", "weak_password", "mfa_invalid", "mfa_enrollment_required", "forbidden", "not_found", "conflict", "network"]) {
      const msg = describeError(new ApiError(400, code, "raw server text"));
      expect(msg).not.toContain("raw server text");
      expect(msg).not.toBe(code);
      expect(msg).toBe(CATALOGS.en[`err.${code}` as Key]);
    }
  });
  it("validation details are shown so the user can fix the field", () => {
    expect(describeError(new ApiError(400, "validation_failed", "invalid", ["latitude: number between -90 and 90 required"]))).toContain("latitude");
  });
  it("server errors and unknown codes never leak the raw message", () => {
    expect(describeError(new ApiError(500, "weird", "SQL exploded at row 5"))).not.toContain("SQL");
    expect(describeError(new ApiError(418, "teapot", "I am a teapot"))).not.toContain("teapot");
  });
  it("non-API errors are generic", () => expect(describeError(new Error("secret internals"))).toBe("Something went wrong."));
  it("detects the MFA-enrolment case", () => {
    expect(needsMfaEnrollment(new ApiError(403, "mfa_enrollment_required", ""))).toBe(true);
    expect(needsMfaEnrollment(new ApiError(403, "forbidden", ""))).toBe(false);
  });
});

describe("matchPath", () => {
  it("matches and decodes params", () => {
    expect(matchPath("/orgs/:id", "/orgs/abc")).toEqual({ id: "abc" });
    expect(matchPath("/orgs/:id", "/orgs/a%20b?x=1")).toEqual({ id: "a b" });
  });
  it("rejects other shapes", () => {
    for (const p of ["/orgs", "/orgs/a/b", "/masjids/a", "/"]) expect(matchPath("/orgs/:id", p)).toBeNull();
  });
});
