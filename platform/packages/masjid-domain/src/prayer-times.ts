import { Coordinates, CalculationMethod, HighLatitudeRule, Madhab, PrayerTimes } from "adhan";

export const PRAYERS = ["fajr", "sunrise", "dhuhr", "asr", "maghrib", "isha"] as const;
export type Prayer = (typeof PRAYERS)[number];
export type MethodName = Exclude<keyof typeof CalculationMethod, "Other">;
export const METHODS = Object.keys(CalculationMethod).filter((k) => k !== "Other") as MethodName[];

type HHmm = `${number}:${number}`;

export interface JumuahSlot { khutbah: string; iqamah?: string; khateeb?: string; language?: string }

export const SPECIAL_KINDS = ["eid_fitr", "eid_adha", "taraweeh", "tahajjud", "other"] as const;
export type SpecialKind = (typeof SPECIAL_KINDS)[number];
/** A prayer on a date range (inclusive), at a local time. A single day has `startsOn === endsOn`. */
export interface SpecialEvent { kind: SpecialKind; title: string; startsOn: string; endsOn: string; time: string; note?: string }

export interface MasjidTimesConfig {
  latitude: number;
  longitude: number;
  timeZone: string; // IANA, e.g. "America/Chicago"
  method: MethodName;
  asr: "standard" | "hanafi";
  /** Admin-set times win over calculation; this is the masjid's source of truth. */
  adhanOverride?: Partial<Record<Prayer, HHmm>>;
  /** A fixed local time, or `{ after: N }` = N minutes after that day's adhan (follows the adhan as it moves). */
  iqamah?: Partial<Record<Exclude<Prayer, "sunrise">, HHmm | { after: number }>>;
  /** Friday khutbah slots; shown only on Fridays. */
  jumuah?: JumuahSlot[];
  special?: SpecialEvent[];
}

export interface PrayerTime {
  adhan: Date;
  iqamah?: Date;
  source: "calculated" | "admin";
  /** True when the location has no real sun events today (polar day/night) and nearest-latitude times were used. */
  approximated?: boolean;
  /** Set when the iqamah is a rule ("N minutes after the adhan") rather than a fixed time. */
  iqamahAfter?: number;
}

/** Latitude beyond which sunrise/twilight can fail to exist; we fall back to this parallel (nearest-latitude method). */
const FALLBACK_LAT = 48.5;

/** Offset (ms) of `tz` from UTC at instant `at`. */
function tzOffset(tz: string, at: Date): number {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: tz, hourCycle: "h23", year: "numeric", month: "numeric",
      day: "numeric", hour: "numeric", minute: "numeric", second: "numeric",
    }).formatToParts(at).map((x) => [x.type, Number(x.value)]),
  ) as Record<string, number>;
  return Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!, p.second!) - at.getTime();
}

/** Wall-clock `HH:mm` on `date` (YYYY-MM-DD) in `tz` -> UTC instant. DST-safe via two-pass offset. */
export function zonedTime(date: string, hhmm: string, tz: string): Date {
  const [y, mo, d] = date.split("-").map(Number) as [number, number, number];
  const [h, mi] = hhmm.split(":").map(Number) as [number, number];
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  const first = guess - tzOffset(tz, new Date(guess));
  return new Date(guess - tzOffset(tz, new Date(first)));
}

/** Format an instant as `HH:mm` in `tz`. Use at the edge (UI, widgets, push text). */
export function formatLocal(at: Date, tz: string): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone: tz, hourCycle: "h23", hour: "2-digit", minute: "2-digit" }).format(at);
}

/**
 * THE single source of prayer times. App, widget, push and signage must all call this
 * (ARCHITECTURE.md 4.7). `date` is the masjid-local calendar day, YYYY-MM-DD.
 */
