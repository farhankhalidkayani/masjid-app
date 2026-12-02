import type { Pool } from "pg";
import { withUser } from "@platform/db";
import { dayView, isValidDate, PRAYERS, todayIn, type DayView, type JumuahSlot, type MasjidTimesConfig, type MethodName, type Prayer, type SpecialEvent } from "./prayer-times.ts";

export class NotFoundError extends Error { constructor(what = "not found") { super(what); } }

export interface Masjid {
  id: string; orgId: string; name: string; slug: string; latitude: number; longitude: number;
  timeZone: string; method: MethodName; asr: "standard" | "hanafi";
}
export type MasjidInput = Omit<Masjid, "id" | "orgId">;
/** `null` clears; omitting leaves as is. `iqamah` (fixed time) and `iqamahAfter` (minutes after the adhan) replace each other. */
export type TimeSetting = { adhan?: string | null; iqamah?: string | null; iqamahAfter?: number | null };

const COLS = "id, org_id, name, slug, latitude, longitude, time_zone, calc_method, asr_method";
interface MasjidRow { id: string; org_id: string; name: string; slug: string; latitude: number; longitude: number; time_zone: string; calc_method: MethodName; asr_method: "standard" | "hanafi" }
const masjid = (r: MasjidRow): Masjid => ({
  id: r.id, orgId: r.org_id, name: r.name, slug: r.slug, latitude: r.latitude, longitude: r.longitude,
  timeZone: r.time_zone, method: r.calc_method, asr: r.asr_method,
});

export function createMasjid(pool: Pool, userId: string, orgId: string, m: MasjidInput): Promise<string> {
  return withUser(pool, userId, async (c) => (await c.query(
    "insert into masjids (org_id,name,slug,latitude,longitude,time_zone,calc_method,asr_method,created_by) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id",
    [orgId, m.name, m.slug, m.latitude, m.longitude, m.timeZone, m.method, m.asr, userId],
  )).rows[0].id);
}

export function listMasjids(pool: Pool, userId: string, orgId: string): Promise<Masjid[]> {
  return withUser(pool, userId, async (c) => (await c.query(`select ${COLS} from masjids where org_id = $1 order by name`, [orgId])).rows.map(masjid));
}

export async function getMasjid(pool: Pool, userId: string, id: string): Promise<Masjid> {
  const r = await withUser(pool, userId, async (c) => (await c.query(`select ${COLS} from masjids where id = $1`, [id])).rows[0]);
  if (!r) throw new NotFoundError("masjid");
  return masjid(r);
}

/** slug is immutable: it is the public widget URL. */
export async function updateMasjid(pool: Pool, userId: string, id: string, patch: Partial<Omit<MasjidInput, "slug">>): Promise<void> {
  const map: Record<string, string> = { name: "name", latitude: "latitude", longitude: "longitude", timeZone: "time_zone", method: "calc_method", asr: "asr_method" };
  const sets = Object.entries(patch).filter(([k, v]) => k in map && v !== undefined);
  if (!sets.length) return;
  const n = await withUser(pool, userId, async (c) =>
    (await c.query(`update masjids set ${sets.map(([k], i) => `${map[k]} = $${i + 2}`).join(", ")} where id = $1`, [id, ...sets.map(([, v]) => v)])).rowCount);
  if (!n) throw new NotFoundError("masjid"); // RLS hides other tenants' rows, so a miss and a forbidden look the same
}

/** `null` clears a value; omitting a field leaves it as is. A prayer left with neither value is removed (falls back to calculation). */
export async function setTimes(pool: Pool, userId: string, masjidId: string, times: Partial<Record<Prayer, TimeSetting>>): Promise<void> {
  await withUser(pool, userId, async (c) => {
    const org = (await c.query("select org_id from masjids where id = $1", [masjidId])).rows[0]?.org_id;
    if (!org) throw new NotFoundError("masjid");
    for (const [prayer, t] of Object.entries(times) as [Prayer, TimeSetting][]) {
      const cur = (await c.query("select adhan_time, iqamah_time, iqamah_offset from masjid_times where masjid_id = $1 and prayer = $2", [masjidId, prayer])).rows[0];
      const adhan = t.adhan === undefined ? cur?.adhan_time ?? null : t.adhan;
      let iqamah: string | null = cur?.iqamah_time ?? null, after: number | null = cur?.iqamah_offset ?? null;
      // Setting one kind of iqamah replaces the other, so a prayer never carries both.
      if (t.iqamahAfter !== undefined) { after = t.iqamahAfter; if (after !== null) iqamah = null; }
      if (t.iqamah !== undefined) { iqamah = t.iqamah; if (iqamah !== null) after = null; }
      if (adhan === null && iqamah === null && after === null) { await c.query("delete from masjid_times where masjid_id = $1 and prayer = $2", [masjidId, prayer]); continue; }
      await c.query(
        `insert into masjid_times (masjid_id, org_id, prayer, adhan_time, iqamah_time, iqamah_offset, created_by) values ($1,$2,$3,$4,$5,$6,$7)
         on conflict (masjid_id, prayer) do update set adhan_time = excluded.adhan_time, iqamah_time = excluded.iqamah_time, iqamah_offset = excluded.iqamah_offset`,
        [masjidId, org, prayer, adhan, iqamah, after, userId]);
    }
  });
}

