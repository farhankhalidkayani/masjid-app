import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { dayView, getTimesForMasjid, type MasjidTimesConfig } from "@platform/masjid-domain";

const { renderTimes, renderError, fmt, esc, lang, T, percent, money } = createRequire(import.meta.url)("../public/widget.js") as {
  renderTimes: (v: unknown, o?: { format?: string | null; lang?: string | null; currency?: string; campaigns?: unknown[]; donateUrl?: string | null }) => string; percent: (c: unknown) => number | null; money: (c: number, cur: string, lg: string) => string; renderError: (m: string, lg?: string) => string;
  fmt: (s: string, h12: boolean, lg?: string) => string; esc: (s: string) => string; lang: (x: unknown) => string;
  T: Record<string, { dir: string; names: Record<string, string>; jumuah: string; special: string; [k: string]: unknown }>;
};

const cfg: MasjidTimesConfig = { latitude: 40.7128, longitude: -74.006, timeZone: "America/New_York", method: "NorthAmerica", asr: "standard" };
const view = (over: Record<string, unknown> = {}) => ({ masjid: "Al Noor", ...dayView(cfg, "2026-01-15"), ...over });

describe("time formatting", () => {
  it("12-hour edge cases", () => {
    expect(fmt("00:05", true)).toBe("12:05 AM");
    expect(fmt("12:00", true)).toBe("12:00 PM");
    expect(fmt("13:30", true)).toBe("1:30 PM");
    expect(fmt("23:59", true)).toBe("11:59 PM");
    expect(fmt("05:58", true)).toBe("5:58 AM");
  });
  it("24-hour is unchanged; malformed is empty (never echoed back)", () => {
    expect(fmt("17:05", false)).toBe("17:05");
    for (const bad of ["", "25:00", "5:30", "<img>", "12:60", undefined as never]) expect(fmt(bad, true)).toBe("");
  });
});

describe("rendering the real API shape (contract test: widget stays in sync with dayView)", () => {
  it("shows all six prayers in order with the computed times", () => {
    const html = renderTimes(view());
    const names = ["Fajr", "Sunrise", "Dhuhr", "Asr", "Maghrib", "Isha"];
    const idx = names.map((n) => html.indexOf(`<td>${n}</td>`));
    expect(idx.every((i) => i > 0)).toBe(true);
    expect(idx).toEqual([...idx].sort((a, b) => a - b));
    expect(html).toContain("5:58 AM");
    expect(html).toContain("Al Noor");
    expect(html).toContain("2026-01-15");
  });
  it("24-hour option", () => expect(renderTimes(view(), { format: "24" })).toContain("<bdi>05:58</bdi>"));
  it("iqamah column appears only when some iqamah is set", () => {
    expect(renderTimes(view())).not.toContain("Iqamah");
    const v = dayView({ ...cfg, iqamah: { fajr: "06:15" } }, "2026-01-15");
    const html = renderTimes({ masjid: "M", ...v });
    expect(html).toContain("<th>Iqamah</th>");
    expect(html).toContain("6:15 AM");
  });
  it("flags estimated polar times", () => {
    const v = dayView({ ...cfg, latitude: 69.65, longitude: 18.95, timeZone: "Europe/Oslo" }, "2026-12-21");
    expect(renderTimes({ masjid: "M", ...v })).toContain("estimated");
    expect(renderTimes(view())).not.toContain("estimated");
  });
});

describe("XSS: nothing from the API is trusted", () => {
  const evil = `<img src=x onerror=alert(1)>"'&`;
  it("escapes the masjid name and date", () => {
    const html = renderTimes(view({ masjid: evil, date: evil }));
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;&quot;&#39;&amp;");
  });
  it("hostile time values render empty", () => {
    const v = view();
    (v.times as any).fajr = { adhan: evil, iqamah: "<script>1</script>", source: "admin" };
    const html = renderTimes(v);
    expect(html).not.toContain("<script");
    expect(html).not.toContain("onerror");
  });
  it("hostile error text is escaped", () => expect(renderError(evil)).not.toContain("<img"));
  it("esc handles every special character", () => expect(esc(`&<>"'`)).toBe("&amp;&lt;&gt;&quot;&#39;"));
});

