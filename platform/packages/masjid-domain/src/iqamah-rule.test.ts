import { describe, expect, it } from "vitest";
import { dayView, formatLocal, getTimesForMasjid, PRAYERS, type MasjidTimesConfig } from "./index.ts";

const nyc: MasjidTimesConfig = { latitude: 40.7128, longitude: -74.006, timeZone: "America/New_York", method: "NorthAmerica", asr: "standard" };
const mins = (hhmm: string) => { const [h, m] = hhmm.split(":").map(Number) as [number, number]; return h * 60 + m; };

describe('iqamah rule: "N minutes after the adhan"', () => {
  it("is exactly N minutes after that day's adhan, all year round (it follows the moving adhan)", () => {
    for (const date of ["2026-01-15", "2026-03-08", "2026-06-21", "2026-09-23", "2026-11-01", "2026-12-21"]) {
      const t = getTimesForMasjid({ ...nyc, iqamah: { maghrib: { after: 5 }, isha: { after: 20 } } }, date);
      expect(t.maghrib.iqamah!.getTime() - t.maghrib.adhan.getTime()).toBe(5 * 60_000);
      expect(t.isha.iqamah!.getTime() - t.isha.adhan.getTime()).toBe(20 * 60_000);
    }
  });
  it("the displayed iqamah moves day to day with the adhan, which a fixed time would not", () => {
    const cfg = { ...nyc, iqamah: { maghrib: { after: 5 } } };
    const a = dayView(cfg, "2026-01-15").times.maghrib, b = dayView(cfg, "2026-06-21").times.maghrib;
    expect(mins(a.iqamah!) - mins(a.adhan)).toBe(5);
    expect(mins(b.iqamah!) - mins(b.adhan)).toBe(5);
    expect(a.iqamah).not.toBe(b.iqamah);
  });
  it("follows an admin-set adhan too", () => {
    const v = dayView({ ...nyc, adhanOverride: { maghrib: "17:00" }, iqamah: { maghrib: { after: 10 } } }, "2026-01-15").times.maghrib;
    expect([v.adhan, v.iqamah, v.source]).toEqual(["17:00", "17:10", "admin"]);
  });
  it("0 minutes means the iqamah is the adhan; the view says which kind of rule it is", () => {
    const v = dayView({ ...nyc, iqamah: { dhuhr: { after: 0 }, asr: "15:30" } }, "2026-01-15").times;
    expect(v.dhuhr.iqamah).toBe(v.dhuhr.adhan);
    expect(v.dhuhr.iqamahAfter).toBe(0);
    expect(v.asr.iqamah).toBe("15:30");
    expect(v.asr).not.toHaveProperty("iqamahAfter");
  });
  it("works across midnight and across the daylight-saving jump", () => {
    const late = dayView({ ...nyc, adhanOverride: { isha: "23:58" }, iqamah: { isha: { after: 5 } } }, "2026-01-15").times.isha;
    expect(late.iqamah).toBe("00:03");
    // Spring forward 2026-03-08 02:00 -> 03:00: an offset is a duration, so it is 20 real minutes either side.
    const t = getTimesForMasjid({ ...nyc, adhanOverride: { fajr: "01:50" }, iqamah: { fajr: { after: 20 } } }, "2026-03-08").fajr;
    expect(t.iqamah!.getTime() - t.adhan.getTime()).toBe(20 * 60_000);
    expect(formatLocal(t.iqamah!, nyc.timeZone)).toBe("03:10");
  });
  it("a rule for sunrise is ignored (sunrise has no iqamah)", () => {
    const t = getTimesForMasjid({ ...nyc, iqamah: { sunrise: { after: 5 } } as never }, "2026-01-15");
    expect(t.sunrise.iqamah).toBeUndefined();
  });
  it("fixed and rule iqamah can be mixed across prayers", () => {
    const v = dayView({ ...nyc, iqamah: { fajr: "06:15", dhuhr: { after: 15 }, maghrib: { after: 5 } } }, "2026-01-15").times;
    expect(PRAYERS.filter((p) => v[p].iqamah)).toEqual(["fajr", "dhuhr", "maghrib"]);
  });
});
