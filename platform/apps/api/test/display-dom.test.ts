// @vitest-environment jsdom
/// <reference lib="dom" />
import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";
import { dayView, type MasjidTimesConfig } from "@platform/masjid-domain";

const d = createRequire(import.meta.url)("../public/display.js") as Record<string, any>;
const NYC: MasjidTimesConfig = { latitude: 40.7128, longitude: -74.006, timeZone: "America/New_York", method: "NorthAmerica", asr: "standard", iqamah: { fajr: "06:15", dhuhr: "12:30", asr: "15:00", isha: "19:30" } };
const NOW = Date.UTC(2026, 0, 15, 18, 0, 0); // 13:00 in New York
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

/** A fake server backed by the real dayView, so the page is tested against the real API shape. */
function server(opts: { anns?: unknown[]; camps?: unknown[]; failCamps?: () => boolean; cfg?: MasjidTimesConfig; now?: () => number; fail?: () => boolean } = {}) {
  const calls: string[] = [];
  const cfg = opts.cfg ?? NYC;
  const fetch = vi.fn(async (url: string) => {
    calls.push(url.replace("/v1/public/masjids/al-noor", ""));
    if (opts.fail?.()) throw new TypeError("offline");
    if (url.includes("/announcements")) return json(200, { announcements: opts.anns ?? [] });
    if (url.includes("/campaigns")) return opts.failCamps?.() ? json(500, {}) : json(200, { campaigns: opts.camps ?? [] });
    if (url.includes("/times")) {
      const date = new URL(url, "http://x").searchParams.get("date") ?? d.localNow(cfg.timeZone, (opts.now ?? (() => NOW))()).date;
      return json(200, { masjid: "Al Noor", ...dayView(cfg, date) });
    }
    return json(404, {});
  });
  return { fetch, calls };
}
const store = (init: Record<string, string> = {}) => { const m = new Map(Object.entries(init)); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), raw: m }; };
const text = (root: HTMLElement, role: string) => root.querySelector(`[data-role=${role}]`)!.textContent;

async function start(o: Partial<{ lang: string; format: string; currency: string; now: () => number; fetch: any; storage: any; anns: unknown[]; camps: unknown[]; failCamps: () => boolean; fail: () => boolean }> = {}) {
  const root = document.createElement("div"); document.body.append(root);
  const srv = server({ anns: o.anns, camps: o.camps, failCamps: o.failCamps, now: o.now, fail: o.fail });
  const timers: unknown[] = [];
  // Runaway guard for EVERY fetch (including custom ones): an endless refresh loop would starve the event loop and hang the run.
  const inner = o.fetch ?? srv.fetch; let n = 0;
  const guarded = async (u: string) => { if (++n > 300) throw new Error("runaway refresh loop"); return inner(u); };
  const handle = d.mount(root, {
    slug: "al-noor", lang: o.lang, format: o.format, currency: o.currency, doc: document, fetch: guarded, now: o.now ?? (() => NOW), storage: o.storage ?? store(),
    setInterval: (fn: () => void, ms: number) => { timers.push({ fn, ms }); return timers.length; }, clearInterval: vi.fn(),
  });
  await handle.ready;
  return { root, handle, srv, timers };
}

