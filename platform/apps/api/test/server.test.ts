import { randomBytes } from "node:crypto";
import { request } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAuth } from "@platform/auth";
import { createTestDb } from "@platform/db";
import { createApp, serve } from "../src/index.ts";

let close: () => Promise<void>, stop: () => Promise<void>, base: string, port: number;

beforeAll(async () => {
  const db = await createTestDb("platform_test_server");
  const auth = createAuth({ pool: db.pool, secretKey: randomBytes(32), baseUrl: "x", mailer: { send: async () => {} }, cost: { N: 2 ** 12, r: 8, p: 1 } });
  const s = await serve(createApp({ pool: db.pool, auth, publicOrigin: "http://localhost:5173", rateLimit: false, log: () => {} }), { port: 0, hostname: "127.0.0.1" });
  port = s.port; base = `http://127.0.0.1:${port}`;
  close = db.close; stop = s.close;
});
afterAll(async () => { await stop(); await close(); });

const post = (path: string, body: string, headers: Record<string, string> = { "content-type": "application/json" }) =>
  fetch(base + path, { method: "POST", headers, body });

describe("real HTTP", () => {
  it("healthz reports the database is up", async () => {
    const r = await fetch(base + "/healthz");
    expect([r.status, await r.json()]).toEqual([200, { ok: true }]);
  });
  it("serves widget.js with the right type, caching and CORS", async () => {
    const r = await fetch(base + "/widget.js");
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toContain("text/javascript");
    expect(r.headers.get("cache-control")).toContain("max-age=3600");
    expect(r.headers.get("access-control-allow-origin")).toBe("*");
    expect(await r.text()).toContain("data-masjid-widget");
  });
  it("serves the signage page for any valid slug with a locked-down CSP, and the player script and service worker", async () => {
    const page = await fetch(base + "/display/al-noor");
    expect(page.status).toBe(200);
    expect(page.headers.get("content-type")).toContain("text/html");
    const csp = page.headers.get("content-security-policy")!;
    expect(csp).toContain("script-src 'self'");
    expect(csp).not.toMatch(/script-src[^;]*unsafe/);
    expect(csp).toContain("frame-ancestors 'none'");
    expect(page.headers.get("cache-control")).toBe("no-cache");
    const html = await page.text();
    expect(html).toContain('<script src="/display.js"></script>');
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/); // no inline scripts, which is what the CSP relies on
    const js = await fetch(base + "/display.js");
    expect([js.status, js.headers.get("content-type")]).toEqual([200, "text/javascript; charset=utf-8"]);
    const sw = await fetch(base + "/display/sw.js");
    expect(sw.headers.get("service-worker-allowed")).toBe("/display/");
    expect(sw.headers.get("content-type")).toContain("javascript");
  });
  it("rejects malformed slugs on the signage route", async () => {
    for (const bad of ["Bad_Slug", "a%20b", "-x", "x-", "<script>"]) expect((await fetch(`${base}/display/${bad}`)).status, bad).toBe(404);
  });
  it("JSON bodies stream through the adapter (sign-up works over a real socket)", async () => {
    const r = await post("/v1/auth/signup", JSON.stringify({ email: "net@x.test", password: "correct-horse-battery" }));
    expect(r.status).toBe(202);
  });
  it("malformed JSON -> 400 over the wire", async () => {
    expect((await post("/v1/auth/login", "{nope")).status).toBe(400);
  });
  it("oversized body -> 413 and the server keeps working", async () => {
    expect((await post("/v1/auth/login", JSON.stringify({ email: "x".repeat(300_000) }))).status).toBe(413);
    expect((await fetch(base + "/healthz")).status).toBe(200);
  });
  it("an early response to a large upload does not wedge the connection (20 rounds, new and reused sockets)", async () => {
    for (let i = 0; i < 20; i++) {
      const r = await post("/v1/auth/login", JSON.stringify({ email: "x".repeat(300_000) }));
      expect(r.status).toBe(413);
      expect((await fetch(base + "/healthz")).status).toBe(200);
    }
  });
  it("unknown route and wrong method return JSON errors", async () => {
    const a = await fetch(base + "/nope");
    expect([a.status, (await a.json() as any).error.code]).toEqual([404, "not_found"]);
    expect((await fetch(base + "/v1/auth/login")).status).toBe(404);
  });
  it("HEAD returns headers without a body", async () => {
    const r = await fetch(base + "/healthz", { method: "HEAD" });
    expect([r.status, await r.text()]).toEqual([200, ""]);
  });
  it("handles 50 concurrent requests", async () => {
    const rs = await Promise.all(Array.from({ length: 50 }, () => fetch(base + "/v1/public/masjids/nope/times")));
    expect(rs.every((r) => r.status === 404)).toBe(true);
  });
  it("a malformed Host header gets a clean 400, not a crash", async () => {
    const status = await new Promise<number>((res, rej) => {
      const q = request({ host: "127.0.0.1", port, path: "/healthz", headers: { host: "bad host with spaces" } }, (r) => { r.resume(); res(r.statusCode!); });
      q.on("error", rej); q.end();
    });
    expect(status).toBe(400);
    expect((await fetch(base + "/healthz")).status).toBe(200);
  });
});
