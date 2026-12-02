// A tiny Chrome driver over the DevTools protocol (no Playwright/Puppeteer: ADR 0001 keeps dependencies minimal).
// Everything a person does is done through the page: find by visible text or label, type, click, read what is on screen.
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CHROME = process.env.CHROME_BIN ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function launch({ port = 9400 + Math.floor(Math.random() * 500), dir, width = 1000, height = 1500 }) {   // a fresh debugging port each run: never attach to a Chrome left over from an earlier run
  mkdirSync(dir, { recursive: true });
  const profile = mkdtempSync(join(tmpdir(), "e2e-chrome-")); // a clean profile every run: the public lists are cacheable, a stale cache from the previous run would hand us ids from the previous database
  const proc = spawn(CHROME, ["--headless=new", "--disable-gpu", ...(process.env.CI ? ["--no-sandbox"] : []), "--hide-scrollbars", `--remote-debugging-port=${port}`, `--window-size=${width},${height}`, `--user-data-dir=${profile}`, "about:blank"], { stdio: "ignore", detached: true });   // its own process group, so every helper process can be killed with it
  if (await fetch(`http://localhost:${port}/json`).then(() => true, () => false)) throw new Error(`something already listens on debugging port ${port}`);
  let targets;
  for (let i = 0; i < 40 && !targets; i++) { await sleep(250); targets = await fetch(`http://localhost:${port}/json`).then((r) => r.json()).catch(() => null); }
  if (!targets) throw new Error("Chrome did not start (set CHROME_BIN)");
  const ws = new WebSocket(targets.find((t) => t.type === "page").webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let n = 0; const pending = new Map(); const consoleErrors = [], netErrors = []; let onLoad = null;
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) { const [res, rej] = pending.get(m.id); pending.delete(m.id); m.error ? rej(new Error(m.error.message)) : res(m.result); return; }
    if (m.method === "Runtime.exceptionThrown") consoleErrors.push("exception: " + (m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text));
    if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") consoleErrors.push("console.error: " + m.params.args.map((a) => a.value ?? a.description ?? "").join(" ").slice(0, 300));
    if (m.method === "Network.responseReceived" && m.params.response.status >= 400 && /\/v1\//.test(m.params.response.url)) netErrors.push({ id: m.params.requestId, line: `${m.params.response.status} ${m.params.response.url.replace(/^https?:\/\/[^/]+/, "")}` });
    if (m.method === "Page.loadEventFired" && onLoad) onLoad();
  };
  const send = (method, params = {}) => new Promise((res, rej) => { const id = ++n; pending.set(id, [res, rej]); ws.send(JSON.stringify({ id, method, params })); });
  await send("Page.enable"); await send("Runtime.enable"); await send("Network.enable");
  await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });

  /** Runs `body` in the page and returns its JSON value. */
  const run = async (body, arg) => {
    const r = await send("Runtime.evaluate", { expression: `(async()=>{const __a=${JSON.stringify(arg ?? null)};${HELPERS}\n${body}})()`, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  const until = async (what, probe, arg, ms = 10000) => {
    const t0 = Date.now(); let last;
    while (Date.now() - t0 < ms) { try { last = await run(probe, arg); if (last) return last; } catch (e) { last = e.message; } await sleep(120); }
    throw new Error(`timed out after ${ms}ms waiting for ${what}${typeof last === "string" ? ` (${last})` : ""}`);
  };
  const api = {
    consoleErrors, netErrors, run,
    /** Runs `source` in every page before any of its own scripts (so it sees what happens during the first load). */
    addInitScript: (source) => send("Page.addScriptToEvaluateOnNewDocument", { source }),
    /** The last failed API requests with their response bodies. */
    async failedRequests(n = 4) { const out = []; for (const e of netErrors.slice(-n)) out.push(e.line + " " + (await send("Network.getResponseBody", { requestId: e.id }).then((r) => r.body.slice(0, 160), () => "(body gone)"))); return out; },
    async goto(url) { const p = new Promise((r) => (onLoad = r)); await send("Page.navigate", { url }); await Promise.race([p, sleep(8000)]); await sleep(300); },
    /** Waits until the text (string = substring, RegExp = pattern) is visible on the page. */
    waitText: (t, ms) => until(`text ${t}`, "return pat(__a).test(document.body.innerText)", pattern(t), ms),
    async gone(t, ms = 6000) { await until(`text ${t} to disappear`, "return !pat(__a).test(document.body.innerText)", pattern(t), ms); },
    has: (t) => run("return pat(__a).test(document.body.innerText)", pattern(t)),
    text: () => run("return document.body.innerText"),
    url: () => run("return location.pathname + location.search"),
    /** Click the button, link or summary whose accessible name is `name` (exact match preferred, then prefix). */
    click: (name, ms) => until(`to click "${name}"`, "const e=find(__a,'click'); if(!e) return false; e.scrollIntoView({block:'center'}); e.click(); return true", pattern(name, true), ms),
    /** Type into the field with this label (or aria-label). Selects take an option's visible text. */
    fill: (label, value, ms) => until(`field "${label}"`, "const e=find(__a.l,'field'); if(!e) return false; return setValue(e, __a.v)", { l: pattern(label, true), v: String(value) }, ms),
    /** Like fill, but for the last field with that label (when a page has the same label twice, e.g. a form and a filter). */
    fillLast: (label, value, ms) => until(`last field "${label}"`, "const e=find(__a.l,'field',true); if(!e) return false; return setValue(e, __a.v)", { l: pattern(label, true), v: String(value) }, ms),
    check: (label, ms) => until(`radio "${label}"`, "const e=find(__a,'field'); if(!e) return false; e.click(); return e.checked", pattern(label, true), ms),
    /** Ticks a checkbox exactly once, then waits for the page to show it ticked (a controlled checkbox only flips after the server answers, so polling the click would toggle it back). */
    async tick(label, ms) {
      await until(`checkbox "${label}"`, "const e=find(__a,'field'); if(!e) return false; if(!e.checked) e.click(); return true", pattern(label, true), ms);
      await until(`checkbox "${label}" to be ticked`, "const e=find(__a,'field'); return !!e && e.checked", pattern(label, true), ms);
    },
    /** Visible text of the element labelled `label` (e.g. the secret key). */
    labelled: (label, ms) => until(`element labelled "${label}"`, "const e=find(__a,'labelled'); return e ? e.textContent.trim() : false", pattern(label, true), ms),
    count: (sel) => run("return document.querySelectorAll(__a).length", sel),
    optionTexts: (label) => run("const e=find(__a,'field'); return e ? [...e.options].map(o=>o.text) : null", pattern(label, true)),
    value: (label) => run("const e=find(__a,'field'); return e ? e.value : null", pattern(label, true)),
    attr: (sel, name) => run("const e=document.querySelector(__a.s); return e ? e.getAttribute(__a.n) : null", { s: sel, n: name }),
    dir: () => run("return document.documentElement.dir"),
    /** A phone-sized (or any) viewport. */
    /** Empties the browser's HTTP cache (a first-time visitor has none). */
    clearCache: async () => { await send("Network.enable"); await send("Network.clearBrowserCache"); },
    setViewport: (width, height, mobile = false) => send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile }),
    /** Cuts or restores the network (for the offline signage copy). */
    setOffline: (offline) => send("Network.emulateNetworkConditions", { offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }),
    /** Pixels by which the page is wider than the window (0 = fits; anything above 1 is a horizontal scroll bar on a phone). */
    overflow: () => run("return Math.max(0, document.documentElement.scrollWidth - window.innerWidth)"),
    /** Controls a screen reader cannot name: inputs without a label, buttons and links without a name, images without a description. */
    audit: () => run(AUDIT),
    async screenshot(file) { const r = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true }); writeFileSync(file, Buffer.from(r.data, "base64")); },
    async close() { try { ws.close(); } catch {} try { process.kill(-proc.pid, "SIGKILL"); } catch {} await sleep(500); rmSync(profile, { recursive: true, force: true }); },
  };
  return api;
}

