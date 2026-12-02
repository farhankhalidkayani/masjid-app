import { describe, expect, it } from "vitest";
import { dayView, type MasjidTimesConfig, type SpecialEvent } from "./index.ts";

const base: MasjidTimesConfig = { latitude: 40.7128, longitude: -74.006, timeZone: "America/New_York", method: "NorthAmerica", asr: "standard" };
const ev = (o: Partial<SpecialEvent> = {}): SpecialEvent => ({ kind: "taraweeh", title: "Taraweeh", startsOn: "2027-02-08", endsOn: "2027-03-09", time: "20:45", ...o });
const on = (special: SpecialEvent[], date: string) => dayView({ ...base, special }, date).special;

describe("special prayers on date ranges", () => {
  it("a range covers its first and last day (inclusive) and nothing outside", () => {
    const s = [ev()];
    expect(on(s, "2027-02-07")).toBeUndefined();
    expect(on(s, "2027-02-08")).toEqual([{ kind: "taraweeh", title: "Taraweeh", time: "20:45" }]);
    expect(on(s, "2027-02-20")).toHaveLength(1);
    expect(on(s, "2027-03-09")).toHaveLength(1);
    expect(on(s, "2027-03-10")).toBeUndefined();
  });
  it("a single-day event (Eid) appears that day only", () => {
    const eid = ev({ kind: "eid_fitr", title: "Eid al-Fitr prayer", startsOn: "2027-03-10", endsOn: "2027-03-10", time: "08:30", note: "Bring a prayer mat" });
    expect(on([eid], "2027-03-10")).toEqual([{ kind: "eid_fitr", title: "Eid al-Fitr prayer", time: "08:30", note: "Bring a prayer mat" }]);
    expect(on([eid], "2027-03-09")).toBeUndefined();
    expect(on([eid], "2027-03-11")).toBeUndefined();
  });
  it("overlapping events are all shown, earliest time first (ties by title)", () => {
    const s = [ev({ title: "Taraweeh", time: "20:45" }), ev({ kind: "tahajjud", title: "Tahajjud", time: "03:30" }), ev({ kind: "other", title: "Quran circle", time: "20:45" })];
    expect(on(s, "2027-02-20")!.map((e) => e.title)).toEqual(["Tahajjud", "Quran circle", "Taraweeh"]);
  });
  it("ranges crossing a month or year end work (string dates compare correctly)", () => {
    const s = [ev({ startsOn: "2026-12-28", endsOn: "2027-01-03" })];
    for (const d of ["2026-12-28", "2026-12-31", "2027-01-01", "2027-01-03"]) expect(on(s, d), d).toHaveLength(1);
    for (const d of ["2026-12-27", "2027-01-04", "2026-02-01"]) expect(on(s, d), d).toBeUndefined();
  });
  it("is absent when there are none, and leaves the regular times alone", () => {
    expect(on([], "2027-02-20")).toBeUndefined();
    expect(on(undefined as never, "2027-02-20")).toBeUndefined();
    const withEv = dayView({ ...base, special: [ev()] }, "2027-02-20"), without = dayView(base, "2027-02-20");
    expect(withEv.times).toEqual(without.times);
  });
  it("does not mutate the configuration", () => {
    const s = [ev({ title: "B", time: "21:00" }), ev({ title: "A", time: "20:00" })];
    const before = JSON.stringify(s);
    dayView({ ...base, special: s }, "2027-02-20");
    expect(JSON.stringify(s)).toBe(before);
  });
  it("works together with Jumu'ah on a Friday", () => {
    const v = dayView({ ...base, jumuah: [{ khutbah: "13:00" }], special: [ev()] }, "2027-02-12"); // a Friday
    expect(v.jumuah).toHaveLength(1);
    expect(v.special).toHaveLength(1);
  });
});