/** A Friday slot from the database (snake case) or from the public JSON (camel case). */
interface SlotRow { khutbah?: string; khutbah_time?: string; iqamah?: string | null; iqamah_time?: string | null; khateeb?: string | null; language?: string | null }
const slot = (r: SlotRow): JumuahSlot => {
  const iqamah = r.iqamah ?? r.iqamah_time;
  return { khutbah: r.khutbah ?? r.khutbah_time ?? "", ...(iqamah && { iqamah }), ...(r.khateeb && { khateeb: r.khateeb }), ...(r.language && { language: r.language }) };
};

const SPECIAL_COLS = `kind, title, to_char(starts_on, 'YYYY-MM-DD') as "startsOn", to_char(ends_on, 'YYYY-MM-DD') as "endsOn", event_time as time, note`;
interface EvRow { kind: SpecialEvent["kind"]; title: string; startsOn: string; endsOn: string; time: string; note?: string | null }
const ev = (r: EvRow): SpecialEvent => ({ kind: r.kind, title: r.title, startsOn: r.startsOn, endsOn: r.endsOn, time: r.time, ...(r.note && { note: r.note }) });

function toConfig(m: { latitude: number; longitude: number; time_zone: string; calc_method: string; asr_method: string }, rows: { prayer: string; adhan?: string | null; adhan_time?: string | null; iqamah?: string | null; iqamah_time?: string | null; iqamahAfter?: number | null; iqamah_offset?: number | null }[], jumuah: SlotRow[] = [], special: SpecialEvent[] = []): MasjidTimesConfig {
  const adhanOverride: Record<string, string> = {}, iqamah: Record<string, string | { after: number }> = {};
  for (const r of rows) {
    const a = r.adhan ?? r.adhan_time, i = r.iqamah ?? r.iqamah_time;
    if (a) adhanOverride[r.prayer] = a;
    const off = r.iqamahAfter ?? r.iqamah_offset;
    if (off !== null && off !== undefined) iqamah[r.prayer] = { after: off };
    else if (i) iqamah[r.prayer] = i;
  }
  return { latitude: m.latitude, longitude: m.longitude, timeZone: m.time_zone, method: m.calc_method as MethodName,
           asr: m.asr_method as "standard" | "hanafi", adhanOverride: adhanOverride as never, iqamah: iqamah as never, ...(jumuah.length && { jumuah: jumuah.map(slot) }), ...(special.length && { special }) };
}

function resolveDate(date: string | undefined, tz: string): string {
  const d = date ?? todayIn(tz);
  if (!isValidDate(d)) throw new RangeError("invalid date");
  return d;
}

/** For signed-in members (RLS applies). */
export async function timesFor(pool: Pool, userId: string, masjidId: string, date?: string): Promise<DayView> {
  const { m, rows, jumuah, special } = await withUser(pool, userId, async (c) => ({
    m: (await c.query("select latitude, longitude, time_zone, calc_method, asr_method from masjids where id = $1", [masjidId])).rows[0],
    rows: (await c.query("select prayer, adhan_time, iqamah_time, iqamah_offset from masjid_times where masjid_id = $1", [masjidId])).rows,
    jumuah: (await c.query("select khutbah_time, iqamah_time, khateeb, language from jumuah_slots where masjid_id = $1 order by khutbah_time", [masjidId])).rows,
    special: (await c.query(`select ${SPECIAL_COLS} from special_events where masjid_id = $1 and ends_on >= current_date - 1 order by starts_on, event_time`, [masjidId])).rows,
  }));
  if (!m) throw new NotFoundError("masjid");
  return dayView(toConfig(m, rows, jumuah, special.map(ev)), resolveDate(date, m.time_zone));
}

/** For the public widget: no identity, looked up by slug through a narrow SECURITY DEFINER function. */
export async function publicTimes(pool: Pool, slug: string, date?: string): Promise<(DayView & { masjid: string }) | null> {
  const r = (await withUser(pool, null, (c) => c.query("select * from public_masjid($1)", [slug]))).rows[0];
  if (!r) return null;
  return { masjid: r.name, ...dayView(toConfig(r, r.times, r.jumuah, (r.special as SpecialEvent[]).map(ev)), resolveDate(date, r.time_zone)) };
}

/** Replaces the masjid's Friday slots with exactly `slots` (all or nothing). An empty list clears them. */
export async function setJumuah(pool: Pool, userId: string, masjidId: string, slots: JumuahSlot[]): Promise<void> {
  await withUser(pool, userId, async (c) => {
    const org = (await c.query("select org_id from masjids where id = $1", [masjidId])).rows[0]?.org_id;
    if (!org) throw new NotFoundError("masjid");
    // Refuse up front: with RLS a delete/insert for someone without write access would otherwise "succeed" by changing nothing.
    const mayWrite = (await c.query("select 1 from masjids where id = $1 and org_id in (select times_editor_orgs())", [masjidId])).rowCount;
    if (!mayWrite) throw Object.assign(new Error("forbidden"), { code: "42501" });
    await c.query("delete from jumuah_slots where masjid_id = $1", [masjidId]);
    for (const s of slots)
      await c.query("insert into jumuah_slots (masjid_id, org_id, khutbah_time, iqamah_time, khateeb, language, created_by) values ($1,$2,$3,$4,$5,$6,$7)",
        [masjidId, org, s.khutbah, s.iqamah ?? null, s.khateeb || null, s.language || null, userId]);
  });
}

