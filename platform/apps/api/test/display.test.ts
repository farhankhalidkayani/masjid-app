import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const d = createRequire(import.meta.url)("../public/display.js") as Record<string, any>;
type Day = Record<string, { adhan: string; iqamah?: string }>;
const day: Day = {
  fajr: { adhan: "05:30", iqamah: "05:50" }, sunrise: { adhan: "07:10" }, dhuhr: { adhan: "12:07", iqamah: "12:30" },
  asr: { adhan: "14:35", iqamah: "15:00" }, maghrib: { adhan: "16:53", iqamah: "16:58" }, isha: { adhan: "18:14", iqamah: "19:30" },
};
const secs = (h: number, m = 0, s = 0) => h * 3600 + m * 60 + s;

describe("localNow: the masjid's own wall clock", () => {
  it("converts an instant to local date and seconds, with DST", () => {
    expect(d.localNow("America/New_York", Date.UTC(2026, 0, 15, 18, 0, 0))).toEqual({ date: "2026-01-15", secs: secs(13) });
    expect(d.localNow("America/New_York", Date.UTC(2026, 6, 15, 18, 0, 0))).toEqual({ date: "2026-07-15", secs: secs(14) }); // EDT
    expect(d.localNow("Asia/Tokyo", Date.UTC(2026, 0, 15, 16, 30, 5))).toEqual({ date: "2026-01-16", secs: secs(1, 30, 5) });
  });
  it("midnight is 00:00:00, never 24:00:00", () => {
    expect(d.localNow("America/New_York", Date.UTC(2026, 0, 15, 5, 0, 0))).toEqual({ date: "2026-01-15", secs: 0 });
    expect(d.localNow("UTC", Date.UTC(2026, 0, 15, 0, 0, 0)).secs).toBe(0);
  });
  it("spring-forward day: 2026-03-08 07:30Z is 03:30 EDT", () => {
    expect(d.localNow("America/New_York", Date.UTC(2026, 2, 8, 7, 30, 0))).toEqual({ date: "2026-03-08", secs: secs(3, 30) });
  });
});

describe("events and the countdown", () => {
  it("orders adhan, sunrise and iqamah chronologically; sunrise has no iqamah", () => {
    expect(d.events(day).map((e: any) => `${e.prayer}:${e.kind}`)).toEqual([
      "fajr:adhan", "fajr:iqamah", "sunrise:sunrise", "dhuhr:adhan", "dhuhr:iqamah", "asr:adhan", "asr:iqamah", "maghrib:adhan", "maghrib:iqamah", "isha:adhan", "isha:iqamah"]);
  });
  it("ignores malformed times and an iqamah that is not after its adhan", () => {
    const ev = d.events({ fajr: { adhan: "5:30", iqamah: "05:50" }, dhuhr: { adhan: "12:07", iqamah: "12:00" }, asr: { adhan: "25:00" } });
    expect(ev.map((e: any) => `${e.prayer}:${e.kind}`)).toEqual(["dhuhr:adhan"]);
  });
  it("counts down to the next adhan, then to its iqamah, then to the next prayer", () => {
    expect(d.nextEvent(day, day, secs(4))).toEqual({ prayer: "fajr", kind: "adhan", inSecs: secs(1, 30), tomorrow: false });
    expect(d.nextEvent(day, day, secs(5, 40))).toEqual({ prayer: "fajr", kind: "iqamah", inSecs: secs(0, 10), tomorrow: false });
    expect(d.nextEvent(day, day, secs(6))).toMatchObject({ prayer: "sunrise", kind: "sunrise" });
    expect(d.nextEvent(day, day, secs(13))).toEqual({ prayer: "asr", kind: "adhan", inSecs: secs(1, 35), tomorrow: false });
  });
  it("exactly at an event time moves on to the following one", () => {
    expect(d.nextEvent(day, day, secs(12, 7))).toMatchObject({ prayer: "dhuhr", kind: "iqamah" });
  });
  it("after the last event, rolls over to tomorrow's first, across midnight", () => {
    const tomorrow: Day = { ...day, fajr: { adhan: "05:31", iqamah: "05:51" } };
    expect(d.nextEvent(day, tomorrow, secs(22))).toEqual({ prayer: "fajr", kind: "adhan", inSecs: secs(2) + secs(5, 31), tomorrow: true });
  });
  it("without tomorrow's data there is nothing to count down to (shown as --:--)", () => {
    expect(d.nextEvent(day, undefined, secs(22))).toBeNull();
    expect(d.nextEvent(undefined, undefined, 0)).toBeNull();
  });
  it("current prayer: none before fajr, none between sunrise and dhuhr, isha until midnight", () => {
    expect(d.currentPrayer(day, secs(4))).toBeNull();
    expect(d.currentPrayer(day, secs(6))).toBe("fajr");
    expect(d.currentPrayer(day, secs(8))).toBeNull();
    expect(d.currentPrayer(day, secs(13))).toBe("dhuhr");
    expect(d.currentPrayer(day, secs(23, 59))).toBe("isha");
  });
  it("formatCountdown", () => {
    expect([0, 59, 60, 3599, 3600, 3725, 86399].map(d.formatCountdown)).toEqual(["00:00", "00:59", "01:00", "59:59", "1:00:00", "1:02:05", "23:59:59"]);
    expect(d.formatCountdown(-5)).toBe("00:00");
    expect(d.formatCountdown(61.9)).toBe("01:01");
  });
});

