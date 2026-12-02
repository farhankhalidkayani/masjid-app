// Tiny strict validators for request bodies. Unknown fields are rejected (no mass assignment).
import { isValidDate, PRAYERS, type Prayer } from "@platform/masjid-domain";

export class ValidationError extends Error {
  readonly issues: string[];
  constructor(issues: string[]) { super("validation failed"); this.issues = issues; }
}
type Bad = (m: string) => void;
export type Parser<T> = (x: unknown, at: string, bad: Bad) => T;

export const str = (min = 1, max = 200): Parser<string> => (x, at, bad) => {
  if (typeof x === "string" && x.length >= min && x.length <= max) return x;
  bad(`${at}: text of ${min}-${max} characters required`); return "";
};
export const num = (min: number, max: number): Parser<number> => (x, at, bad) => {
  if (typeof x === "number" && Number.isFinite(x) && x >= min && x <= max) return x;
  bad(`${at}: number between ${min} and ${max} required`); return 0;
};
export const oneOf = <T extends string>(list: readonly T[]): Parser<T> => (x, at, bad) => {
  if (list.includes(x as T)) return x as T;
  bad(`${at}: one of ${list.join(", ")}`); return list[0]!;
};
const re = (r: RegExp, what: string): Parser<string> => (x, at, bad) => {
  if (typeof x === "string" && r.test(x)) return x;
  bad(`${at}: ${what} required`); return "";
};
export const uuid = re(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, "uuid");
export const slug = re(/^[a-z0-9]+(-[a-z0-9]+)*$/, "lowercase letters, digits and dashes (slug)");
export const hhmm = re(/^([01][0-9]|2[0-3]):[0-5][0-9]$/, "time as HH:mm");
export const email = (x: unknown, at: string, bad: Bad): string => {
  if (typeof x === "string" && x.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x)) return x;
  bad(`${at}: valid email required`); return "";
};
export const timeZone: Parser<string> = (x, at, bad) => {
  try { if (typeof x === "string" && x.length < 64) { new Intl.DateTimeFormat("en", { timeZone: x }); return x; } } catch { /* fall through */ }
  bad(`${at}: valid IANA time zone required (e.g. America/Chicago)`); return "";
};
/** ISO-8601 timestamp that parses to a real instant. */
export const isoDateTime: Parser<string> = (x, at, bad) => {
  if (typeof x === "string" && x.length <= 40 && /^\d{4}-\d{2}-\d{2}T/.test(x) && !Number.isNaN(Date.parse(x))) return new Date(x).toISOString();
  bad(`${at}: ISO date-time required (e.g. 2026-12-31T23:59:00Z)`); return "";
};
/** Whole number within bounds. */
export const int = (min: number, max: number): Parser<number> => (x, at, bad) => {
  if (typeof x === "number" && Number.isInteger(x) && x >= min && x <= max) return x;
  bad(`${at}: whole number between ${min} and ${max} required`); return 0;
};
/** A real calendar date, YYYY-MM-DD. */
export const calendarDate: Parser<string> = (x, at, bad) => {
  if (typeof x === "string" && /^\d{4}-\d{2}-\d{2}$/.test(x) && isValidDate(x)) return x;
  bad(`${at}: real date as YYYY-MM-DD required`); return "";
};
export const bool: Parser<boolean> = (x, at, bad) => { if (typeof x === "boolean") return x; bad(`${at}: true or false required`); return false; };
export const currency = re(/^[A-Z]{3}$/, "3-letter currency code such as USD");
/** A JSON array of at most `max` items, each checked by `item`. */
export const arrayOf = <T>(item: (x: unknown) => T, max: number): Parser<T[]> => (x, at, bad) => {
  if (!Array.isArray(x) || x.length > max) { bad(`${at}: array of at most ${max} items required`); return []; }
  const out: T[] = [];
  x.forEach((it, i) => { try { out.push(item(it)); } catch (e) { if (e instanceof ValidationError) e.issues.forEach((m) => bad(`${at}[${i}].${m}`)); else throw e; } });
  return out;
};
export const optional = <T>(p: Parser<T>): Parser<T | undefined> => (x, at, bad) => (x === undefined ? undefined : p(x, at, bad));
export const nullable = <T>(p: Parser<T>): Parser<T | null> => (x, at, bad) => (x === null ? null : p(x, at, bad));

export const object = <S extends Record<string, Parser<unknown>>>(shape: S) => (input: unknown): { [K in keyof S]: ReturnType<S[K]> } => {
  if (typeof input !== "object" || input === null || Array.isArray(input)) throw new ValidationError(["body: JSON object required"]);
  const issues: string[] = [];
  const bad: Bad = (m) => issues.push(m);
  for (const k of Object.keys(input)) if (!(k in shape)) bad(`${k}: unknown field`);
  const out: Record<string, unknown> = {};
  for (const [k, p] of Object.entries(shape)) out[k] = p((input as Record<string, unknown>)[k], k, bad);
  if (issues.length) throw new ValidationError(issues);
  return out as { [K in keyof S]: ReturnType<S[K]> };
};

/** Drops keys whose value is undefined; fails if nothing is left. */
export const nonEmpty = <T extends object>(o: T): Partial<T> => {
  const out = Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
  if (!Object.keys(out).length) throw new ValidationError(["body: at least one field required"]);
  return out;
};

const timeSetting = object({ adhan: optional(nullable(hhmm)), iqamah: optional(nullable(hhmm)), iqamahAfter: optional(nullable(int(0, 180))) });
export const timesBody = (input: unknown): Partial<Record<Prayer, { adhan?: string | null; iqamah?: string | null; iqamahAfter?: number | null }>> => {
  if (typeof input !== "object" || input === null || Array.isArray(input)) throw new ValidationError(["body: JSON object required"]);
  const issues: string[] = [];
  const out: Record<string, { adhan?: string | null; iqamah?: string | null; iqamahAfter?: number | null }> = {};
  for (const [k, v] of Object.entries(input)) {
    if (!PRAYERS.includes(k as Prayer)) { issues.push(`${k}: unknown prayer`); continue; }
    try {
      const t = Object.fromEntries(Object.entries(timeSetting(v)).filter(([, x]) => x !== undefined));
      if (t.iqamah != null && t.iqamahAfter != null) issues.push(`${k}: give either iqamah or iqamahAfter, not both`);
      if (k === "sunrise" && t.iqamahAfter != null) issues.push(`${k}: sunrise has no iqamah`);
      out[k] = t;
    }
    catch (e) { if (e instanceof ValidationError) issues.push(...e.issues.map((i) => `${k}.${i}`)); else throw e; }
  }
  if (issues.length) throw new ValidationError(issues);
  if (!Object.keys(out).length) throw new ValidationError(["body: at least one prayer required"]);
  return out;
};