describe("the signage page", () => {
  it("shows the masjid, today's prayers, the clock, and a live countdown to the next adhan", async () => {
    const { root } = await start();
    expect(text(root, "name")).toBe("Al Noor");
    expect(text(root, "clock")).toBe("1:00:00 PM");
    expect(text(root, "nextlabel")).toBe("Adhan in Asr");
    expect(text(root, "countdown")).toBe("1:35:00");
    expect(root.querySelectorAll("[data-prayer]")).toHaveLength(6);
    expect(text(root, "date")).toContain("January");
    expect(text(root, "hijri")).toBe("Rajab 26, 1447 AH");
  });
  it("highlights the current prayer only", async () => {
    const { root } = await start();
    expect([...root.querySelectorAll("tr.current")].map((r) => r.getAttribute("data-prayer"))).toEqual(["dhuhr"]);
  });
  it("shows an iqamah column because this masjid set iqamah times", async () => {
    const { root } = await start();
    expect(root.querySelectorAll("thead th")).toHaveLength(3);
    expect(root.querySelector('[data-prayer="dhuhr"]')!.textContent).toContain("12:30 PM");
  });
  it("counts down to iqamah between adhan and iqamah", async () => {
    const { root } = await start({ now: () => Date.UTC(2026, 0, 15, 17, 20, 0) }); // 12:20 local, dhuhr iqamah 12:30
    expect(text(root, "nextlabel")).toBe("Iqamah in Dhuhr");
    expect(text(root, "countdown")).toBe("10:00");
  });
  it("after isha it counts down to tomorrow's fajr", async () => {
    const { root } = await start({ now: () => Date.UTC(2026, 0, 16, 3, 0, 0) }); // 22:00 local
    expect(text(root, "nextlabel")).toBe("Adhan in Fajr");
    expect(text(root, "countdown")).toMatch(/^[78]:\d\d:\d\d$/);
  });
  it("24-hour format", async () => {
    const { root } = await start({ format: "24" });
    expect(text(root, "clock")).toBe("13:00:00");
  });
  it("tick() advances the clock and countdown without a network call", async () => {
    let t = NOW;
    const { root, handle, srv } = await start({ now: () => t });
    const calls = srv.fetch.mock.calls.length;
    t += 61_000; handle.tick();
    expect(text(root, "clock")).toBe("1:01:01 PM");
    expect(text(root, "countdown")).toBe("1:33:59");
    expect(srv.fetch.mock.calls.length).toBe(calls);
  });
  it("registers its timers (1s tick, 10-minute refresh, 1-minute offline retry) and stop() clears them", async () => {
    const { handle, timers } = await start();
    expect(timers.map((x: any) => x.ms)).toEqual([1000, 600_000, 60_000]);
    handle.stop();
  });
});

describe("data loading and offline operation", () => {
  it("a refresh never triggers another refresh (no request storm against the API)", async () => {
    const { srv, handle } = await start();
    await new Promise((r) => setTimeout(r, 30));
    expect(srv.fetch.mock.calls.length).toBeLessThan(20); // 7 days of times + announcements, once
    const settled = srv.fetch.mock.calls.length;
    handle.tick(); handle.tick(); handle.tick();
    await new Promise((r) => setTimeout(r, 30));
    expect(srv.fetch.mock.calls.length).toBe(settled);
  });
  it("fetches today, tomorrow and the rest of the week once (7 days), plus announcements", async () => {
    const { srv } = await start();
    const times = srv.calls.filter((c) => c.startsWith("/times"));
    expect(times).toHaveLength(7);
    expect(times.slice(1).map((c) => c.slice(-10)).sort()).toEqual(["2026-01-16", "2026-01-17", "2026-01-18", "2026-01-19", "2026-01-20", "2026-01-21"]);
    expect(srv.calls).toContain("/announcements");
  });
  it("a later refresh only re-fetches today, tomorrow and announcements", async () => {
    const { handle, srv } = await start();
    srv.calls.length = 0;
    await handle.refresh();
    expect(srv.calls.filter((c) => c.startsWith("/times"))).toHaveLength(2);
  });
  it("offline: with a saved copy it keeps showing times, counting down, and says it is offline", async () => {
    const storage = store();
    await start({ storage });
    expect(storage.raw.size).toBe(1);
    const { root } = await start({ storage, fail: () => true });
    expect(text(root, "name")).toBe("Al Noor");
    expect(text(root, "countdown")).toBe("1:35:00");
    expect((root.querySelector("[data-role=offline]") as HTMLElement).hidden).toBe(false);
    expect(text(root, "offline")).toBe("Offline: showing saved times");
  });
  it("offline for days: the cache covers a week, so a TV that lost internet on Monday still works on Sunday", async () => {
    const storage = store();
    await start({ storage });
    const { root } = await start({ storage, fail: () => true, now: () => NOW + 5 * 86_400_000 });
    expect(text(root, "nextlabel")).toBe("Adhan in Asr");
    expect(root.querySelectorAll("[data-prayer]")).toHaveLength(6);
  });
  it("offline with nothing saved does not crash and says it is loading", async () => {
    const { root } = await start({ fail: () => true });
    expect(text(root, "name")).toBe("Loading...");
    expect(text(root, "offline")).toContain("Offline");
  });
  it("recovers by itself when the network returns", async () => {
    let down = true;
    const { root, handle } = await start({ fail: () => down });
    down = false;
    await handle.refresh();
    expect(text(root, "name")).toBe("Al Noor");
    expect((root.querySelector("[data-role=offline]") as HTMLElement).hidden).toBe(true);
  });
  it("an unknown masjid says so", async () => {
    const { root } = await start({ fetch: async () => json(404, { error: { code: "not_found" } }) });
    expect(text(root, "name")).toBe("Masjid not found");
  });
  it("a broken or full localStorage never crashes the page", async () => {
    const bad = { getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("quota"); } };
    const { root } = await start({ storage: bad });
    expect(text(root, "name")).toBe("Al Noor");
  });
  it("corrupt cached JSON is ignored", async () => {
    const { root } = await start({ storage: store({ "masjid-display:al-noor": "{not json" }) });
    expect(text(root, "name")).toBe("Al Noor");
  });
  it("midnight rollover re-renders the table for the new day and refreshes", async () => {
    let t = Date.UTC(2026, 0, 16, 4, 59, 50); // 23:59:50 on the 15th
    const { root, handle, srv } = await start({ now: () => t });
    const before = srv.fetch.mock.calls.length;
    t = Date.UTC(2026, 0, 16, 5, 0, 5);       // 00:00:05 on the 16th
    handle.tick();
    expect(handle.state.shownDate).toBe("2026-01-16");
    await new Promise((r) => setTimeout(r, 0));
    expect(srv.fetch.mock.calls.length).toBeGreaterThan(before);
    expect(text(root, "nextlabel")).toBe("Adhan in Fajr");
  });
});

