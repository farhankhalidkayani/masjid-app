import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb } from "@platform/db";
import { listSpecial, setSpecial, setJumuah, listJumuah, createAnnouncement, createMasjid, deleteAnnouncement, getMasjid, isValidDate, listAnnouncements, listMasjids, NotFoundError, publicAnnouncements, publicTimes, setTimes, timesFor, todayIn, updateMasjid, type MasjidInput } from "./index.ts";

let admin: pg.Client, pool: pg.Pool, close: () => Promise<void>;
const u: Record<string, string> = {};
let orgA: string, orgB: string;
const nyc: MasjidInput = { name: "NYC Masjid", slug: "nyc", latitude: 40.7128, longitude: -74.006, timeZone: "America/New_York", method: "NorthAmerica", asr: "standard" };

const mkUser = async (e: string) => (await admin.query("insert into users (email) values ($1) returning id", [e])).rows[0].id as string;
const org = async (name: string) => (await admin.query("insert into organizations (name) values ($1) returning id", [name])).rows[0].id as string;
const join = (o: string, user: string, role: string) => admin.query("insert into memberships (org_id,user_id,role) values ($1,$2,$3)", [o, user, role]);

beforeAll(async () => {
  ({ admin, pool, close } = await createTestDb("platform_test_masjid"));
  for (const n of ["owner", "content", "volunteer", "bob"]) u[n] = await mkUser(`${n}@m.test`);
  orgA = await org("A"); orgB = await org("B");
  await join(orgA, u.owner!, "owner"); await join(orgA, u.content!, "content"); await join(orgA, u.volunteer!, "volunteer"); await join(orgB, u.bob!, "owner");
});
afterAll(() => close());