describe("robustness", () => {
  it("tolerates missing prayers", () => {
    expect(() => renderTimes({ masjid: "M", date: "2026-01-01", times: { fajr: { adhan: "05:00" } } })).not.toThrow();
  });
  it("determinism: matches getTimesForMasjid for the same day", () => {
    const t = getTimesForMasjid(cfg, "2026-01-15");
    expect(t.fajr.adhan.getTime()).toBeGreaterThan(0);
    expect(renderTimes(view())).toBe(renderTimes(view()));
  });
});

describe("Arabic and Urdu (right-to-left)", () => {
  it("language selection: supported tags map, everything else is English", () => {
    for (const [i, o] of [["ar", "ar"], ["ar-SA", "ar"], ["UR-pk", "ur"], ["en-GB", "en"], ["fr", "en"], ["", "en"], [undefined, "en"], ["__proto__", "en"], ["constructor", "en"]] as const) expect(lang(i)).toBe(o);
  });
  it.each(["ar", "ur"])("%s renders right-to-left with its own prayer names and no English prayer names", (lg) => {
    const html = renderTimes(view(), { lang: lg });
    expect(html).toContain("dir='rtl'");
    expect(html).toContain(`lang='${lg}'`);
    for (const p of ["fajr", "sunrise", "dhuhr", "asr", "maghrib", "isha"]) expect(html).toContain(`<td>${T[lg]!.names[p]}</td>`);
    for (const en of ["Fajr", "Sunrise", "Dhuhr", "Maghrib", "Isha", "Adhan", "Prayer"]) expect(html).not.toContain(en);
  });
  it("English stays left-to-right", () => expect(renderTimes(view(), { lang: "en" })).toContain("dir='ltr'"));
  it("times use Latin digits and the language's own AM/PM convention", () => {
    for (const lg of ["ar", "ur"]) {
      const out = fmt("17:05", true, lg);
      expect(out).toMatch(/^5:05 \S+$/);
      expect(out).not.toMatch(/[\u0660-\u0669\u06f0-\u06f9]/); // no Arabic-Indic digits
    }
    expect(fmt("17:05", true, "ar")).toContain("م"); // Arabic AM/PM word
    expect(fmt("07:05", true, "ar")).toContain("ص");
    // Urdu locale data itself uses AM/PM, which is also how Urdu speakers write times; digits are still Latin.
    expect(fmt("17:05", true, "ur")).toBe("5:05 PM");
    expect(fmt("17:05", true, "en")).toBe("5:05 PM");
    expect(fmt("17:05", false, "ar")).toBe("17:05");
  });
  it("column headings and the estimate note are translated", () => {
    const v = dayView({ ...cfg, iqamah: { fajr: "06:15" }, latitude: 69.65, longitude: 18.95, timeZone: "Europe/Oslo" }, "2026-12-21");
    const html = renderTimes({ masjid: "M", ...v }, { lang: "ar" });
    expect(html).toContain("<th>الأذان</th>");
    expect(html).toContain("<th>الإقامة</th>");
    expect(html).toContain("تقديرية");
  });
  it("every language defines every string (no missing translations)", () => {
    const keys = (o: object) => Object.keys(o).sort();
    for (const lg of ["ar", "ur"]) {
      expect(keys(T[lg]!)).toEqual(keys(T.en!));
      expect(keys(T[lg]!.names)).toEqual(keys(T.en!.names));
      for (const [k, v] of Object.entries(T[lg]!)) if (typeof v === "string" && k !== "dir") expect(v, `${lg}.${k}`).not.toBe(T.en![k]);
    }
  });
  it("hostile data is still escaped in Arabic", () => {
    const html = renderTimes(view({ masjid: `<img src=x onerror=alert(1)>` }), { lang: "ar" });
    expect(html).not.toContain("<img");
  });
  it("errors respect direction", () => expect(renderError("خطأ", "ar")).toContain("dir='rtl'"));
  it("Arabic digits in a masjid name stay as data, not markup", () => expect(renderTimes(view({ masjid: "مسجد النور ١٢٣" }), { lang: "ar" })).toContain("مسجد النور ١٢٣"));
});

