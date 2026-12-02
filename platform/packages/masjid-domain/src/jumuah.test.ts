import { describe, expect, it } from "vitest";
import { dayView, isFriday, type MasjidTimesConfig } from "./index.ts";

const cfg: MasjidTimesConfig = {
  latitude: 40.7128, longitude: -74.006, timeZone: "America/New_York", method: "NorthAmerica", asr: "standard",
  jumuah: [{ khutbah: "13:30", iqamah: "13:50", khateeb: "Imam Yusuf", language: "English" }, { khutbah: "12:15", khateeb: "Sh. Ahmad", language: "Arabic" }],
};

describe("isFriday (calendar-date arithmetic, no time zones)", () => {
  it.each([["2026-11-20", true], ["2026-11-19", false], ["2026-11-21", false], ["2026-01-02", true], ["2028-02-25", true], ["2026-12-25", true], ["2027-01-01", true]])("%s -> %s", (d, v) => expect(isFriday(d)).toBe(v));
  it("exactly one day in seven over a leap year", () => {
    let n = 0;
    for (let i = 0; i < 366; i++) if (isFriday(new Date(Date.UTC(2028, 0, 1 + i)).toISOString().slice(0, 10))) n++;
    expect(n).toBe(52);
  });
});

describe("Jumu'ah in the day view", () => {
  it("appears on Fridays only, earliest khutbah first, with every field", () => {
    expect(dayView(cfg, "2026-11-20").jumuah).toEqual([
      { khutbah: "12:15", khateeb: "Sh. Ahmad", language: "Arabic" },
      { khutbah: "13:30", iqamah: "13:50", khateeb: "Imam Yusuf", language: "English" },
    ]);
    for (const d of ["2026-11-19", "2026-11-21", "2026-11-22", "2026-11-23", "2026-11-24", "2026-11-25", "2026-11-26"]) expect(dayView(cfg, d)).not.toHaveProperty("jumuah");
  });
  it("is absent when no slots are set, even on a Friday", () => {
    expect(dayView({ ...cfg, jumuah: [] }, "2026-11-20")).not.toHaveProperty("jumuah");
    expect(dayView({ ...cfg, jumuah: undefined }, "2026-11-20")).not.toHaveProperty("jumuah");
  });
  it("does not mutate or reorder the configuration", () => {
    const before = JSON.stringify(cfg);
    dayView(cfg, "2026-11-20");
    expect(JSON.stringify(cfg)).toBe(before);
  });
  it("Friday is the masjid's own calendar day, whatever the server's time zone", () => {
    const orig = process.env.TZ;
    process.env.TZ = "Pacific/Auckland";
    const v = dayView(cfg, "2026-11-20");
    process.env.TZ = orig;
    expect(v.jumuah).toHaveLength(2);
  });
  it("the regular prayer times are unchanged on Fridays", () => {
    const { jumuah: _j, ...friday } = dayView(cfg, "2026-11-20");
    expect(friday.times.dhuhr.adhan).toBe(dayView({ ...cfg, jumuah: [] }, "2026-11-20").times.dhuhr.adhan);
  });
});