describe("masjid CRUD", () => {
  let id: string;
  it("owner creates, lists and reads a masjid", async () => {
    id = await createMasjid(pool, u.owner!, orgA, nyc);
    expect((await listMasjids(pool, u.owner!, orgA)).map((m) => m.slug)).toEqual(["nyc"]);
    expect(await getMasjid(pool, u.volunteer!, id)).toMatchObject({ name: "NYC Masjid", method: "NorthAmerica", orgId: orgA });
  });
  it("slug is unique across the platform", async () => {
    await expect(createMasjid(pool, u.bob!, orgB, nyc)).rejects.toMatchObject({ code: "23505" });
  });
  it("volunteer and content cannot create or edit the masjid profile", async () => {
    await expect(createMasjid(pool, u.volunteer!, orgA, { ...nyc, slug: "v" })).rejects.toMatchObject({ code: "42501" });
    await expect(updateMasjid(pool, u.content!, id, { name: "x" })).rejects.toBeInstanceOf(NotFoundError);
  });
  it("update changes only given fields and never the slug", async () => {
    await updateMasjid(pool, u.owner!, id, { name: "Renamed", asr: "hanafi", slug: "hax" } as never);
    expect(await getMasjid(pool, u.owner!, id)).toMatchObject({ name: "Renamed", asr: "hanafi", slug: "nyc", latitude: 40.7128 });
  });
  it("other tenants see nothing and cannot edit", async () => {
    await expect(getMasjid(pool, u.bob!, id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(updateMasjid(pool, u.bob!, id, { name: "pwn" })).rejects.toBeInstanceOf(NotFoundError);
    expect(await listMasjids(pool, u.bob!, orgA)).toEqual([]);
  });
  it("DB rejects out-of-range coordinates and bad slugs", async () => {
    await expect(createMasjid(pool, u.owner!, orgA, { ...nyc, slug: "bad", latitude: 91 })).rejects.toMatchObject({ code: "23514" });
    await expect(createMasjid(pool, u.owner!, orgA, { ...nyc, slug: "Bad Slug" })).rejects.toMatchObject({ code: "23514" });
  });
});

describe("times: admin-set times are the source of truth", () => {
  let id: string;
  beforeAll(async () => { id = (await listMasjids(pool, u.owner!, orgA))[0]!.id; });

  it("with nothing set, everything is calculated", async () => {
    const d = await timesFor(pool, u.volunteer!, id, "2026-01-15");
    expect(Object.values(d.times).every((t) => t.source === "calculated")).toBe(true);
    expect(d.times.fajr.adhan).toBe("05:58");
  });
  it("content role sets adhan and iqamah; they appear for members and the public, identically", async () => {
    await setTimes(pool, u.content!, id, { fajr: { adhan: "05:30", iqamah: "05:50" }, isha: { iqamah: "20:30" } });
    const member = await timesFor(pool, u.volunteer!, id, "2026-01-15");
    expect(member.times.fajr).toEqual({ adhan: "05:30", iqamah: "05:50", source: "admin" });
    expect(member.times.isha.iqamah).toBe("20:30");
    expect(member.times.isha.source).toBe("calculated");
    const pub = await publicTimes(pool, "nyc", "2026-01-15");
    expect(pub!.times).toEqual(member.times);
    expect(pub!.masjid).toBe("Renamed");
  });
  it("partial updates keep other values; null clears; clearing everything reverts to calculated", async () => {
    await setTimes(pool, u.owner!, id, { fajr: { iqamah: "06:00" } });
    expect((await timesFor(pool, u.owner!, id, "2026-01-15")).times.fajr).toMatchObject({ adhan: "05:30", iqamah: "06:00" });
    await setTimes(pool, u.owner!, id, { fajr: { adhan: null, iqamah: null } });
    expect((await timesFor(pool, u.owner!, id, "2026-01-15")).times.fajr).toEqual({ adhan: "05:58", source: "calculated" });
  });
  it("volunteers and other tenants cannot set times", async () => {
    await expect(setTimes(pool, u.volunteer!, id, { dhuhr: { adhan: "12:00" } })).rejects.toMatchObject({ code: "42501" });
    await expect(setTimes(pool, u.bob!, id, { dhuhr: { adhan: "12:00" } })).rejects.toBeInstanceOf(NotFoundError);
  });
  it("DB rejects malformed times and sunrise iqamah", async () => {
    await expect(setTimes(pool, u.owner!, id, { dhuhr: { adhan: "25:00" } })).rejects.toMatchObject({ code: "23514" });
    await expect(setTimes(pool, u.owner!, id, { dhuhr: { adhan: "7:5" } })).rejects.toMatchObject({ code: "23514" });
    await expect(setTimes(pool, u.owner!, id, { sunrise: { iqamah: "07:00" } })).rejects.toMatchObject({ code: "23514" });
  });
  it("a failed multi-prayer update changes nothing (atomic)", async () => {
    await setTimes(pool, u.owner!, id, { asr: { adhan: "15:00" } });
    await expect(setTimes(pool, u.owner!, id, { asr: { adhan: "16:00" }, maghrib: { adhan: "bad" } })).rejects.toThrow();
    expect((await timesFor(pool, u.owner!, id, "2026-01-15")).times.asr.adhan).toBe("15:00");
  });
  it("times follow the masjid's own calendar: default date is today in its time zone", async () => {
    const d = await timesFor(pool, u.owner!, id);
    expect(d.date).toBe(todayIn("America/New_York"));
  });
  it("unknown slug is null; bad dates are rejected", async () => {
    expect(await publicTimes(pool, "nope")).toBeNull();
    await expect(publicTimes(pool, "nyc", "2026-02-30")).rejects.toBeInstanceOf(RangeError);
    await expect(timesFor(pool, u.owner!, id, "garbage")).rejects.toBeInstanceOf(RangeError);
  });
  it("the public read exposes only widget data", async () => {
    const pub = await publicTimes(pool, "nyc", "2026-01-15");
    expect(Object.keys(pub!).sort()).toEqual(["date", "masjid", "timeZone", "times"]);
  });
  it("org_id cannot disagree with the masjid (composite FK)", async () => {
    await expect(admin.query("insert into masjid_times (masjid_id, org_id, prayer, adhan_time) values ($1,$2,'fajr','05:00')", [id, orgB]))
      .rejects.toMatchObject({ code: "23503" });
  });
});

describe("announcements", () => {
  let id: string;
  beforeAll(async () => { id = (await listMasjids(pool, u.owner!, orgA))[0]!.id; });

  it("content editors create; members read; volunteers and other tenants cannot write", async () => {
    await createAnnouncement(pool, u.content!, id, { title: "Eid prayer 8:30", body: "Bring a mat", priority: "normal" });
    expect((await listAnnouncements(pool, u.volunteer!, id)).map((a) => a.title)).toEqual(["Eid prayer 8:30"]);
    await expect(createAnnouncement(pool, u.volunteer!, id, { title: "x" })).rejects.toMatchObject({ code: "42501" });
    await expect(createAnnouncement(pool, u.bob!, id, { title: "x" })).rejects.toBeInstanceOf(NotFoundError);
    expect(await listAnnouncements(pool, u.bob!, id)).toEqual([]);
  });
  it("the public list contains only active announcements, urgent first", async () => {
    await createAnnouncement(pool, u.owner!, id, { title: "Janazah after Dhuhr", priority: "urgent" });
    await createAnnouncement(pool, u.owner!, id, { title: "Expires soon", endsAt: new Date(Date.now() + 3_600_000).toISOString() });
    await admin.query("insert into announcements (masjid_id, org_id, title, starts_at, ends_at) select $1, org_id, 'Already over', now() - interval '2 days', now() - interval '1 day' from masjids where id = $1", [id]);
    await admin.query("insert into announcements (masjid_id, org_id, title, starts_at) select $1, org_id, 'Not yet', now() + interval '1 day' from masjids where id = $1", [id]);
    const pub = (await publicAnnouncements(pool, "nyc"))!;
    expect(pub.map((a) => a.title)).toEqual(["Janazah after Dhuhr", "Expires soon", "Eid prayer 8:30"]);
    expect(pub[0]!.priority).toBe("urgent");
  });
  it("the admin list also shows upcoming and ended ones, marked active or not", async () => {
    const all = await listAnnouncements(pool, u.owner!, id);
    expect(all.find((a) => a.title === "Already over")!.active).toBe(false);
    expect(all.find((a) => a.title === "Not yet")!.active).toBe(false);
    expect(all.find((a) => a.title === "Janazah after Dhuhr")!.active).toBe(true);
  });
  it("public read exposes only display fields, and unknown slugs are null", async () => {
    expect(Object.keys((await publicAnnouncements(pool, "nyc"))![0]!).sort()).toEqual(["body", "endsAt", "id", "priority", "title"]);
    expect(await publicAnnouncements(pool, "nope")).toBeNull();
  });
  it("the database rejects empty/long titles, bad priority and an end before the start", async () => {
    await expect(createAnnouncement(pool, u.owner!, id, { title: "" })).rejects.toMatchObject({ code: "23514" });
    await expect(createAnnouncement(pool, u.owner!, id, { title: "x".repeat(121) })).rejects.toMatchObject({ code: "23514" });
    await expect(createAnnouncement(pool, u.owner!, id, { title: "x", priority: "loud" as never })).rejects.toMatchObject({ code: "23514" });
    await expect(createAnnouncement(pool, u.owner!, id, { title: "x", endsAt: "2000-01-01T00:00:00Z" })).rejects.toMatchObject({ code: "23514" });
  });
  it("delete removes it for good; other tenants and volunteers cannot delete", async () => {
    const list = await listAnnouncements(pool, u.owner!, id);
    const target = list.find((a) => a.title === "Eid prayer 8:30")!.id;
    await expect(deleteAnnouncement(pool, u.volunteer!, id, target)).rejects.toBeInstanceOf(NotFoundError); // RLS hides the row from deletes
    await expect(deleteAnnouncement(pool, u.bob!, id, target)).rejects.toBeInstanceOf(NotFoundError);
    await deleteAnnouncement(pool, u.content!, id, target);
    expect((await publicAnnouncements(pool, "nyc"))!.map((a) => a.title)).not.toContain("Eid prayer 8:30");
    await expect(deleteAnnouncement(pool, u.content!, id, target)).rejects.toBeInstanceOf(NotFoundError);
  });
  it("deleting the masjid removes its announcements", async () => {
    const m2 = await createMasjid(pool, u.owner!, orgA, { ...nyc, slug: "temp-m" });
    await createAnnouncement(pool, u.owner!, m2, { title: "gone with it" });
    await admin.query("delete from masjids where id = $1", [m2]);
    expect((await admin.query("select count(*)::int n from announcements where masjid_id = $1", [m2])).rows[0].n).toBe(0);
  });
});

describe("iqamah rules (minutes after the adhan)", () => {
  let id: string;
  const D = "2026-01-15";
  beforeAll(async () => { id = (await listMasjids(pool, u.owner!, orgA))[0]!.id; await setTimes(pool, u.owner!, id, { fajr: { adhan: null, iqamah: null, iqamahAfter: null }, maghrib: { adhan: null, iqamah: null, iqamahAfter: null } }); });
  const maghrib = async () => (await timesFor(pool, u.volunteer!, id, D)).times.maghrib;
  const mins = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3));

  it("a rule is stored, shown as the computed time, and flagged as a rule (member and public views agree)", async () => {
    await setTimes(pool, u.content!, id, { maghrib: { iqamahAfter: 5 } });
    const m = await maghrib();
    expect(m.iqamahAfter).toBe(5);
    expect(mins(m.iqamah!) - mins(m.adhan)).toBe(5);
    expect(m.source).toBe("calculated");
    expect((await publicTimes(pool, "nyc", D))!.times.maghrib).toEqual(m);
  });
  it("setting a fixed time replaces the rule, and setting a rule replaces the fixed time", async () => {
    await setTimes(pool, u.owner!, id, { maghrib: { iqamah: "17:10" } });
    expect(await maghrib()).toMatchObject({ iqamah: "17:10" });
    expect(await maghrib()).not.toHaveProperty("iqamahAfter");
    expect((await admin.query("select iqamah_time, iqamah_offset from masjid_times where prayer = 'maghrib' and masjid_id = $1", [id])).rows[0]).toEqual({ iqamah_time: "17:10", iqamah_offset: null });
    await setTimes(pool, u.owner!, id, { maghrib: { iqamahAfter: 8 } });
    expect((await admin.query("select iqamah_time, iqamah_offset from masjid_times where prayer = 'maghrib' and masjid_id = $1", [id])).rows[0]).toEqual({ iqamah_time: null, iqamah_offset: 8 });
  });
  it("changing the adhan keeps the rule, and the rule then follows the new adhan", async () => {
    await setTimes(pool, u.owner!, id, { maghrib: { adhan: "17:00" } });
    expect(await maghrib()).toMatchObject({ adhan: "17:00", iqamah: "17:08", iqamahAfter: 8, source: "admin" });
  });
  it("null clears the rule; a prayer with nothing left is removed (falls back to calculation)", async () => {
    await setTimes(pool, u.owner!, id, { maghrib: { iqamahAfter: null } });
    expect(await maghrib()).not.toHaveProperty("iqamah");
    await setTimes(pool, u.owner!, id, { maghrib: { adhan: null } });
    expect((await maghrib()).source).toBe("calculated");
    expect((await admin.query("select count(*)::int n from masjid_times where prayer = 'maghrib' and masjid_id = $1", [id])).rows[0].n).toBe(0);
  });
  it("0 is a valid rule (iqamah right at the adhan)", async () => {
    await setTimes(pool, u.owner!, id, { fajr: { iqamahAfter: 0 } });
    const f = (await timesFor(pool, u.owner!, id, D)).times.fajr;
    expect([f.iqamah, f.iqamahAfter]).toEqual([f.adhan, 0]);
    await setTimes(pool, u.owner!, id, { fajr: { iqamahAfter: null } });
  });
  it("the database refuses: both kinds at once, a sunrise rule, and out-of-range minutes", async () => {
    await expect(admin.query("insert into masjid_times (masjid_id, org_id, prayer, iqamah_time, iqamah_offset) select $1, org_id, 'asr', '15:00', 5 from masjids where id = $1", [id])).rejects.toMatchObject({ code: "23514" });
    await expect(setTimes(pool, u.owner!, id, { sunrise: { iqamahAfter: 5 } })).rejects.toMatchObject({ code: "23514" });
    await expect(setTimes(pool, u.owner!, id, { asr: { iqamahAfter: 181 } })).rejects.toMatchObject({ code: "23514" });
    await expect(setTimes(pool, u.owner!, id, { asr: { iqamahAfter: -1 } })).rejects.toMatchObject({ code: "23514" });
  });
  it("volunteers cannot set rules", async () => {
    await expect(setTimes(pool, u.volunteer!, id, { asr: { iqamahAfter: 5 } })).rejects.toMatchObject({ code: "42501" });
  });
});

