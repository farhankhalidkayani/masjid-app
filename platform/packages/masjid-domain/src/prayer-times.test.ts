import { describe, expect, it } from "vitest";
import { formatLocal, getTimesForMasjid, PRAYERS, zonedTime, type MasjidTimesConfig } from "./index";

const nyc: MasjidTimesConfig = {
  latitude: 40.7128, longitude: -74.006, timeZone: "America/New_York", method: "NorthAmerica", asr: "standard",
};
const local = (cfg: MasjidTimesConfig, date: string) =>
  Object.fromEntries(PRAYERS.map((p) => [p, formatLocal(getTimesForMasjid(cfg, date)[p].adhan, cfg.timeZone)]));

describe("getTimesForMasjid golden files", () => {
  it("NYC, winter day", () => {
    expect(local(nyc, "2026-01-15")).toMatchInlineSnapshot(`
      {
        "asr": "14:35",
        "dhuhr": "12:07",
        "fajr": "05:58",
        "isha": "18:14",
        "maghrib": "16:53",
        "sunrise": "07:18",
      }
    `);
  });
  it("NYC, DST start day (2026-03-08) stays in masjid-local time", () => {
    expect(local(nyc, "2026-03-08")).toMatchInlineSnapshot(`
      {
        "asr": "16:23",
        "dhuhr": "13:08",
        "fajr": "06:04",
        "isha": "20:10",
        "maghrib": "18:55",
        "sunrise": "07:19",
      }
    `);
  });
  it("NYC, DST end day (2026-11-01)", () => {
    expect(local(nyc, "2026-11-01")).toMatchInlineSnapshot(`
      {
        "asr": "14:28",
        "dhuhr": "11:41",
        "fajr": "05:10",
        "isha": "18:09",
        "maghrib": "16:52",
        "sunrise": "06:26",
      }
    `);
  });
  it("result does not depend on the server's time zone", () => {
    const orig = process.env.TZ;
    const a = local(nyc, "2026-03-08");
    process.env.TZ = "Pacific/Auckland";
    const b = local(nyc, "2026-03-08");
    process.env.TZ = orig;
    expect(b).toEqual(a);
  });
});

describe("admin overrides are the source of truth", () => {
  it("manual adhan and iqamah replace calculation", () => {
    const t = getTimesForMasjid({ ...nyc, adhanOverride: { fajr: "05:30" }, iqamah: { fajr: "05:50" } }, "2026-03-08");
    expect(formatLocal(t.fajr.adhan, nyc.timeZone)).toBe("05:30");
    expect(formatLocal(t.fajr.iqamah!, nyc.timeZone)).toBe("05:50");
    expect(t.fajr.source).toBe("admin");
    expect(t.dhuhr.source).toBe("calculated");
  });
  it("zonedTime handles the spring-forward offset (EST -> EDT)", () => {
    expect(zonedTime("2026-03-07", "12:00", "America/New_York").toISOString()).toBe("2026-03-07T17:00:00.000Z");
    expect(zonedTime("2026-03-08", "12:00", "America/New_York").toISOString()).toBe("2026-03-08T16:00:00.000Z");
  });
});