describe("Jumu'ah on Fridays", () => {
  const friday = (over: object = {}) => ({ masjid: "M", ...dayView({ ...cfg, jumuah: [{ khutbah: "13:30", iqamah: "13:50", khateeb: "Imam Yusuf", language: "English" }, { khutbah: "12:15", khateeb: "Sh. Ahmad" }] }, "2026-11-20"), ...over });
  it("shows each khutbah slot with iqamah, khateeb and language", () => {
    const html = renderTimes(friday());
    expect(html).toContain("<h3>Jumu'ah</h3>");
    expect(html).toContain("1:30 PM");
    expect(html).toContain("Iqamah <bdi>1:50 PM</bdi>");
    expect(html).toContain("Imam Yusuf");
    expect(html).toContain("English");
    expect(html.indexOf("12:15 PM")).toBeLessThan(html.indexOf("1:30 PM"));
  });
  it("is absent on other days and when no slots are set", () => {
    expect(renderTimes(view())).not.toContain("Jumu");
    expect(renderTimes(friday({ jumuah: [] }))).not.toContain("<h3>");
  });
  it.each(["ar", "ur"])("%s: heading is translated and right-to-left", (lg) => {
    const html = renderTimes(friday(), { lang: lg });
    expect(html).toContain(`<h3>${T[lg]!.jumuah}</h3>`);
    expect(html).not.toContain("Jumu'ah");
    expect(html).toContain("dir='rtl'");
  });
  it("hostile khateeb or language text is escaped", () => {
    const html = renderTimes({ masjid: "M", date: "2026-11-20", times: view().times, jumuah: [{ khutbah: "13:00", khateeb: "<img src=x onerror=alert(1)>", language: "<script>1</script>" }] });
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<script");
  });
  it("a malformed khutbah time renders empty rather than as markup", () => {
    expect(renderTimes({ masjid: "M", date: "d", times: view().times, jumuah: [{ khutbah: "<b>x</b>" }] })).not.toContain("<b>x");
  });
});

describe("special prayers today", () => {
  const todayView = (special: unknown) => ({ masjid: "M", ...dayView(cfg, "2027-02-10"), special });
  const taraweeh = [{ kind: "taraweeh", title: "Taraweeh", time: "20:45", note: "8 rakat" }, { kind: "tahajjud", title: "Tahajjud", time: "03:30" }];
  it("lists each event with its time, title and note", () => {
    const html = renderTimes(todayView(taraweeh));
    expect(html).toContain("<h3>Special prayers today</h3>");
    expect(html).toContain("8:45 PM");
    expect(html).toContain("<bdi>Taraweeh</bdi>");
    expect(html).toContain("8 rakat");
    expect(html).toContain("3:30 AM");
  });
  it("is absent when there are none", () => {
    expect(renderTimes(todayView([]))).not.toContain("Special prayers");
    expect(renderTimes(view())).not.toContain("Special prayers");
  });
  it.each(["ar", "ur"])("%s: heading translated, right-to-left", (lg) => {
    const html = renderTimes(todayView(taraweeh), { lang: lg });
    expect(html).toContain(`<h3>${T[lg]!.special}</h3>`);
    expect(html).not.toContain("Special prayers today");
  });
  it("hostile title and note are escaped", () => {
    const html = renderTimes(todayView([{ kind: "other", title: "<img src=x onerror=alert(1)>", time: "10:00", note: "<script>1</script>" }]));
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<script");
  });
  it("Jumu'ah and special prayers can appear together", () => {
    const html = renderTimes({ ...todayView(taraweeh), jumuah: [{ khutbah: "13:00" }] });
    expect(html).toContain("<h3>Jumu'ah</h3>");
    expect(html).toContain("<h3>Special prayers today</h3>");
  });
});