export function getTimesForMasjid(cfg: MasjidTimesConfig, date: string): Record<Prayer, PrayerTime> {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const params = CalculationMethod[cfg.method]();
  params.madhab = cfg.asr === "hanafi" ? Madhab.Hanafi : Madhab.Shafi;
  // adhan reads local date parts, so build the Date from parts, not from an instant.
  const day = new Date(y, m - 1, d);
  const at = (lat: number) => {
    const coords = new Coordinates(lat, cfg.longitude);
    params.highLatitudeRule = HighLatitudeRule.recommended(coords);
    return new PrayerTimes(coords, day, params);
  };
  let calc = at(cfg.latitude);
  // Polar day/night: some events do not exist. Never return Invalid Date; use the nearest latitude that has them.
  const approximated = PRAYERS.some((p) => Number.isNaN(calc[p].getTime()));
  if (approximated) calc = at(Math.sign(cfg.latitude) * Math.min(Math.abs(cfg.latitude), FALLBACK_LAT));

  return Object.fromEntries(
    PRAYERS.map((p) => {
      const manual = cfg.adhanOverride?.[p];
      const iq = p === "sunrise" ? undefined : cfg.iqamah?.[p];
      const adhan = manual ? zonedTime(date, manual, cfg.timeZone) : calc[p];
      const t: PrayerTime = {
        adhan,
        source: manual ? "admin" : "calculated",
        ...(approximated && !manual && { approximated: true }),
        ...(typeof iq === "string" && { iqamah: zonedTime(date, iq, cfg.timeZone) }),
        ...(iq && typeof iq === "object" && { iqamah: new Date(adhan.getTime() + iq.after * 60_000), iqamahAfter: iq.after }),
      };
      return [p, t];
    }),
  ) as Record<Prayer, PrayerTime>;
}

/** Today's date (YYYY-MM-DD) on the wall clock of `tz`. */
export function todayIn(tz: string, now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

export function isValidDate(s: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!));
  return d.getUTCFullYear() === +m[1]! && d.getUTCMonth() === +m[2]! - 1 && d.getUTCDate() === +m[3]!;
}

export interface DayView {
  date: string;
  timeZone: string;
  times: Record<Prayer, { adhan: string; iqamah?: string; iqamahAfter?: number; source: "calculated" | "admin"; approximated?: boolean }>;
  /** Present only on Fridays (the masjid's calendar day) and only when slots are set, earliest first. */
  jumuah?: JumuahSlot[];
  /** Special prayers whose date range covers this day, earliest time first. Absent when there are none. */
  special?: { kind: SpecialKind; title: string; time: string; note?: string }[];
}

/** Is this calendar date (YYYY-MM-DD, the masjid's local day) a Friday? Independent of any time zone. */
export function isFriday(date: string): boolean {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay() === 5;
}

/** JSON-ready day for any channel (API, widget, push, signage): masjid-local HH:mm strings from getTimesForMasjid. */
export function dayView(cfg: MasjidTimesConfig, date: string): DayView {
  const t = getTimesForMasjid(cfg, date);
  return {
    date,
    timeZone: cfg.timeZone,
    times: Object.fromEntries(PRAYERS.map((p) => {
      const x = t[p];
      return [p, {
        adhan: formatLocal(x.adhan, cfg.timeZone),
        ...(x.iqamah && { iqamah: formatLocal(x.iqamah, cfg.timeZone) }),
        ...(x.iqamahAfter !== undefined && { iqamahAfter: x.iqamahAfter }),
        source: x.source,
        ...(x.approximated && { approximated: true }),
      }];
    })) as DayView["times"],
    ...((() => {
      const today = (cfg.special ?? []).filter((e) => e.startsOn <= date && date <= e.endsOn)
        .sort((a, b) => a.time.localeCompare(b.time) || a.title.localeCompare(b.title))
        .map((e) => ({ kind: e.kind, title: e.title, time: e.time, ...(e.note && { note: e.note }) }));
      return today.length ? { special: today } : {};
    })()),
    ...(isFriday(date) && cfg.jumuah?.length && { jumuah: [...cfg.jumuah].sort((a, b) => a.khutbah.localeCompare(b.khutbah)) }),
  };
}