describe("special prayers", () => {
  let id: string;
  beforeAll(async () => { id = (await listMasjids(pool, u.owner!, orgA))[0]!.id; });
  const tara = { kind: "taraweeh" as const, title: "Taraweeh", startsOn: "2027-02-08", endsOn: "2027-03-09", time: "20:45" };
  const eid = { kind: "eid_fitr" as const, title: "Eid al-Fitr prayer", startsOn: "2027-03-10", endsOn: "2027-03-10", time: "08:30", note: "Bring a mat" };
  const future = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

  it("a content editor sets events; members and the public see the ones covering a date, identically", async () => {
    await setSpecial(pool, u.content!, id, [tara, eid]);
    expect((await listSpecial(pool, u.volunteer!, id)).map((e) => e.title)).toEqual(["Taraweeh", "Eid al-Fitr prayer"]);
    // events in the past are hidden from day views, so use ones around today for the member/public comparison
    const t = { ...tara, startsOn: future(0), endsOn: future(20) }, e = { ...eid, startsOn: future(21), endsOn: future(21) };
    await setSpecial(pool, u.content!, id, [t, e]);
    const member = await timesFor(pool, u.volunteer!, id, future(21));
    const pub = (await publicTimes(pool, "nyc", future(21)))!;
    expect(member.special).toEqual([{ kind: "eid_fitr", title: "Eid al-Fitr prayer", time: "08:30", note: "Bring a mat" }]);
    expect(pub.special).toEqual(member.special);
    expect((await timesFor(pool, u.volunteer!, id, future(5))).special!.map((x) => x.title)).toEqual(["Taraweeh"]);
    expect(await timesFor(pool, u.volunteer!, id, future(25))).not.toHaveProperty("special");
  });
  it("replaces completely; an empty list clears", async () => {
    await setSpecial(pool, u.owner!, id, [tara]);
    await setSpecial(pool, u.owner!, id, [eid]);
    expect((await listSpecial(pool, u.owner!, id)).map((x) => x.kind)).toEqual(["eid_fitr"]);
    await setSpecial(pool, u.owner!, id, []);
    expect(await listSpecial(pool, u.owner!, id)).toEqual([]);
  });
  it("a failed update changes nothing (all or nothing)", async () => {
    await setSpecial(pool, u.owner!, id, [eid]);
    await expect(setSpecial(pool, u.owner!, id, [tara, { ...tara, time: "99:99" }])).rejects.toMatchObject({ code: "23514" });
    expect((await listSpecial(pool, u.owner!, id)).map((x) => x.kind)).toEqual(["eid_fitr"]);
  });
  it("volunteers and other tenants cannot change events (even an empty list)", async () => {
    await expect(setSpecial(pool, u.volunteer!, id, [])).rejects.toMatchObject({ code: "42501" });
    await expect(setSpecial(pool, u.bob!, id, [])).rejects.toBeInstanceOf(NotFoundError);
    expect(await listSpecial(pool, u.bob!, id)).toEqual([]);
  });
  it("the database enforces kind, title length, time format, date order, a 45-day maximum and 30 events", async () => {
    await expect(setSpecial(pool, u.owner!, id, [{ ...tara, kind: "party" as never }])).rejects.toMatchObject({ code: "23514" });
    await expect(setSpecial(pool, u.owner!, id, [{ ...tara, title: "" }])).rejects.toMatchObject({ code: "23514" });
    await expect(setSpecial(pool, u.owner!, id, [{ ...tara, time: "8:30" }])).rejects.toMatchObject({ code: "23514" });
    await expect(setSpecial(pool, u.owner!, id, [{ ...tara, startsOn: "2027-03-10", endsOn: "2027-03-09" }])).rejects.toMatchObject({ code: "23514" });
    await expect(setSpecial(pool, u.owner!, id, [{ ...tara, startsOn: "2027-01-01", endsOn: "2027-02-20" }])).rejects.toMatchObject({ code: "23514" }); // 50 days
    await expect(setSpecial(pool, u.owner!, id, Array.from({ length: 31 }, (_, i) => ({ ...eid, title: `E${i}` })))).rejects.toMatchObject({ code: "23514" });
    await setSpecial(pool, u.owner!, id, Array.from({ length: 30 }, (_, i) => ({ ...eid, title: `E${i}` })));
    expect(await listSpecial(pool, u.owner!, id)).toHaveLength(30);
    await setSpecial(pool, u.owner!, id, []);
  });
  it("org_id cannot disagree with the masjid", async () => {
    await expect(admin.query("insert into special_events (masjid_id, org_id, kind, title, starts_on, ends_on, event_time) values ($1,$2,'other','x','2027-01-01','2027-01-01','10:00')", [id, orgB])).rejects.toMatchObject({ code: "23503" });
  });
});