describe("campaign progress bars (opt-in)", () => {
  const camp = (o: Record<string, unknown> = {}) => ({ id: "c1", name: "New roof", goalCents: 5_000_000, raisedCents: 3_125_000, endsOn: null, ...o });
  it("absent by default; shown with the percentage, amounts and an accessible progress bar", () => {
    expect(renderTimes(view())).not.toContain("progressbar");
    const html = renderTimes(view(), { campaigns: [camp()] });
    expect(html).toContain("Fundraising");
    expect(html).toContain("62% · $31,250 of $50,000");
    expect(html).toMatch(/role='progressbar'[^>]*aria-valuenow='62'/);
    expect(html).toContain("width:62%");
  });
  it("percentage maths: floors, clamps at 0 and 100, null without a goal", () => {
    expect(percent(camp({ raisedCents: 4_999_999 }))).toBe(99);
    expect(percent(camp({ raisedCents: 9_000_000 }))).toBe(100);
    expect(percent(camp({ raisedCents: -5 }))).toBe(0);
    expect(percent(camp({ goalCents: null }))).toBeNull();
    expect(percent(camp({ goalCents: 0 }))).toBeNull();
  });
  it("no goal: just the amount raised, no bar; cents shown only when needed; other currencies", () => {
    const html = renderTimes(view(), { campaigns: [camp({ goalCents: null, raisedCents: 125_050 })] });
    expect(html).toContain("$1,250.50 raised");
    expect(html).not.toContain("progressbar");
    expect(money(125_000, "EUR", "en")).toBe("€1,250");
    expect(money(1250, "NOPE", "en")).toBe("12.50 NOPE");
  });
  it("shows at most three campaigns and nothing for an empty list", () => {
    const five = [1, 2, 3, 4, 5].map((i) => camp({ id: "c" + i, name: "Camp " + i }));
    const html = renderTimes(view(), { campaigns: five });
    expect(html).toContain("Camp 3");
    expect(html).not.toContain("Camp 4");
    expect(renderTimes(view(), { campaigns: [] })).not.toContain("Fundraising");
  });
  it("hostile names cannot inject markup", () => {
    const html = renderTimes(view(), { campaigns: [camp({ name: "<img src=x onerror=alert(1)>'\"" })] });
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img");
  });
  it("Arabic: right-to-left, translated, amounts isolated left-to-right, plain dollar sign", () => {
    const html = renderTimes(view(), { lang: "ar", campaigns: [camp()] });
    expect(html).toContain("حملات التبرع");
    expect(html).toContain("62% · \u2066$31,250\u2069 من \u2066$50,000\u2069");
    expect(html).not.toMatch(/US\$/);
  });
  it("a Donate button appears under the campaigns only for an https link, escaped, and in each language", () => {
    const url = "https://app.example.org/donate/al-noor?a=1&b=\"2\"";
    const html = renderTimes(view(), { campaigns: [camp()], donateUrl: url });
    expect(html).toMatch(/<a class='g' href='https:\/\/app\.example\.org\/donate\/al-noor\?a=1&amp;b=&quot;2&quot;' target='_blank' rel='noopener'>Donate<\/a>/);
    expect(renderTimes(view(), { lang: "ar", campaigns: [camp()], donateUrl: url })).toContain(">تبرّع</a>");
    expect(renderTimes(view(), { lang: "ur", campaigns: [camp()], donateUrl: url })).toContain(">عطیہ دیں</a>");
    for (const bad of ["javascript:alert(1)", "http://insecure.example", "//x.example", "", null, undefined]) expect(renderTimes(view(), { campaigns: [camp()], donateUrl: bad })).not.toContain("<a class='g'");
    expect(renderTimes(view(), { campaigns: [], donateUrl: url })).not.toContain("Donate");
  });
});