export function listJumuah(pool: Pool, userId: string, masjidId: string): Promise<JumuahSlot[]> {
  return withUser(pool, userId, async (c) => (await c.query("select khutbah_time, iqamah_time, khateeb, language from jumuah_slots where masjid_id = $1 order by khutbah_time", [masjidId])).rows.map(slot));
}

/** Everything the admin screen needs: past, current and upcoming, soonest first. */
export function listSpecial(pool: Pool, userId: string, masjidId: string): Promise<SpecialEvent[]> {
  return withUser(pool, userId, async (c) => (await c.query(`select ${SPECIAL_COLS} from special_events where masjid_id = $1 order by starts_on, event_time limit 100`, [masjidId])).rows.map(ev));
}

/** Replaces all of the masjid's special events with exactly `events` (all or nothing). */
export async function setSpecial(pool: Pool, userId: string, masjidId: string, events: SpecialEvent[]): Promise<void> {
  await withUser(pool, userId, async (c) => {
    const org = (await c.query("select org_id from masjids where id = $1", [masjidId])).rows[0]?.org_id;
    if (!org) throw new NotFoundError("masjid");
    const mayWrite = (await c.query("select 1 from masjids where id = $1 and org_id in (select times_editor_orgs())", [masjidId])).rowCount;
    if (!mayWrite) throw Object.assign(new Error("forbidden"), { code: "42501" });
    await c.query("delete from special_events where masjid_id = $1", [masjidId]);
    for (const e of events)
      await c.query("insert into special_events (masjid_id, org_id, kind, title, starts_on, ends_on, event_time, note, created_by) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)",
        [masjidId, org, e.kind, e.title, e.startsOn, e.endsOn, e.time, e.note || null, userId]);
  });
}

export interface Announcement { id: string; title: string; body: string; priority: "normal" | "urgent"; startsAt: string; endsAt: string | null; active: boolean }
export type AnnouncementInput = { title: string; body?: string; priority?: "normal" | "urgent"; endsAt?: string };
interface AnnRow { id: string; title: string; body: string; priority: "normal" | "urgent"; starts_at: Date; ends_at: Date | null; active: boolean }
const ann = (r: AnnRow): Announcement => ({ id: r.id, title: r.title, body: r.body, priority: r.priority, startsAt: r.starts_at.toISOString(), endsAt: r.ends_at ? r.ends_at.toISOString() : null, active: r.active });

export async function createAnnouncement(pool: Pool, userId: string, masjidId: string, a: AnnouncementInput): Promise<string> {
  return withUser(pool, userId, async (c) => {
    const org = (await c.query("select org_id from masjids where id = $1", [masjidId])).rows[0]?.org_id;
    if (!org) throw new NotFoundError("masjid");
    return (await c.query(
      "insert into announcements (masjid_id, org_id, title, body, priority, ends_at, created_by) values ($1,$2,$3,$4,$5,$6,$7) returning id",
      [masjidId, org, a.title, a.body ?? "", a.priority ?? "normal", a.endsAt ?? null, userId])).rows[0].id;
  });
}

/** Everything for the admin screen (active, upcoming and recently ended), newest first. */
export function listAnnouncements(pool: Pool, userId: string, masjidId: string): Promise<Announcement[]> {
  return withUser(pool, userId, async (c) => (await c.query(
    `select *, starts_at <= now() and (ends_at is null or ends_at > now()) as active
       from announcements where masjid_id = $1 order by created_at desc limit 100`, [masjidId])).rows.map(ann));
}

export async function deleteAnnouncement(pool: Pool, userId: string, masjidId: string, id: string): Promise<void> {
  const n = await withUser(pool, userId, async (c) => (await c.query("delete from announcements where id = $1 and masjid_id = $2", [id, masjidId])).rowCount);
  if (!n) throw new NotFoundError("announcement");
}

/** For signage and widgets: no identity, only what is active now. */
export async function publicAnnouncements(pool: Pool, slug: string): Promise<{ id: string; title: string; body: string; priority: "normal" | "urgent"; endsAt: string | null }[] | null> {
  const found = (await withUser(pool, null, (c) => c.query("select 1 from public_masjid($1)", [slug]))).rowCount;
  if (!found) return null;
  const rows = (await withUser(pool, null, (c) => c.query("select * from public_announcements($1)", [slug]))).rows;
  return rows.map((r: Pick<AnnRow, "id" | "title" | "body" | "priority" | "ends_at">) => ({ id: r.id, title: r.title, body: r.body, priority: r.priority, endsAt: r.ends_at ? r.ends_at.toISOString() : null }));
}

export { PRAYERS };