describe("Jumu'ah events", () => {
  const fri = { ...day, jumuah: [{ khutbah: "13:30", iqamah: "13:50", khateeb: "Imam" }, { khutbah: "12:15" }] };
  it("khutbah and iqamah of every slot are events, in time order", () => {
    const j = d.events(fri).filter((e: any) => e.prayer === "jumuah").map((e: any) => `${e.kind}@${e.secs}`);
    expect(j).toEqual([`khutbah@${secs(12, 15)}`, `khutbah@${secs(13, 30)}`, `iqamah@${secs(13, 50)}`]);
  });
  it("counts down to the next khutbah, then its iqamah", () => {
    expect(d.nextEvent(fri, fri, secs(12, 10))).toEqual({ prayer: "jumuah", kind: "khutbah", inSecs: secs(0, 5), tomorrow: false });
    expect(d.nextEvent(fri, fri, secs(12, 20))).toMatchObject({ prayer: "dhuhr", kind: "iqamah" }); // the 12:15 slot has passed
    expect(d.nextEvent(fri, fri, secs(13, 40))).toEqual({ prayer: "jumuah", kind: "iqamah", inSecs: secs(0, 10), tomorrow: false });
  });
  it("an iqamah not after its khutbah, or a malformed khutbah, is ignored", () => {
    expect(d.events({ jumuah: [{ khutbah: "13:00", iqamah: "12:00" }, { khutbah: "bad" }] }).map((e: any) => e.kind)).toEqual(["khutbah"]);
  });
  it("without slots, or when jumuah is not an array, nothing changes", () => {
    expect(d.events({ ...day, jumuah: undefined })).toEqual(d.events(day));
    expect(d.events({ ...day, jumuah: "x" })).toEqual(d.events(day));
  });
  it("Jumu'ah is never the 'current prayer' highlight", () => expect(d.currentPrayer(fri, secs(13, 35))).toBe("dhuhr"));
});

