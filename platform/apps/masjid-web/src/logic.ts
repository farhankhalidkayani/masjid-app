// Pure UI logic, kept out of components so it is trivially testable.
import { ApiError, PRAYERS, type DayView, type Prayer, type TimesBody } from "./api.ts";
import { CATALOGS, type Key } from "./i18n.tsx";

export const slugify = (s: string): string =>
  s.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);

/** `iqamah` is a fixed time; `after` is "minutes after the adhan". At most one of them is filled. */
export interface TimeFields { adhan: string; iqamah: string; after: string }
export type TimeForm = Record<Prayer, TimeFields>;

/** Form values from what the admin has set. Calculated adhan times are NOT prefilled: an empty field means "calculate". */
export function timesToForm(view: DayView): TimeForm {
  return Object.fromEntries(PRAYERS.map((p) => {
    const t = view.times[p], rule = t.iqamahAfter !== undefined;
    // For a rule the computed iqamah is NOT put in the fixed field: it would turn into a fixed time on the next save.
    return [p, { adhan: t.source === "admin" ? t.adhan : "", iqamah: rule ? "" : t.iqamah ?? "", after: rule ? String(t.iqamahAfter) : "" }];
  })) as TimeForm;
}

/** Only changed fields are sent; clearing a field sends null (revert to calculated / remove iqamah). */
export function diffTimes(before: TimeForm, after: TimeForm): TimesBody {
  const out: TimesBody = {};
  for (const p of PRAYERS) {
    const d: { adhan?: string | null; iqamah?: string | null; iqamahAfter?: number | null } = {};
    if (after[p].adhan !== before[p].adhan) d.adhan = after[p].adhan || null;
    if (p !== "sunrise" && after[p].iqamah !== before[p].iqamah) d.iqamah = after[p].iqamah || null;
    if (p !== "sunrise" && after[p].after !== before[p].after) d.iqamahAfter = after[p].after === "" ? null : Number(after[p].after);
    if (Object.keys(d).length) out[p] = d;
  }
  return out;
}

export function widgetSnippet(origin: string, slug: string): string {
  return `<div data-masjid-widget="${slug}" data-format="12"></div>\n<script src="${origin}/widget.js" async></script>`;
}

/** Human message for any error, in the user's language. Unknown codes never show raw server text. */
export function describeError(e: unknown, t: (k: Key, p?: Record<string, string | number>) => string): string {
  if (!(e instanceof ApiError)) return t("err.generic");
  if (e.code === "validation_failed" && e.details.length) return t("err.validation", { details: e.details.join("; ") }); // details come from the server in English
  const key = `err.${e.code}`;
  if (key in CATALOGS.en) return t(key as Key);
  return t(e.status >= 500 ? "err.internal" : "err.generic");
}

export const needsMfaEnrollment = (e: unknown): boolean => e instanceof ApiError && e.code === "mfa_enrollment_required";

/** `/orgs/:id` style matching. Returns params or null. */
export function matchPath(pattern: string, path: string): Record<string, string> | null {
  const a = pattern.split("/").filter(Boolean), b = path.split("?")[0]!.split("/").filter(Boolean);
  if (a.length !== b.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < a.length; i++) {
    if (a[i]!.startsWith(":")) params[a[i]!.slice(1)] = decodeURIComponent(b[i]!);
    else if (a[i] !== b[i]) return null;
  }
  return params;
}

/** "12", "12.5", "-5.00" -> cents. Anything else (letters, three decimals, empty) -> null. */
export function parseMoney(text: string): number | null {
  const m = /^(-?)(\d{1,7})(?:[.,](\d{1,2}))?$/.exec(text.trim());
  if (!m) return null;
  const cents = Number(m[2]) * 100 + Number((m[3] ?? "").padEnd(2, "0"));
  return m[1] ? -cents : cents;
}

/** Cents -> "$50.00" in the user's language, with Latin digits. The currency symbol is the English one ("$", not Arabic "US$"), and in right-to-left text the whole amount is isolated so "$50" cannot flip into "50$". */
export function formatMoney(cents: number, currency: string, locale: string): string {
  try {
    const sym = new Intl.NumberFormat("en", { style: "currency", currency, currencyDisplay: "narrowSymbol" }).formatToParts(0).find((p) => p.type === "currency")!.value;
    const out = (cents < 0 ? "-" : "") + sym + new Intl.NumberFormat(`${locale}-u-nu-latn`, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Math.abs(cents) / 100);
    return locale === "ar" || locale === "ur" ? `\u2066${out}\u2069` : out;
  } catch { return `${(cents / 100).toFixed(2)} ${currency}`; }
}

/** The browser's own calendar day, YYYY-MM-DD (a teacher marks attendance for the day they are in, not the server's UTC day). */
export const localToday = (now: Date = new Date()): string => `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;

/** "17", "17.5", "17,25" -> a score; "" -> null (not graded); anything else -> undefined (invalid). */
export function parseScore(text: string): number | null | undefined {
  const t = text.trim();
  if (t === "") return null;
  return /^\d{1,5}([.,]\d{1,2})?$/.test(t) ? Number(t.replace(",", ".")) : undefined;
}

/** Leaving for another site (the payment page). An object so tests can observe it. */
export const leave = { to: (url: string) => location.assign(url) };

/** Today plus a number of days, as YYYY-MM-DD (UTC). */
export const dateIn = (days: number, from: number = Date.now()): string => new Date(from + days * 86_400_000).toISOString().slice(0, 10);