describe("announcements", () => {
  const anns = [{ id: "1", title: "Dinner Friday", body: "Bring a dish", priority: "normal" }, { id: "2", title: "Janazah", body: "After Dhuhr", priority: "urgent" }];
  it("urgent pre-empts and is marked", async () => {
    const { root } = await start({ anns });
    expect((root.querySelector("[data-role=ann]") as HTMLElement).hidden).toBe(false);
    expect(text(root, "anntitle")).toBe("Urgent: Janazah");
    expect(text(root, "annbody")).toBe("After Dhuhr");
    expect(root.querySelector("[data-role=ann]")!.className).toContain("urgent");
  });
  it("hidden when there are none", async () => {
    const { root } = await start();
    expect((root.querySelector("[data-role=ann]") as HTMLElement).hidden).toBe(true);
  });
  it("normal ones rotate", async () => {
    let t = NOW;
    const { root, handle } = await start({ anns: [{ id: "1", title: "A", body: "", priority: "normal" }, { id: "2", title: "B", body: "", priority: "normal" }], now: () => t });
    const first = text(root, "anntitle");
    t += 10_000; handle.tick();
    expect(text(root, "anntitle")).not.toBe(first);
  });
  it("text is never interpreted as markup (stored XSS)", async () => {
    const evil = '<img src=x onerror=alert(1)>';
    const { root } = await start({ anns: [{ id: "1", title: evil, body: evil, priority: "normal" }] });
    expect(text(root, "anntitle")).toBe(evil);
    expect(root.querySelector("img")).toBeNull();
  });
  it("a masjid name containing markup is also inert", async () => {
    const { root } = await start({ fetch: async (u: string) => u.includes("/times") ? json(200, { masjid: "<b>x</b>", ...dayView(NYC, "2026-01-15") }) : json(200, { announcements: [] }) });
    expect(root.querySelector("h1 b")).toBeNull();
    expect(text(root, "name")).toBe("<b>x</b>");
  });
});