/** String -> substring pattern, RegExp -> its source; `exact` first tries a full match (so "Role" is not "Role of x"). */
function pattern(t, exactFirst = false) { return t instanceof RegExp ? { src: t.source, flags: t.flags } : { src: t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), flags: "i", exactFirst }; }

// Page-side helpers, injected into every evaluation.
const HELPERS = String.raw`
const pat = (p) => new RegExp(p.src, p.flags);
const vis = (e) => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return s.visibility !== 'hidden' && s.display !== 'none' && (r.width > 0 || r.height > 0); };
const norm = (s) => (s || '').replace(/\s+/g, ' ').trim();
const nameOf = (e) => norm(e.getAttribute('aria-label') || e.textContent);
function candidates(kind) {
  if (kind === 'click') return [...document.querySelectorAll('button, a[href], summary, [role=button]')];
  if (kind === 'field') return [...document.querySelectorAll('input, select, textarea')];
  return [...document.querySelectorAll('[aria-label], [aria-labelledby]')];
}
function labelOf(e) {
  const al = e.getAttribute('aria-label'); if (al) return norm(al);
  const lb = e.closest('label'); if (lb) { const sp = lb.querySelector(':scope > span'); return norm(sp ? sp.textContent : lb.textContent.replace(e.tagName === 'TEXTAREA' ? e.value : '', '')); }
  const id = e.id && document.querySelector('label[for="' + e.id + '"]'); if (id) return norm(id.textContent);
  return '';
}
function find(p, kind, last) {
  const re = pat(p); const list = candidates(kind).filter(vis);
  const nm = (e) => (kind === 'click' ? nameOf(e) : labelOf(e));
  const pick = (hits) => (last ? hits[hits.length - 1] : hits[0]);
  if (p.exactFirst) { const full = new RegExp('^' + p.src + '$', p.flags); const hits = list.filter((e) => full.test(nm(e))); if (hits.length) return pick(hits); }
  return pick(list.filter((e) => re.test(nm(e))));
}
function setValue(e, v) {
  if (e.tagName === 'SELECT') {
    const o = [...e.options].find((x) => x.text === v || x.value === v) || [...e.options].find((x) => x.text.toLowerCase().includes(v.toLowerCase()));
    if (!o) return false;
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(e, o.value); e.dispatchEvent(new Event('change', { bubbles: true })); return true;
  }
  const proto = e.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(e, v);
  e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); return true;
}
`;

const AUDIT = String.raw`
const bad = [];
const hidden = (e) => e.closest('[aria-hidden="true"], [hidden]');
for (const e of document.querySelectorAll('input, select, textarea')) {
  if (!vis(e) || hidden(e) || e.type === 'hidden') continue;
  if (!labelOf(e) && !e.getAttribute('aria-labelledby')) bad.push('field without a label: ' + e.tagName.toLowerCase() + (e.type ? '[' + e.type + ']' : '') + ' ' + (e.name || e.id || ''));
}
for (const e of document.querySelectorAll('button, a[href], [role=button]')) {
  if (!vis(e) || hidden(e)) continue;
  if (!nameOf(e) && !e.getAttribute('aria-labelledby') && !e.getAttribute('title')) bad.push('no name: ' + e.tagName.toLowerCase());
}
for (const e of document.querySelectorAll('svg[role=img], img')) { if (!vis(e) || hidden(e)) continue; if (!e.getAttribute('aria-label') && !e.getAttribute('alt')) bad.push('image without a description'); }
if (!document.documentElement.lang) bad.push('page has no lang attribute');
if (!document.querySelector('h1')) bad.push('page has no top-level heading');
return bad;
`;
