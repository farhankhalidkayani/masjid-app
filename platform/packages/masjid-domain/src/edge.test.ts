import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CalculationMethod } from "adhan";
import { describe, expect, it } from "vitest";
import { formatLocal, getTimesForMasjid, PRAYERS, type MasjidTimesConfig } from "./index.ts";

const base = { method: "MuslimWorldLeague", asr: "standard" } as const;
const cities: Record<string, MasjidTimesConfig> = {
  london: { ...base, latitude: 51.5074, longitude: -0.1278, timeZone: "Europe/London" },
  jakarta: { ...base, latitude: -6.2088, longitude: 106.8456, timeZone: "Asia/Jakarta" },
  sydney: { ...base, latitude: -33.8688, longitude: 151.2093, timeZone: "Australia/Sydney" },
  makkah: { ...base, latitude: 21.4225, longitude: 39.8262, timeZone: "Asia/Riyadh", method: "UmmAlQura" },
  tromso: { ...base, latitude: 69.6492, longitude: 18.9553, timeZone: "Europe/Oslo" },
  reykjavik: { ...base, latitude: 64.1466, longitude: -21.9426, timeZone: "Atlantic/Reykjavik" },
};
const dates = ["2026-01-01", "2026-03-21", "2026-06-21", "2026-09-23", "2026-12-21"];

describe("every city, every season", () => {
  for (const [name, cfg] of Object.entries(cities)) {
    for (const d of dates) {
      it(`${name} ${d}: all six times are valid and chronological`, () => {
        const t = getTimesForMasjid(cfg, d);
        const ms = PRAYERS.map((p) => t[p].adhan.getTime());
        PRAYERS.forEach((p, i) => expect(Number.isNaN(ms[i]), `${p} is Invalid Date`).toBe(false));
        expect(ms, "fajr < sunrise < dhuhr < asr < maghrib < isha").toEqual([...ms].sort((a, b) => a - b));
      });
    }
  }
});

describe("known-good anchors", () => {
  it("Jakarta has no DST: dhuhr is ~12:00 local all year", () => {
    for (const d of dates) {
      const [h] = formatLocal(getTimesForMasjid(cities.jakarta!, d).dhuhr.adhan, "Asia/Jakarta").split(":").map(Number);
      expect(h).toBeGreaterThanOrEqual(11);
      expect(h).toBeLessThanOrEqual(12);
    }
  });
  it("London dhuhr moves ~1h with BST", () => {
    expect(formatLocal(getTimesForMasjid(cities.london!, "2026-01-15").dhuhr.adhan, "Europe/London")).toMatch(/^12:/);
    expect(formatLocal(getTimesForMasjid(cities.london!, "2026-07-15").dhuhr.adhan, "Europe/London")).toMatch(/^13:/);
  });
  it("Hanafi asr is later than standard asr", () => {
    const std = getTimesForMasjid(cities.makkah!, "2026-03-21").asr.adhan.getTime();
    const han = getTimesForMasjid({ ...cities.makkah!, asr: "hanafi" }, "2026-03-21").asr.adhan.getTime();
    expect(han).toBeGreaterThan(std);
  });
  it("southern hemisphere: Sydney sunrise is earlier in December than June", () => {
    const mins = (d: Date) => { const [h, m] = formatLocal(d, "Australia/Sydney").split(":").map(Number) as [number, number]; return h * 60 + m; };
    expect(mins(getTimesForMasjid(cities.sydney!, "2026-12-21").sunrise.adhan)).toBeLessThan(mins(getTimesForMasjid(cities.sydney!, "2026-06-21").sunrise.adhan));
  });
});

describe("input robustness", () => {
  it("every supported method yields valid times", () => {
    for (const m of Object.keys(CalculationMethod).filter((k) => k !== "Other")) {
      const t = getTimesForMasjid({ ...cities.makkah!, method: m as never }, "2026-03-21");
      for (const p of PRAYERS) expect(Number.isNaN(t[p].adhan.getTime()), `${m}/${p}`).toBe(false);
    }
  });
  it("is deterministic", () => {
    expect(getTimesForMasjid(cities.london!, "2026-05-05")).toEqual(getTimesForMasjid(cities.london!, "2026-05-05"));
  });
});

describe("polar fallback", () => {
  it("flags approximated times when the sun does not rise (Tromso, midwinter)", () => {
    expect(getTimesForMasjid(cities.tromso!, "2026-12-21").sunrise.approximated).toBe(true);
  });
  it("does not flag normal locations", () => {
    expect(getTimesForMasjid(cities.london!, "2026-06-21").fajr.approximated).toBeUndefined();
  });
  it("admin-set times are never marked approximated", () => {
    const t = getTimesForMasjid({ ...cities.tromso!, adhanOverride: { sunrise: "10:00" } }, "2026-12-21");
    expect(t.sunrise.approximated).toBeUndefined();
    expect(t.sunrise.source).toBe("admin");
  });
});

describe("drift guards", () => {
  it("method list in TypeScript equals the SQL CHECK on masjids.calc_method", () => {
    const sql = readFileSync(join(import.meta.dirname, "../../db/migrations/0001_init.sql"), "utf8");
    const block = sql.match(/calc_method text[^;]*?check \(calc_method in \(([^)]*)\)\)/s)![1]!;
    const inSql = [...block.matchAll(/'(\w+)'/g)].map((m) => m[1]!).sort();
    expect(inSql).toEqual(Object.keys(CalculationMethod).filter((k) => k !== "Other").sort());
  });
});