describe("Jumu'ah on the screen", () => {
  const FRI_NOW = Date.UTC(2026, 0, 16, 18, 0, 0); // Friday 13:00 in New York
  const cfg = { ...NYC, jumuah: [{ khutbah: "13:30", iqamah: "13:50", khateeb: "Imam Yusuf", language: "English" }] };
  async function mountFriday(c: MasjidTimesConfig, o: { now?: number; lang?: string; storage?: any; fetch?: any } = {}) {
    const root = document.createElement("div"); document.body.append(root);
    const srv = server({ cfg: c, now: () => FRI_NOW });
    let n = 0;
    const inner = o.fetch ?? srv.fetch;
    const handle = d.mount(root, { slug: "al-noor", lang: o.lang, doc: document, fetch: async (u: string) => { if (++n > 300) throw new Error("runaway"); return inner(u); }, now: () => o.now ?? FRI_NOW, storage: o.storage ?? store(), setInterval: () => 1, clearInterval: () => {} });
    await handle.ready;
    return { root, handle };
  }
  it("a Friday shows a Jumu'ah row per slot (with khateeb and language) and counts down to the khutbah", async () => {
    const { root } = await mountFriday(cfg);
    expect(text(root, "nextlabel")).toBe("Khutbah in Jumu'ah");
    expect(text(root, "countdown")).toBe("30:00");
    const row = root.querySelector('[data-prayer="jumuah-0"]')!;
    expect(row.textContent).toContain("Jumu'ah (Imam Yusuf · English)");
    expect(row.textContent).toContain("1:30 PM");
    expect(row.textContent).toContain("1:50 PM");
  });
  it("after the khutbah it counts down to the Jumu'ah iqamah", async () => {
    const { root } = await mountFriday(cfg, { now: FRI_NOW + 40 * 60_000 });
    expect(text(root, "nextlabel")).toBe("Iqamah in Jumu'ah");
    expect(text(root, "countdown")).toBe("10:00");
  });
  it("the table scales with its row count so extra slots never overflow the screen", async () => {
    const two = { ...NYC, jumuah: [{ khutbah: "12:30" }, { khutbah: "13:45" }] };
    expect((await mountFriday(two)).root.querySelector<HTMLElement>("[data-role=root]")!.style.getPropertyValue("--n")).toBe("8");
    expect((await mountFriday(cfg)).root.querySelector<HTMLElement>("[data-role=root]")!.style.getPropertyValue("--n")).toBe("7");
    expect((await start()).root.querySelector<HTMLElement>("[data-role=root]")!.style.getPropertyValue("--n")).toBe("6");
  });
  it("a non-Friday has no Jumu'ah row", async () => {
    const { root } = await start();
    expect(root.querySelector('[data-prayer^="jumuah"]')).toBeNull();
  });
  it("the Friday slots survive going offline (they are in the saved copy)", async () => {
    const storage = store();
    await mountFriday(cfg, { storage });
    const { root } = await mountFriday(cfg, { storage, fetch: async () => { throw new TypeError("offline"); } });
    expect(text(root, "countdown")).toBe("30:00");
    expect(root.querySelector('[data-prayer="jumuah-0"]')).not.toBeNull();
  });
  it("Arabic: translated labels and row name", async () => {
    const { root } = await mountFriday(cfg, { lang: "ar" });
    expect(text(root, "nextlabel")).toBe("الخطبة بعد الجمعة");
    expect(root.querySelector('[data-prayer="jumuah-0"]')!.textContent).toContain("الجمعة");
  });
  it("khateeb text is inert", async () => {
    const { root } = await mountFriday({ ...NYC, jumuah: [{ khutbah: "13:30", khateeb: "<img src=x onerror=alert(1)>" }] });
    expect(root.querySelector("img")).toBeNull();
  });
});