describe("special prayer events", () => {
  const sp = { ...day, special: [{ kind: "taraweeh", title: "Taraweeh", time: "20:45" }, { kind: "tahajjud", title: "Tahajjud", time: "03:30" }] };
  it("each special prayer is an event at its time, carrying its title", () => {
    const e = d.events(sp).filter((x: any) => x.prayer === "special").map((x: any) => `${x.title}@${x.secs}`);
    expect(e).toEqual([`Tahajjud@${secs(3, 30)}`, `Taraweeh@${secs(20, 45)}`]);
  });
  it("the countdown targets the next special prayer and names it", () => {
    expect(d.nextEvent(sp, sp, secs(19, 45))).toMatchObject({ prayer: "special", kind: "special", title: "Taraweeh", inSecs: secs(1) });
    expect(d.nextEvent(sp, sp, secs(19))).toMatchObject({ prayer: "isha", kind: "iqamah" }); // the 19:30 iqamah comes first
    expect(d.nextEvent(sp, sp, secs(2))).toMatchObject({ kind: "special", title: "Tahajjud" });
  });
  it("after the last event of the day it can roll into tomorrow's special prayer", () => {
    expect(d.nextEvent(day, sp, secs(23))).toMatchObject({ kind: "special", title: "Tahajjud", tomorrow: true, inSecs: secs(1) + secs(3, 30) });
  });
  it("malformed times and non-array values are ignored", () => {
    expect(d.events({ special: [{ title: "x", time: "bad" }] })).toEqual([]);
    expect(d.events({ ...day, special: "x" })).toEqual(d.events(day));
  });
  it("the 'in' wording exists in every language and keeps its placeholder", () => {
    for (const lg of ["en", "ar", "ur"]) expect(d.T[lg].until).toContain("{t}");
  });
});