describe("Jumu'ah slots", () => {
  let id: string;
  beforeAll(async () => { id = (await listMasjids(pool, u.owner!, orgA))[0]!.id; });
  const FRI = "2026-11-20", THU = "2026-11-19";

  it("a content editor sets slots; members and the public see them on Fridays only", async () => {
    await setJumuah(pool, u.content!, id, [{ khutbah: "13:30", iqamah: "13:50", khateeb: "Imam Yusuf", language: "English" }, { khutbah: "12:15", khateeb: "Sh. Ahmad" }]);
    expect((await listJumuah(pool, u.volunteer!, id)).map((s) => s.khutbah)).toEqual(["12:15", "13:30"]);
    const member = await timesFor(pool, u.volunteer!, id, FRI);
    const pub = (await publicTimes(pool, "nyc", FRI))!;
    expect(member.jumuah).toEqual(pub.jumuah);
    expect(pub.jumuah![1]).toEqual({ khutbah: "13:30", iqamah: "13:50", khateeb: "Imam Yusuf", language: "English" });
    expect(await timesFor(pool, u.volunteer!, id, THU)).not.toHaveProperty("jumuah");
    expect(await publicTimes(pool, "nyc", THU)).not.toHaveProperty("jumuah");
  });
  it("setting slots replaces them completely; an empty list clears", async () => {
    await setJumuah(pool, u.owner!, id, [{ khutbah: "14:00" }]);
    expect((await listJumuah(pool, u.owner!, id)).map((s) => s.khutbah)).toEqual(["14:00"]);
    await setJumuah(pool, u.owner!, id, []);
    expect(await listJumuah(pool, u.owner!, id)).toEqual([]);
    expect(await timesFor(pool, u.owner!, id, FRI)).not.toHaveProperty("jumuah");
  });
  it("a failed update changes nothing (all or nothing)", async () => {
    await setJumuah(pool, u.owner!, id, [{ khutbah: "13:00" }]);
    await expect(setJumuah(pool, u.owner!, id, [{ khutbah: "12:00" }, { khutbah: "99:99" }])).rejects.toMatchObject({ code: "23514" });
    expect((await listJumuah(pool, u.owner!, id)).map((s) => s.khutbah)).toEqual(["13:00"]);
  });
  it("volunteers and other tenants cannot change slots", async () => {
    await expect(setJumuah(pool, u.volunteer!, id, [])).rejects.toMatchObject({ code: "42501" });
    await expect(setJumuah(pool, u.bob!, id, [])).rejects.toBeInstanceOf(NotFoundError);
    expect(await listJumuah(pool, u.bob!, id)).toEqual([]);
  });
  it("the database enforces: at most 5 slots, no duplicate khutbah times, iqamah after khutbah, field lengths", async () => {
    const six = ["11:00", "11:30", "12:00", "12:30", "13:00", "13:30"].map((khutbah) => ({ khutbah }));
    await expect(setJumuah(pool, u.owner!, id, six)).rejects.toMatchObject({ code: "23514" });
    await expect(setJumuah(pool, u.owner!, id, [{ khutbah: "13:00" }, { khutbah: "13:00" }])).rejects.toMatchObject({ code: "23505" });
    await expect(setJumuah(pool, u.owner!, id, [{ khutbah: "13:00", iqamah: "12:59" }])).rejects.toMatchObject({ code: "23514" });
    await expect(setJumuah(pool, u.owner!, id, [{ khutbah: "13:00", khateeb: "x".repeat(101) }])).rejects.toMatchObject({ code: "23514" });
    await setJumuah(pool, u.owner!, id, ["11:00", "11:30", "12:00", "12:30", "13:00"].map((khutbah) => ({ khutbah })));
    expect(await listJumuah(pool, u.owner!, id)).toHaveLength(5);
    await setJumuah(pool, u.owner!, id, []);
  });
  it("org_id cannot disagree with the masjid", async () => {
    await expect(admin.query("insert into jumuah_slots (masjid_id, org_id, khutbah_time) values ($1,$2,'13:00')", [id, orgB])).rejects.toMatchObject({ code: "23503" });
  });
});

describe("date helpers", () => {
  it("isValidDate", () => {
    for (const ok of ["2026-02-28", "2028-02-29"]) expect(isValidDate(ok)).toBe(true);
    for (const bad of ["2026-02-29", "2026-13-01", "2026-1-1", "", "20260101", "2026-04-31"]) expect(isValidDate(bad)).toBe(false);
  });
  it("todayIn uses the zone's wall clock", () => {
    const t = new Date("2026-03-08T03:30:00Z");
    expect(todayIn("America/New_York", t)).toBe("2026-03-07");
    expect(todayIn("Asia/Tokyo", t)).toBe("2026-03-08");
  });
});