describe("special prayers on the screen", () => {
  const cfg = { ...NYC, special: [{ kind: "taraweeh" as const, title: "Taraweeh", startsOn: "2026-01-10", endsOn: "2026-01-20", time: "20:45", note: "8 rakat" }] };
  async function mountSpecial(c: MasjidTimesConfig, o: { now?: number; lang?: string; storage?: any; fetch?: any } = {}) {
    const root = document.createElement("div"); document.body.append(root);
    const srv = server({ cfg: c, now: () => NOW });
    let n = 0;
    const inner = o.fetch ?? srv.fetch;
    const handle = d.mount(root, { slug: "al-noor", lang: o.lang, doc: document, fetch: async (u: string) => { if (++n > 300) throw new Error("runaway"); return inner(u); }, now: () => o.now ?? NOW, storage: o.storage ?? store(), setInterval: () => 1, clearInterval: () => {} });
    await handle.ready;
    return { root, handle };
  }
  it("shows a row for today's special prayer and counts down to it after the regular ones", async () => {
    const { root } = await mountSpecial(cfg, { now: Date.UTC(2026, 0, 16, 2, 0, 0) }); // 21:00 local: isha is over
    expect(root.querySelector('[data-prayer="special-0"]')!.textContent).toContain("Taraweeh (8 rakat)");
    expect(root.querySelector('[data-prayer="special-0"]')!.textContent).toContain("8:45 PM");
  });
  it("counts down to Taraweeh when it is the next thing today", async () => {
    // isha adhan is 17:54 and its iqamah 20:30 for this masjid; at 20:35 the next event is Taraweeh at 20:45
    const { root } = await mountSpecial(cfg, { now: Date.UTC(2026, 0, 16, 1, 35, 0) });
    expect(text(root, "nextlabel")).toBe("Taraweeh in");
    expect(text(root, "countdown")).toBe("10:00");
  });
  it("Arabic wording", async () => {
    const { root } = await mountSpecial(cfg, { now: Date.UTC(2026, 0, 16, 1, 35, 0), lang: "ar" });
    expect(text(root, "nextlabel")).toBe("Taraweeh بعد");
  });
  it("the text scales with the extra rows", async () => {
    const { root } = await mountSpecial(cfg);
    expect(root.querySelector<HTMLElement>("[data-role=root]")!.style.getPropertyValue("--n")).toBe("7");
  });
  it("no row outside the date range", async () => {
    const { root } = await mountSpecial({ ...cfg, special: [{ ...cfg.special![0]!, startsOn: "2026-02-01", endsOn: "2026-02-05" }] });
    expect(root.querySelector('[data-prayer^="special"]')).toBeNull();
  });
  it("survives going offline (kept in the saved copy)", async () => {
    const storage = store();
    await mountSpecial(cfg, { storage });
    const { root } = await mountSpecial(cfg, { storage, fetch: async () => { throw new TypeError("offline"); } });
    expect(root.querySelector('[data-prayer="special-0"]')).not.toBeNull();
  });
  it("title and note are inert text", async () => {
    const evil = "<img src=x onerror=alert(1)>";
    const { root } = await mountSpecial({ ...NYC, special: [{ kind: "other", title: evil, startsOn: "2026-01-15", endsOn: "2026-01-15", time: "21:00", note: evil }] });
    expect(root.querySelector("img")).toBeNull();
    expect(root.querySelector('[data-prayer="special-0"]')!.textContent).toContain(evil);
  });
});