describe("dates and clock text", () => {
  const ms = Date.UTC(2026, 10, 19, 15, 0, 0);
  it("Hijri date is Latin-digit and localised", () => {
    expect(d.hijri(ms, "UTC", "en")).toBe("Jumada II 9, 1448 AH"); // 19 Nov 2026 (Umm al-Qura)
    expect(d.hijri(Date.UTC(2026, 0, 15, 12), "UTC", "en")).toBe("Rajab 26, 1447 AH");
    expect(d.hijri(ms, "UTC", "ar")).toMatch(/^\d{1,2} [\u0600-\u06FF ]+ 144\d/);
    expect(d.hijri(ms, "UTC", "ar")).not.toMatch(/[\u0660-\u0669]/);
  });
  it("Gregorian date in each language", () => {
    expect(d.gregorian(ms, "UTC", "en")).toContain("November");
    expect(d.gregorian(ms, "UTC", "ar")).toContain("نوفمبر");
    expect(d.gregorian(ms, "UTC", "en")).toContain("2026");
  });
  it("clock: 12h and 24h, and midnight is 00:xx in 24h", () => {
    expect(d.clockText(Date.UTC(2026, 0, 15, 17, 5, 9), "UTC", "en", true)).toBe("5:05:09 PM");
    expect(d.clockText(Date.UTC(2026, 0, 15, 17, 5, 9), "UTC", "en", false)).toBe("17:05:09");
    expect(d.clockText(Date.UTC(2026, 0, 15, 0, 5, 9), "UTC", "en", false)).toBe("00:05:09");
  });
  it("time text uses Latin digits; Arabic uses ص/م", () => {
    expect(d.fmtTime("17:05", true, "en")).toBe("5:05 PM");
    expect(d.fmtTime("17:05", true, "ar")).toBe("5:05 م");
    expect(d.fmtTime("17:05", false, "ar")).toBe("17:05");
    expect(d.fmtTime("bad", true, "en")).toBe("");
  });
  it("addDays crosses month and year ends", () => {
    expect(d.addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(d.addDays("2028-02-28", 1)).toBe("2028-02-29");
    expect(d.addDays("2026-03-01", -1)).toBe("2026-02-28");
  });
});

describe("campaign thermometer maths", () => {
  const c = (raisedCents: number, goalCents: number | null = 500000) => ({ name: "Roof", goalCents, raisedCents });
  it("percent is a whole number clamped to 0..100, floored, and null without a goal", () => {
    expect([c(0), c(125000), c(499999), c(500000), c(900000), c(-5000)].map(d.percent)).toEqual([0, 25, 99, 100, 100, 0]);
    expect([d.percent(c(100, null)), d.percent(c(100, 0)), d.percent(null), d.percent(undefined)]).toEqual([null, null, null, null]);
  });
  it("money: language formatting with Latin digits, whole amounts without cents, any currency, never throws", () => {
    expect(d.money(125000, "USD", "en")).toBe("$1,250");
    expect(d.money(125000, "USD", "ar")).toBe("$1,250"); // a plain dollar sign in Arabic, not "US$"
    expect(d.money(1250, "USD", "en")).toBe("$12.50");
    expect(d.money(500, "EUR", "en")).toBe("€5");
    for (const lg of ["ar", "ur"]) { expect(d.money(123456, "USD", lg)).not.toMatch(/[\u0660-\u0669\u06f0-\u06f9]/); expect(d.money(123456, "USD", lg)).toMatch(/1,234\.56/); }
    expect(d.money(500, "XYZ?", "en")).toBe("5.00 XYZ?");
  });
  it("rotation: one campaign at a time, every 10 seconds, deterministic", () => {
    const list = [{ name: "a" }, { name: "b" }, { name: "c" }];
    expect([0, 9999, 10000, 20000, 30000].map((t) => d.pickCampaign(list, t).name)).toEqual(["a", "a", "b", "c", "a"]);
    expect([d.pickCampaign([], 0), d.pickCampaign(undefined, 0)]).toEqual([null, null]);
  });
  it("the wording exists in every language and keeps its placeholders", () => {
    for (const lg of ["en", "ar", "ur"]) { expect(d.T[lg].campOf).toContain("{raised}"); expect(d.T[lg].campOf).toContain("{goal}"); expect(d.T[lg].campRaised).toContain("{raised}"); }
  });
});

describe("announcement rotation", () => {
  const n = (title: string, priority = "normal") => ({ title, priority });
  it("none -> null", () => { expect(d.pickAnnouncement([], 0)).toBeNull(); expect(d.pickAnnouncement(undefined, 0)).toBeNull(); });
  it("rotates every 10 seconds through normal ones", () => {
    const list = [n("a"), n("b"), n("c")];
    expect([0, 9999, 10000, 20000, 30000].map((t) => d.pickAnnouncement(list, t).title)).toEqual(["a", "a", "b", "c", "a"]);
  });
  it("urgent ones pre-empt normal ones entirely", () => {
    const list = [n("a"), n("URGENT 1", "urgent"), n("b"), n("URGENT 2", "urgent")];
    const shown = new Set([0, 10000, 20000, 30000].map((t) => d.pickAnnouncement(list, t).title));
    expect([...shown].sort()).toEqual(["URGENT 1", "URGENT 2"]);
  });
});

describe("translations", () => {
  it("every language defines every string, and ar/ur are not left in English", () => {
    const keys = (o: object) => Object.keys(o).sort();
    for (const lg of ["ar", "ur"]) {
      expect(keys(d.T[lg])).toEqual(keys(d.T.en));
      expect(keys(d.T[lg].names)).toEqual(keys(d.T.en.names));
      for (const [k, v] of Object.entries(d.T[lg])) if (typeof v === "string" && k !== "dir") { expect(v, `${lg}.${k}`).not.toBe(d.T.en[k]); expect(v).toMatch(/[\u0600-\u06FF]/); }
    }
    expect(d.T.ar.dir).toBe("rtl"); expect(d.T.ur.dir).toBe("rtl"); expect(d.T.en.dir).toBe("ltr");
  });
  it("language tags map safely", () => {
    for (const [i, o] of [["ar-SA", "ar"], ["UR", "ur"], ["fr", "en"], [undefined, "en"], ["__proto__", "en"]] as const) expect(d.lang(i)).toBe(o);
  });
});
