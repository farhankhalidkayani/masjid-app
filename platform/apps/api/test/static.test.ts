import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/index.ts";
import { CSP } from "../src/static.ts";
import { loadConfig } from "../src/config.ts";

let dist: string, app: ReturnType<typeof createApp>, httpsApp: ReturnType<typeof createApp>;
const mk = (publicOrigin: string, webDist = dist) => createApp({ pool: { query: async () => ({}) } as never, auth: {} as never, publicOrigin, rateLimit: false, log: () => {}, webDist });

beforeAll(() => {
  const root = mkdtempSync(join(tmpdir(), "static-test-"));
  dist = join(root, "dist");
  mkdirSync(join(dist, "assets"), { recursive: true });
  writeFileSync(join(dist, "index.html"), "<!doctype html><title>app</title><div id=root></div>");
  writeFileSync(join(dist, "assets", "index-abc123.js"), "console.log('app')");
  writeFileSync(join(dist, "assets", "index-abc123.js.map"), "{\"sources\":[\"secret\"]}");
  writeFileSync(join(dist, "assets", "index-abc123.css"), "body{}");
  writeFileSync(join(dist, "favicon.svg"), "<svg/>");
  writeFileSync(join(root, "secret.txt"), "TOP SECRET");                  // next to dist, outside it
  app = mk("http://localhost:5173"); httpsApp = mk("https://app.example.org");
});

describe("the web app is served from the API process", () => {
  it("the home page and every client-side route get index.html, uncached, with the security headers", async () => {
    for (const path of ["/", "/signin", "/orgs/0192/school", "/portal", "/apply/al-noor-school", "/pay/abc_DEF-123?status=thanks"]) {
      const r = await app.request(path);
      expect(r.status, path).toBe(200);
      expect(r.headers.get("content-type")).toBe("text/html; charset=utf-8");
      expect(await r.text()).toContain("<div id=root>");
      expect(r.headers.get("cache-control")).toBe("no-cache");
      expect(r.headers.get("content-security-policy")).toBe(CSP);
      expect(r.headers.get("x-content-type-options")).toBe("nosniff");
      expect(r.headers.get("x-frame-options")).toBe("DENY");
      expect(r.headers.get("referrer-policy")).toBe("same-origin");
    }
    expect(CSP).toContain("script-src 'self'"); expect(CSP).not.toMatch(/unsafe-eval|script-src[^;]*unsafe-inline/); expect(CSP).toContain("frame-ancestors 'none'");
  });
  it("hashed assets are cached for a year and typed; other files for an hour; HEAD has no body", async () => {
    const js = await app.request("/assets/index-abc123.js");
    expect(js.status).toBe(200); expect(js.headers.get("content-type")).toBe("text/javascript; charset=utf-8"); expect(js.headers.get("cache-control")).toBe("public, max-age=31536000, immutable"); expect(await js.text()).toBe("console.log('app')");
    expect((await app.request("/assets/index-abc123.css")).headers.get("content-type")).toBe("text/css; charset=utf-8");
    const ico = await app.request("/favicon.svg");
    expect(ico.headers.get("content-type")).toBe("image/svg+xml"); expect(ico.headers.get("cache-control")).toBe("public, max-age=3600");
    const head = await app.request("/assets/index-abc123.js", { method: "HEAD" });
    expect(head.status).toBe(200); expect(await head.text()).toBe("");
  });
  it("a missing file with an extension is a real 404 (not index.html); source maps are never served", async () => {
    for (const path of ["/assets/missing.js", "/nothing.png", "/assets/index-abc123.js.map"]) {
      const r = await app.request(path);
      expect(r.status, path).toBe(404);
      expect(await r.text()).not.toContain("<div id=root>");
    }
  });
  it("cannot leave the directory by any spelling of a parent path, a NUL byte or a broken escape", async () => {
    for (const path of ["/../secret.txt", "/%2e%2e/secret.txt", "/..%2fsecret.txt", "/assets/../../secret.txt", "/assets/%2e%2e/%2e%2e/secret.txt", "/%2e%2e%2fsecret.txt", "//..//secret.txt", "/..%5csecret.txt", "/%00", "/index.html%00.png", "/%E0%A4%A", "/assets/..%2f..%2fsecret.txt"]) {
      const r = await app.request(path);
      const body = await r.text();
      expect(body, path).not.toContain("TOP SECRET");
      expect([200, 400, 404], path).toContain(r.status);
      if (r.status === 200) expect(body, path).toContain("<div id=root>");     // only ever the app shell
    }
  });
  it("the API's own namespace is never answered with a page; other methods are not served; existing public routes still work", async () => {
    for (const path of ["/v1/nope", "/v1", "/v1/", "/v1/orgs/x/anything"]) {
      const r = await app.request(path);
      expect(r.status, path).toBe(404); expect(r.headers.get("content-type")).toContain("application/json"); expect((await r.json()).error.code).toBe("not_found");
    }
    expect((await app.request("/signin", { method: "POST" })).status).toBe(404);
    expect((await app.request("/widget.js")).headers.get("content-type")).toContain("javascript");
    expect((await app.request("/healthz")).status).toBe(200);
    const display = await app.request("/display/al-noor");
    expect(display.status).toBe(200); expect(await display.text()).not.toContain("<div id=root>");                       // the signage page, not the app shell
  });
  it("HSTS only when the public address is https", async () => {
    expect((await httpsApp.request("/")).headers.get("strict-transport-security")).toContain("max-age=31536000");
    expect((await httpsApp.request("/assets/index-abc123.js")).headers.get("strict-transport-security")).toContain("max-age");
    expect((await app.request("/")).headers.get("strict-transport-security")).toBeNull();
  });
  it("without WEB_DIST the API serves no pages at all", async () => {
    const bare = createApp({ pool: {} as never, auth: {} as never, publicOrigin: "http://x", rateLimit: false, log: () => {} });
    const r = await bare.request("/signin");
    expect(r.status).toBe(404); expect(r.headers.get("content-type")).toContain("application/json");
  });
});

describe("configuration", () => {
  const ok = { DATABASE_URL: "postgres://u:p@h/d", AUTH_SECRET_KEY: "a".repeat(64), PUBLIC_URL: "http://localhost:5173" };
  it("WEB_DIST must hold an index.html; otherwise startup fails with a clear message", () => {
    expect(loadConfig({ ...ok, WEB_DIST: dist }).webDist).toBe(dist);
    expect(loadConfig(ok).webDist).toBeUndefined();
    expect(() => loadConfig({ ...ok, WEB_DIST: "/definitely/not/here" })).toThrow(/WEB_DIST must be a directory containing index.html/);
    expect(() => loadConfig({ ...ok, WEB_DIST: join(dist, "assets") })).toThrow(/WEB_DIST/);
  });
});