describe("campaign thermometer on the screen", () => {
  const camp = (o: object = {}) => ({ id: "c1", name: "Masjid roof", goalCents: 500000, raisedCents: 125000, percent: 25, endsOn: null, ...o });
  const strip = (root: HTMLElement) => root.querySelector("[data-role=camp]") as HTMLElement;
  it("shows the campaign name, a progress bar at the right width, the percentage and the amounts", async () => {
    const { root } = await start({ camps: [camp()] });
    expect(strip(root).hidden).toBe(false);
    expect(text(root, "campname")).toBe("Masjid roof");
    expect(text(root, "camptext")).toBe("25% · $1,250 of $5,000");
    const bar = root.querySelector("[data-role=campbar]") as HTMLElement;
    expect([bar.getAttribute("role"), bar.getAttribute("aria-valuenow"), bar.getAttribute("aria-label"), (bar.firstElementChild as HTMLElement).style.width]).toEqual(["progressbar", "25", "Masjid roof", "25%"]);
  });
  it("a goal that is exceeded shows 100%, never more", async () => {
    const { root } = await start({ camps: [camp({ raisedCents: 900000 })] });
    expect(text(root, "camptext")).toBe("100% · $9,000 of $5,000");
    expect(((root.querySelector("[data-role=campbar]") as HTMLElement).firstElementChild as HTMLElement).style.width).toBe("100%");
  });
  it("a campaign without a goal shows only the raised total and no bar", async () => {
    const { root } = await start({ camps: [camp({ goalCents: null, percent: null })] });
    expect(text(root, "camptext")).toBe("$1,250 raised");
    expect((root.querySelector("[data-role=campbar]") as HTMLElement).hidden).toBe(true);
  });
  it("rotates through several campaigns, one at a time", async () => {
    let t = NOW;
    const { root, handle } = await start({ camps: [camp({ name: "A" }), camp({ id: "c2", name: "B" })], now: () => t });
    const first = text(root, "campname");
    t += 10_000; handle.tick();
    expect(text(root, "campname")).not.toBe(first);
    expect(["A", "B"]).toContain(text(root, "campname"));
  });
  it("is hidden when there are no active campaigns", async () => {
    const { root } = await start();
    expect(strip(root).hidden).toBe(true);
  });
  it("a failing campaigns request never affects prayer times, and the last known list is kept", async () => {
    const down = { v: false };
    const { root, handle } = await start({ camps: [camp()], failCamps: () => down.v });
    expect(strip(root).hidden).toBe(false);
    down.v = true;
    await handle.refresh();
    expect(text(root, "countdown")).toBe("1:35:00");
    expect(strip(root).hidden).toBe(false);                   // still shows the last list
    expect((root.querySelector("[data-role=offline]") as HTMLElement).hidden).toBe(true); // an extra failing is not "offline"
    expect(text(root, "campname")).toBe("Masjid roof");
  });
  it("the campaigns are in the saved copy, so they survive going offline", async () => {
    const storage = store();
    await start({ camps: [camp()], storage });
    const { root } = await start({ storage, fail: () => true });
    expect(strip(root).hidden).toBe(false);
    expect(text(root, "camptext")).toBe("25% · $1,250 of $5,000");
  });
  it("the table text shrinks to make room for the strip (and returns to normal without it)", async () => {
    const withCamp = (await start({ camps: [camp()] })).root.querySelector<HTMLElement>("[data-role=root]")!;
    const without = (await start()).root.querySelector<HTMLElement>("[data-role=root]")!;
    expect([withCamp.style.getPropertyValue("--n"), without.style.getPropertyValue("--n")]).toEqual(["8.5", "6"]);
  });
  it("one extra request per refresh, never a storm", async () => {
    const { srv, handle } = await start({ camps: [camp()] });
    expect(srv.calls.filter((c) => c === "/campaigns")).toHaveLength(1);
    await handle.refresh();
    expect(srv.calls.filter((c) => c === "/campaigns")).toHaveLength(2);
  });
  it("the currency comes from the screen's address; an invalid one falls back to dollars", async () => {
    expect(text((await start({ camps: [camp()], currency: "EUR" })).root, "camptext")).toBe("25% · €1,250 of €5,000");
    expect(text((await start({ camps: [camp()], currency: "eur" })).root, "camptext")).toBe("25% · $1,250 of $5,000");
    expect(text((await start({ camps: [camp()], currency: "<script>" })).root, "camptext")).toBe("25% · $1,250 of $5,000");
  });
  it("Arabic: translated wording, Latin digits, right-to-left", async () => {
    const { root } = await start({ camps: [camp()], lang: "ar" });
    expect(text(root, "camptext")).toMatch(/^25% · .*1,250.* من .*5,000/);
    expect(text(root, "camptext")).toContain("\u2066$1,250\u2069"); // each amount isolated left-to-right inside the Arabic sentence
    expect(text(root, "camptext")).toContain("\u2066$5,000\u2069");
    expect(text(root, "camptext")).not.toMatch(/[\u0660-\u0669]/);
  });
  it("a campaign name containing markup is inert text", async () => {
    const evil = "<img src=x onerror=alert(1)>";
    const { root } = await start({ camps: [camp({ name: evil })] });
    expect(root.querySelector("img")).toBeNull();
    expect(text(root, "campname")).toBe(evil);
  });
  it("malformed responses are ignored (not an array, wrong shape)", async () => {
    const { root } = await start({ fetch: async (u: string) => u.includes("/campaigns") ? json(200, { campaigns: "nope" }) : u.includes("/announcements") ? json(200, { announcements: [] }) : json(200, { masjid: "Al Noor", ...dayView(NYC, "2026-01-15") }) });
    expect(strip(root).hidden).toBe(true);
    expect(text(root, "countdown")).toBe("1:35:00");
  });
});

describe("languages", () => {
  it("Arabic: right-to-left, Arabic names, Arabic labels, Latin digits, Arabic Hijri month", async () => {
    const { root } = await start({ lang: "ar" });
    const wrap = root.querySelector("[data-role=root]")!;
    expect(wrap.getAttribute("dir")).toBe("rtl");
    expect(wrap.getAttribute("lang")).toBe("ar");
    expect(text(root, "nextlabel")).toBe("الأذان بعد العصر");
    expect(root.querySelector('[data-prayer="fajr"]')!.textContent).toContain("الفجر");
    expect(text(root, "countdown")).toBe("1:35:00");
    expect(text(root, "hijri")).toMatch(/[\u0600-\u06FF]/);
    expect(root.textContent).not.toMatch(/[\u0660-\u0669]/);
  });
  it("Urdu is right-to-left; English is left-to-right", async () => {
    expect((await start({ lang: "ur" })).root.querySelector("[data-role=root]")!.getAttribute("dir")).toBe("rtl");
    expect((await start({ lang: "en" })).root.querySelector("[data-role=root]")!.getAttribute("dir")).toBe("ltr");
  });
});
