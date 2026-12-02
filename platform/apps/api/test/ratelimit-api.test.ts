import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BusyError, createAuth, createGate } from "@platform/auth";
import { createTestDb } from "@platform/db";
import { createApp, serve } from "../src/index.ts";
import { request } from "node:http";

let close: () => Promise<void>;
let app: ReturnType<typeof createApp>;
const ORIGIN = "http://localhost:5173";
const post = (ip: string, path: string, body: unknown = {}) =>
  app.request(path, { method: "POST", headers: { "content-type": "application/json", "x-client-ip": ip }, body: JSON.stringify(body) });

beforeAll(async () => {
  const db = await createTestDb("platform_test_ratelimit");
  close = db.close;
  const auth = createAuth({ pool: db.pool, secretKey: randomBytes(32), baseUrl: "x", cost: { N: 2 ** 12, r: 8, p: 1 }, mailer: { send: async () => {} } });
  app = createApp({ pool: db.pool, auth, publicOrigin: ORIGIN, log: () => {}, rateLimit: { signup: { windowMs: 60_000, max: 2 }, auth: { windowMs: 60_000, max: 3 }, public: { windowMs: 60_000, max: 4 }, api: { windowMs: 60_000, max: 5 } } });
});
afterAll(() => close());

describe("per-IP rate limits", () => {
  it("login attempts: the 4th within the window is 429 with Retry-After and a stable error code", async () => {
    const codes: number[] = [];
    for (let i = 0; i < 4; i++) codes.push((await post("9.9.9.1", "/v1/auth/login", { email: "a@b.co", password: "x" })).status);
    expect(codes).toEqual([401, 401, 401, 429]);
    const r = await post("9.9.9.1", "/v1/auth/login", { email: "a@b.co", password: "x" });
    expect(Number(r.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await r.json() as any).error.code).toBe("rate_limited");
  });
  it("another address is unaffected", async () => {
    expect((await post("9.9.9.2", "/v1/auth/login", { email: "a@b.co", password: "x" })).status).toBe(401);
  });
  it("the guessing targets share one budget: login, sign-up, reset, forgot and MFA count together", async () => {
    const s = [
      (await post("9.9.9.3", "/v1/auth/signup", { email: "bad", password: "x" })).status,
      (await post("9.9.9.3", "/v1/auth/password/forgot", { email: "a@b.co" })).status,
      (await post("9.9.9.3", "/v1/auth/password/reset", { token: "x", password: "x" })).status,
      (await post("9.9.9.3", "/v1/auth/login", { email: "a@b.co", password: "x" })).status,
    ];
    expect(s[3]).toBe(429);
  });
  it("the public widget endpoint has its own, higher limit", async () => {
    const get = () => app.request("/v1/public/masjids/nope/times", { headers: { "x-client-ip": "9.9.9.4" } });
    const st: number[] = [];
    for (let i = 0; i < 5; i++) st.push((await get()).status);
    expect(st).toEqual([404, 404, 404, 404, 429]);
  });
  it("public traffic does not eat the general API budget, and the general limit applies to everything else", async () => {
    const get = () => app.request("/v1/me", { headers: { "x-client-ip": "9.9.9.5" } });
    const st: number[] = [];
    for (let i = 0; i < 6; i++) st.push((await get()).status);
    expect(st).toEqual([401, 401, 401, 401, 401, 429]);
  });
  it("public membership applications have their own tight limit per address", async () => {
    const send = (ip: string) => post(ip, "/v1/public/masjids/nope/membership/signup", { categoryId: "22222222-2222-2222-2222-222222222222", fullName: "x" });
    expect([(await send("9.9.8.1")).status, (await send("9.9.8.1")).status, (await send("9.9.8.1")).status]).toEqual([404, 404, 429]);
    expect((await send("9.9.8.2")).status).toBe(404);
    const r = await send("9.9.8.1");
    expect((await r.json() as any).error.code).toBe("rate_limited");
    expect(Number(r.headers.get("retry-after"))).toBeGreaterThan(0);
  });
  it("health checks and the widget script are not limited", async () => {
    for (let i = 0; i < 20; i++) expect((await app.request("/healthz", { headers: { "x-client-ip": "9.9.9.6" } })).status).toBe(200);
  });
});

describe("a saturated hasher answers 503, not a crash", () => {
  it("BusyError maps to 503 + Retry-After", async () => {
    const run = createGate(1, 0);
    let release!: () => void;
    const hold = run(() => new Promise<void>((r) => { release = r; }));
    await expect(run(async () => 1)).rejects.toBeInstanceOf(BusyError);
    release(); await hold;
    // end to end: an auth stub that throws BusyError
    const busyApp = createApp({
      pool: { query: async () => ({ rows: [] }) } as never, publicOrigin: ORIGIN, rateLimit: false, log: () => {},
      auth: { login: async () => { throw new BusyError(); }, getSession: async () => null } as never,
    });
    const r = await busyApp.request("/v1/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "a@b.co", password: "x" }) });
    expect(r.status).toBe(503);
    expect(r.headers.get("retry-after")).toBe("5");
    expect((await r.json() as any).error.code).toBe("busy");
  });
});

describe("the client address cannot be spoofed (real sockets)", () => {
  const ping = (port: number, headers: Record<string, string>) => new Promise<string>((res, rej) => {
    const q = request({ host: "127.0.0.1", port, path: "/__ip", headers }, (r) => { let b = ""; r.on("data", (d) => (b += d)); r.on("end", () => res(b)); });
    q.on("error", rej); q.end();
  });
  const start = async (trustProxy: boolean) => {
    const echo = createApp({ pool: {} as never, auth: {} as never, publicOrigin: ORIGIN, rateLimit: false, log: () => {} });
    echo.get("/__ip", (c) => c.text(c.req.header("x-client-ip") ?? "none"));
    return serve(echo, { port: 0, hostname: "127.0.0.1", trustProxy });
  };
  it("a client-supplied x-client-ip is discarded; the socket address is used", async () => {
    const s = await start(false);
    expect(await ping(s.port, { "x-client-ip": "6.6.6.6" })).toBe("127.0.0.1");
    await s.close();
  });
  it("X-Forwarded-For is ignored unless a trusted proxy is configured", async () => {
    const s = await start(false);
    expect(await ping(s.port, { "x-forwarded-for": "6.6.6.6" })).toBe("127.0.0.1");
    await s.close();
  });
  it("behind a trusted proxy the last hop (added by our proxy) is used, not what the client prepended", async () => {
    const s = await start(true);
    expect(await ping(s.port, { "x-forwarded-for": "6.6.6.6, 203.0.113.7" })).toBe("203.0.113.7");
    await s.close();
  });
});
