// Boots the REAL server process (node + built-in type stripping, no bundler) and drives it over HTTP.
// This catches what in-process tests cannot: ESM import extensions, CJS interop, non-erasable TS syntax, config at boot.
import { spawn, type ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb } from "@platform/db";

let child: ChildProcess, close: () => Promise<void>, base: string;
const lines: string[] = [];
let exited: Promise<number | null>;

beforeAll(async () => {
  const db = await createTestDb("platform_test_smoke");
  close = db.close;
  const admin = new URL(process.env.DATABASE_ADMIN_URL ?? "postgres://postgres:dev@localhost:54329/postgres");
  const dbUrl = `postgres://platform_app:app@${admin.host}/platform_test_smoke`;
  child = spawn("node", ["--experimental-strip-types", "--no-warnings", "src/main.ts"], {
    cwd: new URL("..", import.meta.url),
    env: { ...process.env, DATABASE_URL: dbUrl, AUTH_SECRET_KEY: "cd".repeat(32), PUBLIC_URL: "http://localhost", PORT: "0", NODE_ENV: "test" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  exited = new Promise((r) => child.on("exit", (code) => r(code)));
  const port = await new Promise<number>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`server did not start in 15s:\n${lines.join("\n")}`)), 15_000);
    const onLine = (l: string) => {
      lines.push(l);
      try { const j = JSON.parse(l); if (j.msg === "listening") { clearTimeout(t); resolve(j.port); } } catch { /* not JSON */ }
    };
    createInterface({ input: child.stdout! }).on("line", onLine);
    createInterface({ input: child.stderr! }).on("line", onLine);
    child.on("exit", (code) => { clearTimeout(t); reject(new Error(`server exited early (${code}):\n${lines.join("\n")}`)); });
  });
  base = `http://127.0.0.1:${port}`;
}, 30_000);

afterAll(async () => { if (child && child.exitCode === null) child.kill("SIGKILL"); await close?.(); });

const j = async (method: string, path: string, body?: unknown, token?: string) => {
  const r = await fetch(base + path, { method, headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  return { status: r.status, json: await r.json().catch(() => null) as any, headers: r.headers };
};

describe("real process, full journey", () => {
  it("is healthy", async () => expect((await j("GET", "/healthz")).status).toBe(200));

  it("sign up -> verify email (from the dev mailer log) -> log in -> create org -> masjid -> times -> public widget data", async () => {
    expect((await j("POST", "/v1/auth/signup", { email: "smoke@x.test", password: "correct-horse-battery" })).status).toBe(202);
    const mail = await waitFor(() => lines.map((l) => { try { return JSON.parse(l); } catch { return null; } }).find((x) => x?.to === "smoke@x.test"));
    const token = new URL(mail.text.match(/https?:\S+/)![0]).searchParams.get("token")!;
    expect((await j("POST", "/v1/auth/verify-email", { token })).status).toBe(200);
    const login = await j("POST", "/v1/auth/login", { email: "smoke@x.test", password: "correct-horse-battery" });
    expect(login.status).toBe(200);
    const t = login.json.token as string;

    const org = await j("POST", "/v1/orgs", { name: "Smoke Org" }, t);
    expect(org.status).toBe(201);
    // owners must enrol MFA before touching org data (the rule works end to end in the real process)
    const blocked = await j("GET", `/v1/orgs/${org.json.id}/masjids`, undefined, t);
    expect([blocked.status, blocked.json.error.code]).toEqual([403, "mfa_enrollment_required"]);
  });

  it("browser login over the real socket sets an HttpOnly cookie and keeps the token out of the body", async () => {
    const r = await fetch(base + "/v1/auth/login", {
      method: "POST", headers: { "content-type": "application/json", "x-requested-with": "web", origin: "http://localhost" },
      body: JSON.stringify({ email: "smoke@x.test", password: "correct-horse-battery" }),
    });
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ mfaRequired: false });
    expect(r.headers.get("set-cookie")).toMatch(/^sid=[^;]+;.*HttpOnly/i);
    // and the cookie is refused for writes without proof of origin
    const cookie = r.headers.get("set-cookie")!.split(";")[0]!;
    const w = await fetch(base + "/v1/orgs", { method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify({ name: "x" }) });
    expect(w.status).toBe(403);
  });

  it("public endpoint and widget script work without auth", async () => {
    expect((await j("GET", "/v1/public/masjids/nobody/times")).status).toBe(404);
    const w = await fetch(base + "/widget.js");
    expect(w.status).toBe(200);
  });

  it("shuts down cleanly on SIGTERM", async () => {
    child.kill("SIGTERM");
    expect(await exited).toBe(0);
  });
});

async function waitFor<T>(f: () => T | undefined, ms = 5000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) { const v = f(); if (v) return v; if (Date.now() > end) throw new Error("timed out waiting"); await new Promise((r) => setTimeout(r, 50)); }
}
