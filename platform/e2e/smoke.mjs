// Black-box checks of a running deployment (the container, or any URL): health, the app shell and its security headers, client-side routes,
// the API namespace, the public widget, and one real API call. Usage: node e2e/smoke.mjs http://localhost:3000
const base = (process.argv[2] ?? "http://localhost:3000").replace(/\/$/, "");
let failed = 0;
const check = async (name, fn) => { try { await fn(); console.log("  ok  ", name); } catch (e) { failed++; console.log("  FAIL", name, "-", e.message); } };
const expect = (c, m) => { if (!c) throw new Error(m); };
const get = (p, o) => fetch(base + p, o);

await check("health: the database answers", async () => { const r = await get("/healthz"); expect(r.status === 200 && (await r.json()).ok === true, "healthz " + r.status); });
await check("the home page is the app shell with a strict content security policy", async () => {
  const r = await get("/"); const t = await r.text();
  expect(r.status === 200 && t.includes('<div id="root">'), "no app shell");
  const csp = r.headers.get("content-security-policy") ?? "";
  expect(csp.includes("script-src 'self'") && csp.includes("frame-ancestors 'none'") && !/unsafe-eval/.test(csp), "weak CSP: " + csp);
  expect(r.headers.get("x-content-type-options") === "nosniff", "nosniff missing");
  const asset = t.match(/\/assets\/[\w.-]+\.js/)?.[0]; expect(asset, "no script asset in the page");
  const a = await get(asset); expect(a.status === 200 && /immutable/.test(a.headers.get("cache-control") ?? ""), "asset not served immutable");
});
await check("client-side routes fall back to the app; unknown files and the API namespace do not", async () => {
  expect((await get("/signin")).status === 200 && (await (await get("/orgs/x/school")).text()).includes('<div id="root">'), "SPA fallback");
  expect((await get("/assets/nope.js")).status === 404, "a missing asset must be 404");
  const api = await get("/v1/nope"); expect(api.status === 404 && (await api.json()).error.code === "not_found", "API 404 must be JSON");
});
await check("the public widget script and the signage shell are served", async () => {
  const w = await get("/widget.js"); expect(w.status === 200 && (w.headers.get("content-type") ?? "").includes("javascript"), "widget.js");
  expect((await get("/display.js")).status === 200, "display.js");
});
await check("a real API round trip: sign-up is accepted with the neutral answer, and a bad login is refused", async () => {
  const email = `smoke${Date.now()}@example.com`;
  const s = await get("/v1/auth/signup", { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ email, password: "correct-horse-battery-1" }) });
  expect(s.status === 202, "signup " + s.status);
  const l = await get("/v1/auth/login", { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ email, password: "wrong-password-123" }) });
  expect(l.status === 401, "login " + l.status);
});
console.log(failed ? `\n${failed} smoke check(s) failed` : "\nsmoke test passed");
process.exit(failed ? 1 : 0);
