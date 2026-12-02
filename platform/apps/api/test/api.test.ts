import { randomBytes } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { base32Decode, createAuth, stepOf, totpCode } from "@platform/auth";
import { createTestDb } from "@platform/db";
import { createApp } from "../src/index.ts";

let admin: pg.Client, pool: pg.Pool, close: () => Promise<void>;
let app: ReturnType<typeof createApp>;
let relaxed: typeof app; // same database and accounts, but two-factor optional
let mails: { to: string; subject: string; text: string }[] = [];
let logs: Record<string, unknown>[] = [];
const PW = "correct-horse-battery";
const ORIGIN = "http://localhost:5173";

type Res = { status: number; json: any; headers: Headers };
async function call(method: string, path: string, o: { token?: string; body?: unknown; raw?: string; headers?: Record<string, string> } = {}): Promise<Res> {
  const noBody = method === "GET" || method === "HEAD";
  const res = await app.request(path, {
    method,
    headers: { ...(o.body !== undefined || o.raw !== undefined ? { "content-type": "application/json" } : {}), ...(o.token ? { authorization: `Bearer ${o.token}` } : {}), ...o.headers },
    body: noBody ? undefined : (o.raw ?? (o.body === undefined ? undefined : JSON.stringify(o.body))),
  });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null, headers: res.headers };
}
const tokenIn = (t: string) => new URL(t.match(/https?:\S+/)![0]).searchParams.get("token")!;

/** Sign up, verify email, log in via the HTTP API; optionally enrol MFA. */
async function signIn(email: string, opts: { mfa?: boolean } = {}) {
  await call("POST", "/v1/auth/signup", { body: { email, password: PW } });
  await call("POST", "/v1/auth/verify-email", { body: { token: tokenIn(mails.at(-1)!.text) } });
  const { json } = await call("POST", "/v1/auth/login", { body: { email, password: PW } });
  const token = json.token as string;
  let secret: Buffer | undefined;
  if (opts.mfa) {
    const e = await call("POST", "/v1/auth/mfa/enroll", { token });
    secret = base32Decode(e.json.secret);
    const r = await call("POST", "/v1/auth/mfa/confirm", { token, body: { code: totpCode(secret, stepOf(Date.now())) } });
    expect(r.status).toBe(200);
  }
  const id = (await admin.query("select id from users where email = $1", [email])).rows[0].id as string;
  return { token, id, secret };
}

const masjidBody = { name: "Test Masjid", slug: "test-masjid", latitude: 40.7128, longitude: -74.006, timeZone: "America/New_York" };

beforeAll(async () => {
  ({ admin, pool, close } = await createTestDb("platform_test_api"));
  const auth = createAuth({
    pool, secretKey: randomBytes(32), baseUrl: "https://app.test", cost: { N: 2 ** 12, r: 8, p: 1 },
    mailer: { send: async (m) => void mails.push(m) },
  });
  app = createApp({ pool, auth, publicOrigin: ORIGIN, mailer: { send: async (m) => void mails.push(m) }, rateLimit: false, log: (l) => void logs.push(l) });
  relaxed = createApp({ pool, auth, publicOrigin: ORIGIN, rateLimit: false, requireMfa: false, log: () => {} });
});
afterAll(() => close());

describe("auth over HTTP", () => {
  it("sign-up -> verify -> login -> me -> logout", async () => {
    expect((await call("POST", "/v1/auth/signup", { body: { email: "flow@x.test", password: PW } })).status).toBe(202);
    const early = await call("POST", "/v1/auth/login", { body: { email: "flow@x.test", password: PW } });
    expect(early.status).toBe(403);
    expect(early.json.error.code).toBe("email_not_verified");
    await call("POST", "/v1/auth/verify-email", { body: { token: tokenIn(mails.at(-1)!.text) } });
    const login = await call("POST", "/v1/auth/login", { body: { email: "flow@x.test", password: PW } });
    expect(login.status).toBe(200);
    expect(login.headers.get("cache-control")).toBe("no-store");
    const me = await call("GET", "/v1/me", { token: login.json.token });
    expect(me.json).toMatchObject({ mfaEnabled: false, emailVerified: true });
    expect((await call("POST", "/v1/auth/logout", { token: login.json.token })).status).toBe(204);
    expect((await call("GET", "/v1/me", { token: login.json.token })).status).toBe(401);
  });
  it("wrong password is 401, repeated failures lock with 429", async () => {
    await signIn("lock@x.test");
    for (let i = 0; i < 5; i++) expect((await call("POST", "/v1/auth/login", { body: { email: "lock@x.test", password: "nope-nope-nope" } })).status).toBe(401);
    const r = await call("POST", "/v1/auth/login", { body: { email: "lock@x.test", password: PW } });
    expect(r.status).toBe(429);
    expect(r.json.error.code).toBe("locked");
  });
  it("password reset over HTTP; forgot never reveals whether the email exists", async () => {
    await signIn("reset@x.test");
    mails = [];
    expect((await call("POST", "/v1/auth/password/forgot", { body: { email: "ghost@x.test" } })).status).toBe(202);
    expect(mails).toHaveLength(0);
    expect((await call("POST", "/v1/auth/password/forgot", { body: { email: "reset@x.test" } })).status).toBe(202);
    const t = tokenIn(mails.at(-1)!.text);
    expect((await call("POST", "/v1/auth/password/reset", { body: { token: t, password: "a-brand-new-password" } })).status).toBe(200);
    expect((await call("POST", "/v1/auth/password/reset", { body: { token: t, password: "a-brand-new-password" } })).status).toBe(400);
    expect((await call("POST", "/v1/auth/login", { body: { email: "reset@x.test", password: PW } })).status).toBe(401);
  });
  it("login with TOTP: session is half-open until the second factor is verified", async () => {
    const u = await signIn("mfa@x.test", { mfa: true });
    const l = await call("POST", "/v1/auth/login", { body: { email: "mfa@x.test", password: PW } });
    expect(l.json.mfaRequired).toBe(true);
    expect((await call("GET", "/v1/orgs", { token: l.json.token })).json.error.code).toBe("mfa_required");
    expect((await call("GET", "/v1/me", { token: l.json.token })).status).toBe(200);
    expect((await call("POST", "/v1/auth/mfa/verify", { token: l.json.token, body: { code: "000000" } })).status).toBe(401);
    const code = totpCode(u.secret!, stepOf(Date.now()) + 1); // next step, so it differs from the enrolment code
    expect((await call("POST", "/v1/auth/mfa/verify", { token: l.json.token, body: { code } })).status).toBe(200);
    expect((await call("GET", "/v1/orgs", { token: l.json.token })).status).toBe(200);
  });
});

describe("browser sessions: HttpOnly cookie + CSRF protection", () => {
  const WEB = { "x-requested-with": "web", origin: ORIGIN };
  const setCookieOf = (r: Res) => r.headers.get("set-cookie") ?? "";
  const cookieOf = (r: Res) => /(?:__Host-)?sid=[^;]+/.exec(setCookieOf(r))![0];
  let cookie: string;

  beforeAll(async () => { await signIn("web@x.test"); });

  it("web login sets an HttpOnly, SameSite=Lax cookie and never puts the token in the body", async () => {
    const r = await call("POST", "/v1/auth/login", { body: { email: "web@x.test", password: PW }, headers: WEB });
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ mfaRequired: false });
    const sc = setCookieOf(r);
    expect(sc).toMatch(/^sid=/);
    expect(sc).toContain("HttpOnly");
    expect(sc).toContain("SameSite=Lax");
    expect(sc).toContain("Path=/");
    expect(sc).toMatch(/Max-Age=\d+/);
    expect(sc).not.toContain("Secure"); // plain-http dev origin
    cookie = cookieOf(r);
  });
  it("over https the cookie is Secure and uses the __Host- prefix (cannot be overridden by sibling subdomains)", async () => {
    const auth2 = createAuth({ pool, secretKey: randomBytes(32), baseUrl: "x", mailer: { send: async () => {} }, cost: { N: 2 ** 12, r: 8, p: 1 } });
    const httpsApp = createApp({ pool, auth: auth2, publicOrigin: "https://app.example.com", rateLimit: false, log: () => {} });
    await auth2.signUp("sec@x.test", PW);
    // mark verified directly so login can succeed without an email round trip
    await admin.query("update credentials set email_verified_at = now() where user_id = (select id from users where email = 'sec@x.test')");
    const res = await httpsApp.request("/v1/auth/login", {
      method: "POST", headers: { "content-type": "application/json", "x-requested-with": "web", origin: "https://app.example.com" },
      body: JSON.stringify({ email: "sec@x.test", password: PW }),
    });
    const sc = res.headers.get("set-cookie")!;
    expect(sc).toMatch(/^__Host-sid=/);
    expect(sc).toContain("Secure");
    expect(sc).toContain("HttpOnly");
    expect(sc).not.toMatch(/Domain=/i);
  });
  it("the cookie authenticates reads without any extra header", async () => {
    expect((await call("GET", "/v1/me", { headers: { cookie } })).json.emailVerified).toBe(true);
  });
  it("cookie writes without the custom header are refused (classic CSRF form post)", async () => {
    const r = await call("POST", "/v1/orgs", { body: { name: "X" }, headers: { cookie } });
    expect([r.status, r.json.error.code]).toEqual([403, "csrf"]);
  });
  it("cookie writes from another site's Origin are refused even with the header", async () => {
    const r = await call("POST", "/v1/orgs", { body: { name: "X" }, headers: { cookie, "x-requested-with": "web", origin: "https://evil.example" } });
    expect([r.status, r.json.error.code]).toEqual([403, "csrf"]);
  });
  it("cookie writes from our own page succeed", async () => {
    expect((await call("POST", "/v1/orgs", { body: { name: "Cookie Org" }, headers: { cookie, ...WEB } })).status).toBe(201);
  });
  it("web login itself requires our origin (no cross-site login)", async () => {
    const r = await call("POST", "/v1/auth/login", { body: { email: "web@x.test", password: PW }, headers: { "x-requested-with": "web", origin: "https://evil.example" } });
    expect([r.status, r.json.error.code]).toEqual([403, "csrf"]);
  });
  it("bearer clients are unaffected: no CSRF header needed, token still returned", async () => {
    const r = await call("POST", "/v1/auth/login", { body: { email: "web@x.test", password: PW } });
    expect(typeof r.json.token).toBe("string");
    expect(setCookieOf(r)).toBe("");
    expect((await call("POST", "/v1/orgs", { token: r.json.token, body: { name: "Bearer Org" } })).status).toBe(201);
  });
  it("a bearer header wins over a cookie (an invalid bearer is not rescued by a valid cookie)", async () => {
    expect((await call("GET", "/v1/me", { token: "garbage", headers: { cookie } })).status).toBe(401);
  });
  it("a garbage cookie is just unauthenticated", async () => {
    expect((await call("GET", "/v1/me", { headers: { cookie: "sid=garbage" } })).status).toBe(401);
  });
  it("logout clears the cookie and kills the session server-side", async () => {
    const r = await call("POST", "/v1/auth/logout", { headers: { cookie, ...WEB } });
    expect(r.status).toBe(204);
    expect(setCookieOf(r)).toMatch(/sid=;|Max-Age=0/);
    expect((await call("GET", "/v1/me", { headers: { cookie } })).status).toBe(401);
  });
});

describe("every protected route rejects anonymous and garbage tokens", () => {
  const id = "11111111-1111-1111-1111-111111111111";
  const routes: [string, string][] = [
    ["GET", "/v1/me"], ["GET", "/v1/orgs"], ["POST", "/v1/orgs"], ["GET", `/v1/orgs/${id}/members`], ["POST", `/v1/orgs/${id}/members`],
    ["POST", `/v1/orgs/${id}/masjids`], ["GET", `/v1/orgs/${id}/masjids`], ["GET", `/v1/masjids/${id}`], ["PATCH", `/v1/masjids/${id}`],
    ["PUT", `/v1/masjids/${id}/times`], ["GET", `/v1/masjids/${id}/times`], ["POST", "/v1/auth/logout"], ["POST", "/v1/auth/password/change"],
    ["POST", "/v1/auth/mfa/enroll"], ["POST", "/v1/auth/mfa/confirm"], ["POST", "/v1/auth/mfa/verify"],
  ];
  for (const [m, p] of routes) {
    it(`${m} ${p}`, async () => {
      expect((await call(m, p, { body: {} })).status).toBe(401);
      expect((await call(m, p, { body: {}, token: "garbage" })).status).toBe(401);
    });
  }
});

describe("masjid lifecycle, end to end", () => {
  let owner: Awaited<ReturnType<typeof signIn>>, orgId: string, masjidId: string;
  beforeAll(async () => {
    owner = await signIn("owner@x.test", { mfa: true });
    orgId = (await call("POST", "/v1/orgs", { token: owner.token, body: { name: "Test Org" } })).json.id;
  });

  it("creates a masjid, applies defaults, lists and reads it", async () => {
    const r = await call("POST", `/v1/orgs/${orgId}/masjids`, { token: owner.token, body: masjidBody });
    expect(r.status).toBe(201);
    masjidId = r.json.id;
    expect((await call("GET", `/v1/masjids/${masjidId}`, { token: owner.token })).json).toMatchObject({ method: "NorthAmerica", asr: "standard", slug: "test-masjid" });
    expect((await call("GET", `/v1/orgs/${orgId}/masjids`, { token: owner.token })).json.masjids).toHaveLength(1);
  });
  it("org list tells the UI the caller's role and permissions", async () => {
    const orgs = (await call("GET", "/v1/orgs", { token: owner.token })).json.orgs;
    expect(orgs[0]).toMatchObject({ name: "Test Org", role: "owner" });
    expect(orgs[0].permissions).toContain("masjid.times.write");
    expect(orgs[0].mfaRequired).toBe(true);
  });
  it("duplicate slug -> 409", async () => {
    expect((await call("POST", `/v1/orgs/${orgId}/masjids`, { token: owner.token, body: masjidBody })).status).toBe(409);
  });
  it("sets times; member view and public widget agree and use the masjid's own times", async () => {
    expect((await call("PUT", `/v1/masjids/${masjidId}/times`, { token: owner.token, body: { fajr: { adhan: "05:30", iqamah: "05:50" }, isha: { iqamah: "20:30" } } })).status).toBe(200);
    const member = await call("GET", `/v1/masjids/${masjidId}/times?date=2026-01-15`, { token: owner.token });
    expect(member.json.times.fajr).toEqual({ adhan: "05:30", iqamah: "05:50", source: "admin" });
    expect(member.json.times.dhuhr.source).toBe("calculated");
    const pub = await call("GET", "/v1/public/masjids/test-masjid/times?date=2026-01-15");
    expect(pub.status).toBe(200);
    expect(pub.json.times).toEqual(member.json.times);
    expect(pub.headers.get("access-control-allow-origin")).toBe("*");
    expect(pub.headers.get("cache-control")).toContain("max-age=60");
    expect(Object.keys(pub.json).sort()).toEqual(["date", "masjid", "timeZone", "times"]);
  });
  it("iqamah rules: set 'minutes after the adhan', see it computed and flagged, replace it with a fixed time", async () => {
    expect((await call("PUT", `/v1/masjids/${masjidId}/times`, { token: owner.token, body: { maghrib: { iqamahAfter: 5 }, isha: { iqamahAfter: 15 } } })).status).toBe(200);
    const v = (await call("GET", `/v1/masjids/${masjidId}/times?date=2026-01-15`, { token: owner.token })).json.times;
    expect(v.maghrib.iqamahAfter).toBe(5);
    expect(v.isha.iqamahAfter).toBe(15);
    const pub = (await call("GET", "/v1/public/masjids/test-masjid/times?date=2026-01-15")).json.times;
    expect(pub.maghrib).toEqual(v.maghrib);
    expect((await call("PUT", `/v1/masjids/${masjidId}/times`, { token: owner.token, body: { maghrib: { iqamah: "17:30" } } })).status).toBe(200);
    const after = (await call("GET", `/v1/masjids/${masjidId}/times?date=2026-01-15`, { token: owner.token })).json.times.maghrib;
    expect(after.iqamah).toBe("17:30");
    expect(after).not.toHaveProperty("iqamahAfter");
    await call("PUT", `/v1/masjids/${masjidId}/times`, { token: owner.token, body: { maghrib: { iqamah: null }, isha: { iqamahAfter: null } } });
  });
  it("iqamah rule validation: both kinds, sunrise, bounds, type", async () => {
    const bad = async (b: unknown, needle: string) => {
      const r = await call("PUT", `/v1/masjids/${masjidId}/times`, { token: owner.token, body: b });
      expect(r.status, JSON.stringify(b)).toBe(400);
      expect(JSON.stringify(r.json.error.details)).toContain(needle);
    };
    await bad({ asr: { iqamah: "15:30", iqamahAfter: 5 } }, "either iqamah or iqamahAfter");
    await bad({ sunrise: { iqamahAfter: 5 } }, "sunrise has no iqamah");
    await bad({ asr: { iqamahAfter: 181 } }, "asr.iqamahAfter"); await bad({ asr: { iqamahAfter: -1 } }, "asr.iqamahAfter");
    await bad({ asr: { iqamahAfter: 5.5 } }, "whole number"); await bad({ asr: { iqamahAfter: "5" } }, "asr.iqamahAfter");
  });
  it("patch updates fields; empty patch and unknown fields are rejected", async () => {
    expect((await call("PATCH", `/v1/masjids/${masjidId}`, { token: owner.token, body: { asr: "hanafi" } })).status).toBe(200);
    expect((await call("GET", `/v1/masjids/${masjidId}`, { token: owner.token })).json.asr).toBe("hanafi");
    expect((await call("PATCH", `/v1/masjids/${masjidId}`, { token: owner.token, body: {} })).status).toBe(400);
    expect((await call("PATCH", `/v1/masjids/${masjidId}`, { token: owner.token, body: { slug: "hijack" } })).status).toBe(400);
    expect((await call("PATCH", `/v1/masjids/${masjidId}`, { token: owner.token, body: { orgId: "x" } })).status).toBe(400);
  });
  it("public endpoint: unknown slug 404, invalid date 400, no auth needed", async () => {
    expect((await call("GET", "/v1/public/masjids/nope/times")).status).toBe(404);
    expect((await call("GET", "/v1/public/masjids/Bad_Slug!/times")).status).toBe(404);
    expect((await call("GET", "/v1/public/masjids/test-masjid/times?date=2026-02-30")).status).toBe(400);
    expect((await call("GET", "/v1/public/masjids/test-masjid/times")).status).toBe(200);
  });

  describe("roles", () => {
    const people: Record<string, Awaited<ReturnType<typeof signIn>>> = {};
    beforeAll(async () => {
      for (const r of ["admin", "finance", "content", "volunteer"]) {
        people[r] = await signIn(`${r}@x.test`, { mfa: r === "admin" || r === "finance" });
        expect((await call("POST", `/v1/orgs/${orgId}/members`, { token: owner.token, body: { email: `${r}@x.test`, role: r } })).status).toBe(201);
      }
    });
    it("volunteer reads but cannot write anything", async () => {
      const t = people.volunteer!.token;
      expect((await call("GET", `/v1/masjids/${masjidId}/times`, { token: t })).status).toBe(200);
      expect((await call("PUT", `/v1/masjids/${masjidId}/times`, { token: t, body: { fajr: { adhan: "05:00" } } })).status).toBe(403);
      expect((await call("PATCH", `/v1/masjids/${masjidId}`, { token: t, body: { name: "x" } })).status).toBe(403);
      expect((await call("POST", `/v1/orgs/${orgId}/members`, { token: t, body: { email: "a@b.co", role: "admin" } })).status).toBe(403);
      expect((await call("GET", `/v1/orgs/${orgId}/members`, { token: t })).status).toBe(403);
    });
    it("content edits times (no MFA needed) but not the masjid profile", async () => {
      const t = people.content!.token;
      expect((await call("PUT", `/v1/masjids/${masjidId}/times`, { token: t, body: { dhuhr: { adhan: "12:15" } } })).status).toBe(200);
      expect((await call("PATCH", `/v1/masjids/${masjidId}`, { token: t, body: { name: "x" } })).status).toBe(403);
    });
    it("admin can manage members but cannot make owners; owner can", async () => {
      await signIn("future-owner@x.test");
      const body = { email: "future-owner@x.test", role: "owner" };
      expect((await call("POST", `/v1/orgs/${orgId}/members`, { token: people.admin!.token, body })).status).toBe(403);
      expect((await call("POST", `/v1/orgs/${orgId}/members`, { token: owner.token, body })).status).toBe(201);
      expect((await call("GET", `/v1/orgs/${orgId}/members`, { token: people.admin!.token })).json.members.length).toBeGreaterThanOrEqual(6);
    });
    it("changing and removing members: roles are enforced, the last owner is protected, access ends on removal", async () => {
      const tgt = await signIn("mm-target@x.test");
      await call("POST", `/v1/orgs/${orgId}/members`, { token: owner.token, body: { email: "mm-target@x.test", role: "volunteer" } });
      const targetId = tgt.id;
      expect((await call("PATCH", `/v1/orgs/${orgId}/members/${targetId}`, { token: owner.token, body: { role: "content" } })).status).toBe(200);
      expect((await call("GET", `/v1/orgs/${orgId}/members`, { token: owner.token })).json.members.find((m: any) => m.userId === targetId).role).toBe("content");
      expect((await call("PATCH", `/v1/orgs/${orgId}/members/${targetId}`, { token: owner.token, body: { role: "emperor" } })).status).toBe(400);
      expect((await call("PATCH", `/v1/orgs/${orgId}/members/not-a-uuid`, { token: owner.token, body: { role: "admin" } })).status).toBe(400);
      expect((await call("PATCH", `/v1/orgs/${orgId}/members/22222222-2222-2222-2222-222222222222`, { token: owner.token, body: { role: "admin" } })).status).toBe(404);
      expect((await call("PATCH", `/v1/orgs/${orgId}/members/${owner.id}`, { token: tgt.token, body: { role: "volunteer" } })).status).toBe(403);
      expect((await call("PATCH", `/v1/orgs/${orgId}/members/${owner.id}`, { token: people.admin!.token, body: { role: "volunteer" } })).status).toBe(403);
      const soloOrg = (await call("POST", "/v1/orgs", { token: owner.token, body: { name: "Solo" } })).json.id;
      for (const r of [await call("PATCH", `/v1/orgs/${soloOrg}/members/${owner.id}`, { token: owner.token, body: { role: "admin" } }), await call("DELETE", `/v1/orgs/${soloOrg}/members/${owner.id}`, { token: owner.token })]) {
        expect([r.status, r.json.error.code]).toEqual([409, "last_owner"]);
      }
      expect((await call("DELETE", `/v1/orgs/${orgId}/members/${targetId}`, { token: owner.token })).status).toBe(204);
      expect((await call("GET", `/v1/orgs/${orgId}/masjids`, { token: tgt.token })).status).toBe(404);
      expect((await call("DELETE", `/v1/orgs/${orgId}/members/${targetId}`, { token: owner.token })).status).toBe(404);
    });
    it("rejects unknown role and unknown user", async () => {
      expect((await call("POST", `/v1/orgs/${orgId}/members`, { token: owner.token, body: { email: "a@b.co", role: "root" } })).status).toBe(400);
      expect((await call("POST", `/v1/orgs/${orgId}/members`, { token: owner.token, body: { email: "nobody@x.test", role: "content" } })).status).toBe(404);
    });
  });

  describe("special prayers", () => {
    const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
    it("owner sets events; the public and member views show those covering the date", async () => {
      const events = [{ kind: "taraweeh", title: "Taraweeh", startsOn: day(0), endsOn: day(20), time: "20:45" }, { kind: "eid_fitr", title: "Eid prayer", startsOn: day(21), endsOn: day(21), time: "08:30", note: "Bring a mat" }];
      expect((await call("PUT", `/v1/masjids/${masjidId}/special`, { token: owner.token, body: { events } })).status).toBe(200);
      expect((await call("GET", `/v1/masjids/${masjidId}/special`, { token: owner.token })).json.events).toHaveLength(2);
      const pub = (await call("GET", `/v1/public/masjids/test-masjid/times?date=${day(21)}`)).json;
      expect(pub.special).toEqual([{ kind: "eid_fitr", title: "Eid prayer", time: "08:30", note: "Bring a mat" }]);
      expect((await call("GET", `/v1/masjids/${masjidId}/times?date=${day(21)}`, { token: owner.token })).json.special).toEqual(pub.special);
      expect((await call("GET", `/v1/public/masjids/test-masjid/times?date=${day(40)}`)).json).not.toHaveProperty("special");
    });
    it("validation: kind, title, dates, order, 45-day limit, time, count, unknown fields", async () => {
      const ok = { kind: "other", title: "x", startsOn: day(1), endsOn: day(1), time: "10:00" };
      const bad = async (events: unknown, needle: string) => {
        const r = await call("PUT", `/v1/masjids/${masjidId}/special`, { token: owner.token, body: { events } });
        expect(r.status, JSON.stringify(events).slice(0, 80)).toBe(400);
        expect(JSON.stringify(r.json.error.details)).toContain(needle);
      };
      await bad("x", "events"); await bad([{ ...ok, kind: "party" }], "kind"); await bad([{ ...ok, title: "" }], "title"); await bad([{ ...ok, time: "9:00" }], "time");
      await bad([{ ...ok, startsOn: "2027-02-30" }], "startsOn"); await bad([{ ...ok, startsOn: "tomorrow" }], "startsOn"); await bad([{ ...ok, endsOn: day(0), startsOn: day(1) }], "before startsOn");
      await bad([{ ...ok, startsOn: day(0), endsOn: day(60) }], "45 days"); await bad(Array.from({ length: 31 }, () => ok), "at most 30"); await bad([{ ...ok, rank: 1 }], "rank");
      await bad([{ ...ok, note: "x".repeat(201) }], "note");
    });
    it("content editors may set them; volunteers cannot; outsiders get 404", async () => {
      const c1 = await signIn("sp-content@x.test"), v1 = await signIn("sp-vol@x.test");
      await call("POST", `/v1/orgs/${orgId}/members`, { token: owner.token, body: { email: "sp-content@x.test", role: "content" } });
      await call("POST", `/v1/orgs/${orgId}/members`, { token: owner.token, body: { email: "sp-vol@x.test", role: "volunteer" } });
      expect((await call("PUT", `/v1/masjids/${masjidId}/special`, { token: c1.token, body: { events: [] } })).status).toBe(200);
      expect((await call("PUT", `/v1/masjids/${masjidId}/special`, { token: v1.token, body: { events: [] } })).status).toBe(403);
      expect((await call("GET", `/v1/masjids/${masjidId}/special`, { token: v1.token })).status).toBe(200);
      const out = await signIn("sp-out@x.test");
      expect((await call("PUT", `/v1/masjids/${masjidId}/special`, { token: out.token, body: { events: [] } })).status).toBe(404);
    });
  });

  describe("membership", () => {
    const M = () => `/v1/orgs/${orgId}/membership`;
    const iso = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
    let fin: Awaited<ReturnType<typeof signIn>>, adm: Awaited<ReturnType<typeof signIn>>, content: Awaited<ReturnType<typeof signIn>>, catId: string, famId: string;

    beforeAll(async () => {
      fin = await signIn("mem-fin@x.test", { mfa: true }); adm = await signIn("mem-adm@x.test", { mfa: true }); content = await signIn("mem-content@x.test");
      for (const [e, role] of [["mem-fin@x.test", "finance"], ["mem-adm@x.test", "admin"], ["mem-content@x.test", "content"]]) await call("POST", `/v1/orgs/${orgId}/members`, { token: owner.token, body: { email: e, role } });
    });

    it("an admin creates and edits categories; defaults apply; names are unique", async () => {
      const r = await call("POST", `${M()}/categories`, { token: adm.token, body: { name: "Individual", kind: "individual", feeCents: 5000 } });
      expect(r.status).toBe(201); catId = r.json.id;
      famId = (await call("POST", `${M()}/categories`, { token: adm.token, body: { name: "Family", kind: "family", feeCents: 10000, period: "year" } })).json.id;
      const list = (await call("GET", `${M()}/categories`, { token: fin.token })).json.categories;
      expect(list.find((c: any) => c.id === catId)).toMatchObject({ currency: "USD", period: "year", active: true, feeCents: 5000 });
      expect((await call("POST", `${M()}/categories`, { token: adm.token, body: { name: "Family", kind: "family", feeCents: 1 } })).status).toBe(409);
      expect((await call("PATCH", `${M()}/categories/${famId}`, { token: adm.token, body: { feeCents: 12000 } })).status).toBe(200);
      expect((await call("PATCH", `${M()}/categories/${famId}`, { token: adm.token, body: {} })).status).toBe(400);
    });
    it("personal data is closed to content editors, and finance cannot write", async () => {
      expect((await call("GET", `${M()}/members`, { token: content.token })).status).toBe(403);
      expect((await call("GET", `${M()}/categories`, { token: content.token })).status).toBe(403);
      expect((await call("GET", `${M()}/export.csv`, { token: content.token })).status).toBe(403);
      expect((await call("POST", `${M()}/members`, { token: fin.token, body: { categoryId: catId, fullName: "x" } })).status).toBe(403);
      expect((await call("POST", `${M()}/categories`, { token: fin.token, body: { name: "x", kind: "group", feeCents: 0 } })).status).toBe(403);
      expect((await call("GET", `${M()}/members`, { token: fin.token })).status).toBe(200);
    });
    it("full lifecycle: public application -> pending -> approve -> pay -> renew -> cancel", async () => {
      expect((await call("POST", "/v1/public/masjids/test-masjid/membership/signup", { body: { categoryId: catId, fullName: "Sara Malik", email: "sara@x.test", householdSize: 2 } })).status).toBe(202);
      const pending = (await call("GET", `${M()}/members?status=pending`, { token: adm.token })).json.members;
      expect(pending).toHaveLength(1);
      expect(pending[0]).toMatchObject({ fullName: "Sara Malik", status: "pending", source: "online", householdSize: 2 });
      const id = pending[0].id;
      expect((await call("POST", `${M()}/members/${id}/renew`, { token: adm.token, body: { renewsOn: iso(365) } })).status).toBe(409); // approve first
      expect((await call("POST", `${M()}/members/${id}/approve`, { token: adm.token, body: { renewsOn: iso(365) } })).status).toBe(200);
      expect((await call("POST", `${M()}/members/${id}/approve`, { token: adm.token, body: {} })).json.error.code).toBe("invalid_state");
      expect((await call("POST", `${M()}/members/${id}/payments`, { token: fin.token, body: { amountCents: 5000, method: "cash", reference: "receipt 1" } })).status).toBe(201);
      expect((await call("POST", `${M()}/members/${id}/payments`, { token: fin.token, body: { amountCents: -500, method: "other" } })).status).toBe(201);
      const m = (await call("GET", `${M()}/members?q=sara`, { token: fin.token })).json.members[0];
      expect([m.status, m.paidCents, m.renewsOn]).toEqual(["active", 4500, iso(365)]);
      expect((await call("GET", `${M()}/members/${id}/payments`, { token: fin.token })).json.payments).toHaveLength(2);
      expect((await call("POST", `${M()}/members/${id}/renew`, { token: adm.token, body: { renewsOn: iso(-5) } })).status).toBe(400);
      expect((await call("POST", `${M()}/members/${id}/renew`, { token: adm.token, body: { renewsOn: iso(700) } })).status).toBe(200);
      expect((await call("POST", `${M()}/members/${id}/cancel`, { token: adm.token })).status).toBe(200);
      expect((await call("GET", `${M()}/members?status=cancelled`, { token: adm.token })).json.members).toHaveLength(1);
    });
    it("finance can record payments but not approve; admins can approve but the finance-only path stays closed to content", async () => {
      const id = (await call("POST", `${M()}/members`, { token: adm.token, body: { categoryId: famId, fullName: "Yusuf Demir", email: "y@x.test", renewsOn: iso(20) } })).json.id;
      expect((await call("POST", `${M()}/members/${id}/cancel`, { token: fin.token })).status).toBe(403);
      expect((await call("POST", `${M()}/members/${id}/payments`, { token: content.token, body: { amountCents: 100, method: "cash" } })).status).toBe(403);
      expect((await call("GET", `${M()}/members?expiring=30`, { token: fin.token })).json.members.map((x: any) => x.fullName)).toContain("Yusuf Demir");
    });
    it("validation: ids, enums, money, dates, lengths, unknown fields, filters", async () => {
      const bad = async (m: string, path: string, b: unknown, needle?: string) => {
        const r = await call(m, `${M()}${path}`, { token: adm.token, body: b });
        expect(r.status, `${m} ${path} ${JSON.stringify(b)}`).toBe(400);
        if (needle) expect(JSON.stringify(r.json.error.details)).toContain(needle);
      };
      await bad("POST", "/categories", { name: "", kind: "individual", feeCents: 1 }, "name");
      await bad("POST", "/categories", { name: "x", kind: "club", feeCents: 1 }, "kind");
      await bad("POST", "/categories", { name: "x", kind: "group", feeCents: -5 }, "feeCents");
      await bad("POST", "/categories", { name: "x", kind: "group", feeCents: 1.5 }, "feeCents");
      await bad("POST", "/categories", { name: "x", kind: "group", feeCents: 1, currency: "usd" }, "currency");
      await bad("POST", "/members", { categoryId: "nope", fullName: "x" }, "categoryId");
      await bad("POST", "/members", { categoryId: catId, fullName: "x", email: "bad" }, "email");
      await bad("POST", "/members", { categoryId: catId, fullName: "x", householdSize: 0 }, "householdSize");
      await bad("POST", "/members", { categoryId: catId, fullName: "x", renewsOn: "2027-02-30" }, "renewsOn");
      await bad("POST", "/members", { categoryId: catId, fullName: "x", status: "active" }, "status"); // status cannot be set directly
      await bad("PATCH", "/members/22222222-2222-2222-2222-222222222222", {}, "at least one");
      await bad("PATCH", "/members/22222222-2222-2222-2222-222222222222", { status: "active" }, "status");
      await bad("POST", "/members/22222222-2222-2222-2222-222222222222/payments", { amountCents: 0, method: "cash" }, "zero");
      await bad("POST", "/members/22222222-2222-2222-2222-222222222222/payments", { amountCents: 5, method: "bitcoin" }, "method");
      await bad("POST", "/members/22222222-2222-2222-2222-222222222222/payments", { amountCents: 5, method: "cash", paidOn: "soon" }, "paidOn");
      expect((await call("GET", `${M()}/members?status=banned`, { token: adm.token })).status).toBe(400);
      expect((await call("GET", `${M()}/members?expiring=0`, { token: adm.token })).status).toBe(400);
      expect((await call("GET", `${M()}/members/not-a-uuid/payments`, { token: adm.token })).status).toBe(400);
      expect((await call("POST", `${M()}/members/22222222-2222-2222-2222-222222222222/payments`, { token: adm.token, body: { amountCents: 5, method: "cash" } })).status).toBe(404);
    });
    it("CSV export: right headers, personal data present, formulas neutralised, and the export is audited", async () => {
      await call("POST", `${M()}/members`, { token: adm.token, body: { categoryId: catId, fullName: "=HYPERLINK(\"http://evil\")", email: "csv@x.test" } });
      const res = await app.request(`${M()}/export.csv`, { headers: { authorization: `Bearer ${fin.token}` } });
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("text/csv");
      expect(res.headers.get("content-disposition")).toContain("attachment");
      expect(res.headers.get("cache-control")).toBe("no-store");
      const csv = await res.text();
      expect(csv.split("\r\n")[0]).toContain("Name,Email");
      expect(csv).toContain("Sara Malik");
      expect(csv).toContain("\"'=HYPERLINK");
      expect((await admin.query("select count(*)::int n from audit_log where org_id = $1 and action = 'member.export'", [orgId])).rows[0].n).toBeGreaterThanOrEqual(1);
    });
    it("other organisations see none of it (404), whatever their role", async () => {
      const eve = await signIn("mem-eve@x.test", { mfa: true });
      await call("POST", "/v1/orgs", { token: eve.token, body: { name: "Eve Org 2" } });
      for (const [m, p] of [["GET", "/members"], ["GET", "/categories"], ["GET", "/export.csv"]] as const) expect((await call(m, `${M()}${p}`, { token: eve.token })).status, p).toBe(404);
    });

    describe("public sign-up", () => {
      const url = "/v1/public/masjids/test-masjid/membership";
      it("lists active categories with no internal fields, cacheable", async () => {
        await call("PATCH", `${M()}/categories/${famId}`, { token: adm.token, body: { active: false } });
        const r = await call("GET", url);
        expect(r.status).toBe(200);
        expect(r.json.categories.map((c: any) => c.name)).toEqual(["Individual"]);
        expect(Object.keys(r.json.categories[0]).sort()).toEqual(["currency", "feeCents", "id", "kind", "name", "period"]);
        expect(r.headers.get("cache-control")).toContain("max-age=60");
        await call("PATCH", `${M()}/categories/${famId}`, { token: adm.token, body: { active: true } });
      });
      it("a duplicate application answers the same and stores one record", async () => {
        const body = { categoryId: catId, fullName: "Dup Person", email: "dup@x.test" };
        expect((await call("POST", `${url}/signup`, { body })).status).toBe(202);
        expect((await call("POST", `${url}/signup`, { body })).status).toBe(202);
        expect((await call("GET", `${M()}/members?q=dup@x.test`, { token: adm.token })).json.members).toHaveLength(1);
      });
      it("the hidden bot-trap field makes the request look successful but stores nothing", async () => {
        const r = await call("POST", `${url}/signup`, { body: { categoryId: catId, fullName: "Spam Bot", email: "bot@x.test", website: "http://spam.example" } });
        expect(r.status).toBe(202);
        expect((await call("GET", `${M()}/members?q=Spam Bot`, { token: adm.token })).json.members).toEqual([]);
      });
      it("validation, unknown masjid or category, and bad slugs", async () => {
        const post = (b: unknown, slug = "test-masjid") => call("POST", `/v1/public/masjids/${slug}/membership/signup`, { body: b });
        expect((await post({ categoryId: catId })).status).toBe(400);
        expect((await post({ categoryId: catId, fullName: "x", email: "bad" })).status).toBe(400);
        expect((await post({ categoryId: catId, fullName: "x", rank: 1 })).status).toBe(400);
        expect((await post({ categoryId: "22222222-2222-2222-2222-222222222222", fullName: "x" })).status).toBe(404);
        expect((await post({ categoryId: catId, fullName: "x" }, "nope")).status).toBe(404);
        expect((await post({ categoryId: catId, fullName: "x" }, "Bad_Slug!")).status).toBe(404);
        expect((await call("GET", "/v1/public/masjids/nope/membership")).status).toBe(404);
      });
      it("a public applicant cannot set their own status or see anyone else's data", async () => {
        const r = await call("POST", `${url}/signup`, { body: { categoryId: catId, fullName: "Cheater", status: "active" } });
        expect(r.status).toBe(400);
        expect((await call("GET", `${M()}/members`)).status).toBe(401);
      });
    });
  });

  describe("donations", () => {
    const D = () => `/v1/orgs/${orgId}/donations`;
    let fin: Awaited<ReturnType<typeof signIn>>, adm: Awaited<ReturnType<typeof signIn>>, content: Awaited<ReturnType<typeof signIn>>, camp: string;
    const year = new Date().getUTCFullYear();

    beforeAll(async () => {
      fin = await signIn("don-fin@x.test", { mfa: true }); adm = await signIn("don-adm@x.test", { mfa: true }); content = await signIn("don-content@x.test");
      for (const [e, role] of [["don-fin@x.test", "finance"], ["don-adm@x.test", "admin"], ["don-content@x.test", "content"]]) await call("POST", `/v1/orgs/${orgId}/members`, { token: owner.token, body: { email: e, role } });
    });

    it("an admin creates campaigns; finance can read them but not create; content sees nothing", async () => {
      const r = await call("POST", `${D()}/campaigns`, { token: adm.token, body: { name: "Masjid roof", goalCents: 500000, fund: "construction" } });
      expect(r.status).toBe(201); camp = r.json.id;
      expect((await call("GET", `${D()}/campaigns`, { token: fin.token })).json.campaigns[0]).toMatchObject({ name: "Masjid roof", goalCents: 500000, fund: "construction", raisedCents: 0 });
      expect((await call("POST", `${D()}/campaigns`, { token: fin.token, body: { name: "x" } })).status).toBe(403);
      expect((await call("GET", `${D()}/campaigns`, { token: content.token })).status).toBe(403);
      expect((await call("POST", `${D()}/campaigns`, { token: adm.token, body: { name: "Masjid roof" } })).status).toBe(409);
      expect((await call("PATCH", `${D()}/campaigns/${camp}`, { token: adm.token, body: { goalCents: null } })).status).toBe(200);
      expect((await call("PATCH", `${D()}/campaigns/${camp}`, { token: adm.token, body: { goalCents: 500000 } })).status).toBe(200);
    });
    it("finance records gifts with sequential receipts; refunds are negative; the campaign total follows", async () => {
      const a = await call("POST", D(), { token: fin.token, body: { amountCents: 10000, method: "cash", donorName: "Aisha Khan", donorEmail: "Aisha@x.test", campaignId: camp, donatedOn: `${year}-02-01` } });
      expect(a.status).toBe(201);
      expect(a.json.receiptNo).toMatch(new RegExp(`^${year}-\\d{6}$`));
      const b = await call("POST", D(), { token: adm.token, body: { amountCents: -2500, method: "bank", donorEmail: "aisha@x.test", campaignId: camp, donatedOn: `${year}-02-02`, note: "partial refund" } });
      expect(Number(b.json.receiptNo.split("-")[1])).toBe(Number(a.json.receiptNo.split("-")[1]) + 1);
      const camps = (await call("GET", `${D()}/campaigns`, { token: fin.token })).json.campaigns;
      expect(camps.find((c: any) => c.id === camp)).toMatchObject({ raisedCents: 7500, donations: 2 });
      const list = (await call("GET", `${D()}?campaign=${camp}`, { token: fin.token })).json.donations;
      expect(list.map((d: any) => d.amountCents).sort()).toEqual([-2500, 10000]);
      expect(list[0].donorEmail).toBe("aisha@x.test");
    });
    it("content editors cannot read or record; outsiders get 404", async () => {
      expect((await call("GET", D(), { token: content.token })).status).toBe(403);
      expect((await call("POST", D(), { token: content.token, body: { amountCents: 100, method: "cash" } })).status).toBe(403);
      const eve = await signIn("don-eve@x.test", { mfa: true });
      await call("POST", "/v1/orgs", { token: eve.token, body: { name: "Eve Org 3" } });
      for (const [m, p] of [["GET", ""], ["GET", "/campaigns"], ["GET", "/summary"], ["GET", "/export.csv"], ["GET", "/statements.csv"]] as const) expect((await call(m, `${D()}${p}`, { token: eve.token })).status, p).toBe(404);
    });
    it("validation: amounts, methods, dates, emails, ids, filters", async () => {
      const bad = async (b: unknown, needle: string) => {
        const r = await call("POST", D(), { token: fin.token, body: b });
        expect(r.status, JSON.stringify(b)).toBe(400);
        expect(JSON.stringify(r.json.error.details)).toContain(needle);
      };
      await bad({ amountCents: 0, method: "cash" }, "zero"); await bad({ amountCents: 1.5, method: "cash" }, "amountCents"); await bad({ amountCents: "5", method: "cash" }, "amountCents");
      await bad({ amountCents: 5_000_000_000, method: "cash" }, "amountCents"); await bad({ amountCents: 5, method: "bitcoin" }, "method"); await bad({ amountCents: 5 }, "method");
      await bad({ amountCents: 5, method: "cash", donatedOn: "2026-13-01" }, "donatedOn"); await bad({ amountCents: 5, method: "cash", donorEmail: "bad" }, "donorEmail");
      await bad({ amountCents: 5, method: "cash", fund: "slush" }, "fund"); await bad({ amountCents: 5, method: "cash", campaignId: "x" }, "campaignId");
      await bad({ amountCents: 5, method: "cash", note: "x".repeat(501) }, "note"); await bad({ amountCents: 5, method: "cash", receiptNo: "forged" }, "receiptNo"); // receipt numbers cannot be supplied
      expect((await call("POST", D(), { token: fin.token, body: { amountCents: 5, method: "cash", campaignId: "22222222-2222-2222-2222-222222222222" } })).status).toBe(404);
      for (const q of ["?fund=slush", "?campaign=nope", "?year=1999", "?year=abc"]) expect((await call("GET", `${D()}${q}`, { token: fin.token })).status, q).toBe(400);
    });
    it("the summary adds gifts and subtracts refunds for the year", async () => {
      const s = (await call("GET", `${D()}/summary?year=${year}`, { token: fin.token })).json;
      expect(s).toMatchObject({ year, totalCents: 7500, gifts: 2, donors: 1 });
      expect(s.byFund).toEqual([{ fund: "construction", totalCents: 7500, gifts: 2 }]);
    });
    it("exports: donations and year-end statements are CSV, no-store, formula-safe, and audited", async () => {
      await call("POST", D(), { token: fin.token, body: { amountCents: 100, method: "cash", donorName: "=cmd|' /C calc'!A1", donorEmail: "evil@x.test", donatedOn: `${year}-03-01` } });
      const don = await app.request(`${D()}/export.csv?year=${year}`, { headers: { authorization: `Bearer ${fin.token}` } });
      expect([don.status, don.headers.get("content-type"), don.headers.get("cache-control")]).toEqual([200, "text/csv; charset=utf-8", "no-store"]);
      const csv = await don.text();
      expect(csv.split("\r\n")[0]).toContain("Receipt,Date,Amount");
      expect(csv).toContain("'=cmd|");
      const st = await (await app.request(`${D()}/statements.csv?year=${year}`, { headers: { authorization: `Bearer ${fin.token}` } })).text();
      expect(st).toContain("aisha@x.test,75.00,2,");
      expect((await admin.query("select count(*)::int n from audit_log where org_id = $1 and action = 'donation.export'", [orgId])).rows[0].n).toBeGreaterThanOrEqual(2);
      expect((await call("GET", `${D()}/export.csv`, { token: content.token })).status).toBe(403);
    });
    it("public progress shows totals only, with caching, and no donor data", async () => {
      const r = await call("GET", "/v1/public/masjids/test-masjid/campaigns");
      expect(r.status).toBe(200);
      expect(r.json.campaigns[0]).toEqual({ id: camp, name: "Masjid roof", goalCents: 500000, raisedCents: 7500, percent: 1, endsOn: null });
      expect(JSON.stringify(r.json)).not.toMatch(/aisha|@|note|receipt/i);
      expect(r.headers.get("cache-control")).toContain("max-age=30");
      expect((await call("GET", "/v1/public/masjids/nope/campaigns")).status).toBe(404);
      expect((await call("GET", "/v1/public/masjids/Bad_Slug!/campaigns")).status).toBe(404);
    });
  });

  describe("Jumu'ah slots", () => {
    const FRI = "2026-11-20", THU = "2026-11-19";
    it("owner sets slots; the public and member views show them on Fridays only", async () => {
      expect((await call("PUT", `/v1/masjids/${masjidId}/jumuah`, { token: owner.token, body: { slots: [{ khutbah: "13:30", iqamah: "13:50", khateeb: "Imam Yusuf", language: "English" }, { khutbah: "12:15" }] } })).status).toBe(200);
      const got = await call("GET", `/v1/masjids/${masjidId}/jumuah`, { token: owner.token });
      expect(got.json.slots.map((s: any) => s.khutbah)).toEqual(["12:15", "13:30"]);
      const fri = (await call("GET", `/v1/public/masjids/test-masjid/times?date=${FRI}`)).json;
      expect(fri.jumuah).toEqual([{ khutbah: "12:15" }, { khutbah: "13:30", iqamah: "13:50", khateeb: "Imam Yusuf", language: "English" }]);
      expect((await call("GET", `/v1/masjids/${masjidId}/times?date=${FRI}`, { token: owner.token })).json.jumuah).toEqual(fri.jumuah);
      expect((await call("GET", `/v1/public/masjids/test-masjid/times?date=${THU}`)).json).not.toHaveProperty("jumuah");
    });
    it("validation: shape, times, duplicates, ordering, limits, unknown fields", async () => {
      const bad = async (b: unknown, needle: string) => {
        const r = await call("PUT", `/v1/masjids/${masjidId}/jumuah`, { token: owner.token, body: b });
        expect(r.status, JSON.stringify(b)).toBe(400);
        expect(JSON.stringify(r.json.error.details)).toContain(needle);
      };
      await bad({}, "slots"); await bad({ slots: "x" }, "slots"); await bad({ slots: [{}] }, "khutbah"); await bad({ slots: [{ khutbah: "1:30" }] }, "khutbah");
      await bad({ slots: [{ khutbah: "13:00", iqamah: "12:00" }] }, "after the khutbah"); await bad({ slots: [{ khutbah: "13:00" }, { khutbah: "13:00" }] }, "different");
      await bad({ slots: Array.from({ length: 6 }, (_, i) => ({ khutbah: `1${i}:00` })) }, "at most 5"); await bad({ slots: [{ khutbah: "13:00", rank: 1 }] }, "rank");
      await bad({ slots: [{ khutbah: "13:00", khateeb: "x".repeat(101) }] }, "khateeb");
    });
    it("content editors can set them; volunteers cannot; outsiders get 404", async () => {
      const c1 = await signIn("jum-content@x.test"), v1 = await signIn("jum-vol@x.test");
      await call("POST", `/v1/orgs/${orgId}/members`, { token: owner.token, body: { email: "jum-content@x.test", role: "content" } });
      await call("POST", `/v1/orgs/${orgId}/members`, { token: owner.token, body: { email: "jum-vol@x.test", role: "volunteer" } });
      expect((await call("PUT", `/v1/masjids/${masjidId}/jumuah`, { token: c1.token, body: { slots: [{ khutbah: "13:00" }] } })).status).toBe(200);
      expect((await call("PUT", `/v1/masjids/${masjidId}/jumuah`, { token: v1.token, body: { slots: [] } })).status).toBe(403);
      expect((await call("GET", `/v1/masjids/${masjidId}/jumuah`, { token: v1.token })).status).toBe(200);
      const out = await signIn("jum-out@x.test");
      expect((await call("PUT", `/v1/masjids/${masjidId}/jumuah`, { token: out.token, body: { slots: [] } })).status).toBe(404);
    });
    it("an empty list clears them", async () => {
      expect((await call("PUT", `/v1/masjids/${masjidId}/jumuah`, { token: owner.token, body: { slots: [] } })).status).toBe(200);
      expect((await call("GET", `/v1/public/masjids/test-masjid/times?date=${FRI}`)).json).not.toHaveProperty("jumuah");
    });
  });

  describe("announcements", () => {
    const future = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();
    it("owner posts; the public endpoint serves it (urgent first) with caching headers and CORS", async () => {
      expect((await call("POST", `/v1/masjids/${masjidId}/announcements`, { token: owner.token, body: { title: "Janazah", priority: "urgent" } })).status).toBe(201);
      expect((await call("POST", `/v1/masjids/${masjidId}/announcements`, { token: owner.token, body: { title: "Dinner Friday", body: "Bring a dish", endsAt: future(48) } })).status).toBe(201);
      const pub = await call("GET", "/v1/public/masjids/test-masjid/announcements");
      expect(pub.status).toBe(200);
      expect(pub.json.announcements.map((a: any) => a.title)).toEqual(["Janazah", "Dinner Friday"]);
      expect(pub.headers.get("access-control-allow-origin")).toBe("*");
      expect(pub.headers.get("cache-control")).toContain("max-age=30");
    });
    it("members see the full list; content can post; volunteers and outsiders cannot", async () => {
      const content = await signIn("ann-content@x.test");
      const vol = await signIn("ann-vol@x.test");
      for (const [u, role] of [[content, "content"], [vol, "volunteer"]] as const) await call("POST", `/v1/orgs/${orgId}/members`, { token: owner.token, body: { email: u === content ? "ann-content@x.test" : "ann-vol@x.test", role } });
      expect((await call("POST", `/v1/masjids/${masjidId}/announcements`, { token: content.token, body: { title: "By content" } })).status).toBe(201);
      expect((await call("GET", `/v1/masjids/${masjidId}/announcements`, { token: vol.token })).json.announcements.length).toBeGreaterThanOrEqual(3);
      expect((await call("POST", `/v1/masjids/${masjidId}/announcements`, { token: vol.token, body: { title: "nope" } })).status).toBe(403);
      const stranger = await signIn("ann-stranger@x.test", { mfa: true });
      await call("POST", "/v1/orgs", { token: stranger.token, body: { name: "Other" } });
      expect((await call("GET", `/v1/masjids/${masjidId}/announcements`, { token: stranger.token })).status).toBe(404);
      expect((await call("POST", `/v1/masjids/${masjidId}/announcements`, { token: stranger.token, body: { title: "nope" } })).status).toBe(404);
    });
    it("validation: title, priority, end time in the past, unknown fields", async () => {
      const bad = async (b: unknown, needle: string) => {
        const r = await call("POST", `/v1/masjids/${masjidId}/announcements`, { token: owner.token, body: b });
        expect(r.status, JSON.stringify(b)).toBe(400);
        expect(JSON.stringify(r.json.error.details)).toContain(needle);
      };
      await bad({}, "title"); await bad({ title: "" }, "title"); await bad({ title: "x".repeat(121) }, "title");
      await bad({ title: "x", priority: "loud" }, "priority"); await bad({ title: "x", endsAt: "tomorrow" }, "endsAt");
      await bad({ title: "x", endsAt: "2000-01-01T00:00:00Z" }, "future"); await bad({ title: "x", masjidId: "y" }, "masjidId");
    });
    it("delete: owner can, then it disappears from the public endpoint; unknown id is 404", async () => {
      const list = (await call("GET", `/v1/masjids/${masjidId}/announcements`, { token: owner.token })).json.announcements;
      const dinner = list.find((a: any) => a.title === "Dinner Friday").id;
      expect((await call("DELETE", `/v1/masjids/${masjidId}/announcements/${dinner}`, { token: owner.token })).status).toBe(204);
      const pub = (await call("GET", "/v1/public/masjids/test-masjid/announcements")).json.announcements.map((a: any) => a.title);
      expect(pub).not.toContain("Dinner Friday");
      expect((await call("DELETE", `/v1/masjids/${masjidId}/announcements/${dinner}`, { token: owner.token })).status).toBe(404);
      expect((await call("DELETE", `/v1/masjids/${masjidId}/announcements/not-a-uuid`, { token: owner.token })).status).toBe(400);
    });
    it("unknown or malformed slugs are 404", async () => {
      expect((await call("GET", "/v1/public/masjids/nope/announcements")).status).toBe(404);
      expect((await call("GET", "/v1/public/masjids/Bad_Slug!/announcements")).status).toBe(404);
    });
  });

  describe("MFA is mandatory for owner, admin and finance", () => {
    it("an owner without a second factor is blocked from org routes until they enrol", async () => {
      const lone = await signIn("nomfa-owner@x.test");
      const org = (await call("POST", "/v1/orgs", { token: lone.token, body: { name: "Lone" } })).json.id; // creating is allowed
      const r = await call("GET", `/v1/orgs/${org}/masjids`, { token: lone.token });
      expect(r.status).toBe(403);
      expect(r.json.error.code).toBe("mfa_enrollment_required");
      const e = await call("POST", "/v1/auth/mfa/enroll", { token: lone.token });
      await call("POST", "/v1/auth/mfa/confirm", { token: lone.token, body: { code: totpCode(base32Decode(e.json.secret), stepOf(Date.now())) } });
      expect((await call("GET", `/v1/orgs/${org}/masjids`, { token: lone.token })).status).toBe(200);
    });
  });

  describe("requireMfa: false makes two-factor optional (private trials)", () => {
    it("an owner without a second factor can use the organisation, and the org list no longer says two-factor is required", async () => {
      const lone = await signIn("optional-mfa-owner@x.test");
      const org = (await call("POST", "/v1/orgs", { token: lone.token, body: { name: "Optional" } })).json.id;
      const get = async (path: string) => { const r = await relaxed.request(path, { headers: { authorization: `Bearer ${lone.token}` } }); return { status: r.status, json: await r.json() }; };
      expect((await get(`/v1/orgs/${org}/masjids`)).status).toBe(200);
      expect((await get(`/v1/orgs/${org}/members`)).status).toBe(200);
      expect((await get("/v1/orgs")).json.orgs.find((o: any) => o.id === org).mfaRequired).toBe(false);
      // the default app still refuses the very same session
      expect((await call("GET", `/v1/orgs/${org}/masjids`, { token: lone.token })).json.error.code).toBe("mfa_enrollment_required");
      expect((await call("GET", "/v1/orgs", { token: lone.token })).json.orgs.find((o: any) => o.id === org).mfaRequired).toBe(true);
    });
  });

  describe("tenant isolation over HTTP", () => {
    let eve: Awaited<ReturnType<typeof signIn>>;
    beforeAll(async () => { eve = await signIn("eve@x.test", { mfa: true }); await call("POST", "/v1/orgs", { token: eve.token, body: { name: "Eve Org" } }); });
    it("another tenant gets 404 (not 403) for every resource, so existence is not leaked", async () => {
      const t = eve.token;
      for (const [m, p, b] of [
        ["GET", `/v1/orgs/${orgId}/masjids`], ["GET", `/v1/orgs/${orgId}/members`], ["GET", `/v1/masjids/${masjidId}`],
        ["GET", `/v1/masjids/${masjidId}/times`], ["PATCH", `/v1/masjids/${masjidId}`, { name: "pwn" }],
        ["PUT", `/v1/masjids/${masjidId}/times`, { fajr: { adhan: "01:00" } }], ["POST", `/v1/orgs/${orgId}/masjids`, { ...masjidBody, slug: "evil" }],
      ] as [string, string, unknown?][]) {
        const r = await call(m, p, { token: t, body: b });
        expect(r.status, `${m} ${p}`).toBe(404);
      }
      expect((await call("GET", "/v1/orgs", { token: t })).json.orgs.map((o: any) => o.name)).toEqual(["Eve Org"]);
      expect((await call("GET", `/v1/masjids/${masjidId}/times?date=2026-01-15`)).status).toBe(401);
    });
    it("nothing was changed by the attempts", async () => {
      const m = (await call("GET", `/v1/masjids/${masjidId}`, { token: owner.token })).json;
      expect(m.name).toBe("Test Masjid");
      expect((await call("GET", `/v1/masjids/${masjidId}/times?date=2026-01-15`, { token: owner.token })).json.times.fajr.adhan).toBe("05:30");
    });
  });
});

describe("validation and hygiene", () => {
  let t: string, org: string;
  beforeAll(async () => {
    const u = await signIn("val@x.test", { mfa: true }); t = u.token;
    org = (await call("POST", "/v1/orgs", { token: t, body: { name: "Val" } })).json.id;
  });
  const bad = (name: string, body: unknown, needle: string) =>
    it(name, async () => {
      const r = await call("POST", `/v1/orgs/${org}/masjids`, { token: t, body });
      expect(r.status).toBe(400);
      expect(r.json.error.code).toBe("validation_failed");
      expect(JSON.stringify(r.json.error.details)).toContain(needle);
    });
  bad("latitude out of range", { ...masjidBody, slug: "a1", latitude: 91 }, "latitude");
  bad("longitude as a string", { ...masjidBody, slug: "a2", longitude: "1" }, "longitude");
  bad("bad time zone", { ...masjidBody, slug: "a3", timeZone: "Mars/Base" }, "timeZone");
  bad("bad slug", { ...masjidBody, slug: "Not A Slug" }, "slug");
  bad("bad method", { ...masjidBody, slug: "a4", method: "Whatever" }, "method");
  bad("unknown field is rejected, not ignored", { ...masjidBody, slug: "a5", orgId: "x" }, "orgId");
  bad("missing name", { ...masjidBody, slug: "a6", name: undefined }, "name");
  bad("name too long", { ...masjidBody, slug: "a7", name: "x".repeat(201) }, "name");
  bad("array body", [], "JSON object");

  it("malformed JSON -> 400 invalid_json", async () => {
    const r = await call("POST", "/v1/orgs", { token: t, raw: "{nope" });
    expect([r.status, r.json.error.code]).toEqual([400, "invalid_json"]);
  });
  it("oversized body -> 413", async () => {
    const r = await call("POST", "/v1/orgs", { token: t, body: { name: "x".repeat(200_000) } });
    expect(r.status).toBe(413);
  });
  it("bad times payloads are rejected with the field path", async () => {
    const m = (await call("POST", `/v1/orgs/${org}/masjids`, { token: t, body: { ...masjidBody, slug: "val-m" } })).json.id;
    for (const [body, needle] of [
      [{ fajr: { adhan: "5:30" } }, "fajr.adhan"], [{ nope: { adhan: "05:30" } }, "unknown prayer"],
      [{ fajr: { adhan: "05:30", extra: 1 } }, "extra"], [{}, "at least one"], [{ sunrise: { iqamah: "07:00" } }, null],
    ] as [unknown, string | null][]) {
      const r = await call("PUT", `/v1/masjids/${m}/times`, { token: t, body });
      expect(r.status, JSON.stringify(body)).toBe(400);
      if (needle) expect(JSON.stringify(r.json.error.details)).toContain(needle);
    }
  });
  it("non-uuid ids are 400, unknown uuids are 404", async () => {
    expect((await call("GET", "/v1/masjids/not-a-uuid", { token: t })).status).toBe(400);
    expect((await call("GET", "/v1/masjids/22222222-2222-2222-2222-222222222222", { token: t })).status).toBe(404);
  });
  it("unknown routes return JSON 404", async () => {
    const r = await call("GET", "/v1/nope");
    expect([r.status, r.json.error.code]).toEqual([404, "not_found"]);
  });
  it("every response carries a request id and nosniff", async () => {
    const r = await call("GET", "/v1/nope");
    expect(r.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/);
    expect(r.headers.get("x-content-type-options")).toBe("nosniff");
  });
  it("unexpected errors return a generic 500 with a request id and log the detail server-side", async () => {
    logs = [];
    const broken = new pg.Pool({ connectionString: "postgres://nobody:x@127.0.0.1:1/none" }); // unreachable
    const auth2 = createAuth({ pool: broken, secretKey: randomBytes(32), baseUrl: "x", mailer: { send: async () => {} } });
    const app2 = createApp({ pool: broken, auth: auth2, publicOrigin: ORIGIN, rateLimit: false, log: (l) => void logs.push(l) });
    const res = await app2.request("/v1/public/masjids/test-masjid/times");
    const j = await res.json() as any;
    expect(res.status).toBe(500);
    expect(j.error.code).toBe("internal");
    expect(JSON.stringify(j)).not.toMatch(/ECONNREFUSED|postgres|nobody|127\.0\.0\.1/);
    expect(logs[0]).toMatchObject({ level: "error" });
    await broken.end();
  });
});

describe("email invitations", () => {
  let owner: Awaited<ReturnType<typeof signIn>>, orgId: string, base: string;
  const invite = (email: string, role = "volunteer", token = owner.token) => call("POST", `/v1/orgs/${orgId}/invites`, { token, body: { email, role } });
  const lastToken = () => tokenIn(mails.at(-1)!.text);
  beforeAll(async () => {
    owner = await signIn("inv-owner@x.test", { mfa: true });
    orgId = (await call("POST", "/v1/orgs", { token: owner.token, body: { name: "Invite Masjid" } })).json.id;
    base = `/v1/orgs/${orgId}`;
  });

  it("invite -> email with a link -> invitee signs up with that address -> accepts -> is a member with the invited role", async () => {
    const before = mails.length;
    const r = await invite("Newcomer@X.test", "content");
    expect(r.status).toBe(201);
    expect(r.json.emailed).toBe(true);
    expect(JSON.stringify(r.json)).not.toMatch(/token/i); // the token only travels by email
    expect(mails).toHaveLength(before + 1);
    const m = mails.at(-1)!;
    expect(m.to.toLowerCase()).toBe("newcomer@x.test");
    expect(m.subject).toContain("Invite Masjid");
    expect(m.text).toContain("http://localhost:5173/accept-invite?token=");
    const token = lastToken();
    const who = await signIn("newcomer@x.test");
    const ok = await call("POST", "/v1/invites/accept", { token: who.token, body: { token } });
    expect(ok.status).toBe(200);
    expect(ok.json.orgId).toBe(orgId);
    expect((await call("GET", "/v1/orgs", { token: who.token })).json.orgs.find((o: { id: string }) => o.id === orgId).role).toBe("content");
    // single use
    expect((await call("POST", "/v1/invites/accept", { token: who.token, body: { token } })).status).toBe(404);
    expect((await call("GET", `${base}/invites`, { token: owner.token })).json.invites.map((i: { email: string }) => i.email)).not.toContain("newcomer@x.test");
  });

  it("only the invited address can use the link; a stranger gets the same 404 as a bad token", async () => {
    await invite("target@x.test", "volunteer");
    const token = lastToken();
    const stranger = await signIn("stranger@x.test");
    const bad = await call("POST", "/v1/invites/accept", { token: stranger.token, body: { token: "nope" } });
    const wrong = await call("POST", "/v1/invites/accept", { token: stranger.token, body: { token } });
    expect(wrong.status).toBe(404);
    expect(wrong.json).toEqual(bad.json);
    expect((await call("GET", "/v1/orgs", { token: stranger.token })).json.orgs).toEqual([]);
    expect((await call("POST", "/v1/invites/accept", { body: { token } })).status).toBe(401);
  });

  it("the token is stored only as a hash", async () => {
    await invite("hashed@x.test");
    const token = lastToken();
    const rows = (await admin.query("select token_hash from org_invites where email = 'hashed@x.test'")).rows;
    expect(rows[0].token_hash).not.toContain(token);
    expect(rows[0].token_hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("re-inviting replaces the open invitation: the old link stops working, the new one works", async () => {
    await invite("twice@x.test", "volunteer");
    const first = lastToken();
    await invite("twice@x.test", "finance");
    const second = lastToken();
    const u = await signIn("twice@x.test");
    expect((await call("POST", "/v1/invites/accept", { token: u.token, body: { token: first } })).status).toBe(404);
    expect((await call("POST", "/v1/invites/accept", { token: u.token, body: { token: second } })).status).toBe(200);
    expect((await call("GET", "/v1/orgs", { token: u.token })).json.orgs[0].role).toBe("finance");
  });

  it("an expired invitation cannot be accepted", async () => {
    await invite("late@x.test");
    const token = lastToken();
    await admin.query("update org_invites set expires_at = now() - interval '1 second' where email = 'late@x.test'");
    const u = await signIn("late@x.test");
    expect((await call("POST", "/v1/invites/accept", { token: u.token, body: { token } })).status).toBe(404);
    expect((await call("GET", `${base}/invites`, { token: owner.token })).json.invites.map((i: { email: string }) => i.email)).not.toContain("late@x.test");
  });

  it("an existing member keeps their role (an invitation never downgrades or upgrades them)", async () => {
    const u = await signIn("already@x.test");
    await admin.query("insert into memberships (org_id,user_id,role) values ($1,$2,'admin')", [orgId, u.id]);
    await invite("already@x.test", "volunteer");
    expect((await call("POST", "/v1/invites/accept", { token: u.token, body: { token: lastToken() } })).status).toBe(200);
    expect((await call("GET", "/v1/orgs", { token: u.token })).json.orgs[0].role).toBe("admin");
  });

  it("revoking removes it: list is empty of it and the link dies; revoking twice is 404", async () => {
    const r = await invite("revoked@x.test");
    const token = lastToken();
    expect((await call("GET", `${base}/invites`, { token: owner.token })).json.invites.map((i: { email: string }) => i.email)).toContain("revoked@x.test");
    expect((await call("DELETE", `${base}/invites/${r.json.id}`, { token: owner.token })).status).toBe(204);
    expect((await call("DELETE", `${base}/invites/${r.json.id}`, { token: owner.token })).status).toBe(404);
    const u = await signIn("revoked@x.test");
    expect((await call("POST", "/v1/invites/accept", { token: u.token, body: { token } })).status).toBe(404);
  });

  it("who may invite: admins can invite non-owners; only owners invite or revoke owner invitations; others are refused", async () => {
    const adminU = await signIn("inv-admin@x.test", { mfa: true });
    await admin.query("insert into memberships (org_id,user_id,role) values ($1,$2,'admin')", [orgId, adminU.id]);
    expect((await invite("a1@x.test", "admin", adminU.token)).status).toBe(201);
    expect((await invite("a2@x.test", "owner", adminU.token)).status).toBe(403);
    const ownerInv = await invite("o1@x.test", "owner");
    expect(ownerInv.status).toBe(201);
    expect((await call("DELETE", `${base}/invites/${ownerInv.json.id}`, { token: adminU.token })).status).toBe(403);
    const vol = await signIn("inv-vol@x.test");
    await admin.query("insert into memberships (org_id,user_id,role) values ($1,$2,'volunteer')", [orgId, vol.id]);
    expect((await invite("a3@x.test", "volunteer", vol.token)).status).toBe(403);
    expect((await call("GET", `${base}/invites`, { token: vol.token })).status).toBe(403);
    const outsider = await signIn("inv-out@x.test");
    expect((await invite("a4@x.test", "volunteer", outsider.token)).status).toBe(404);
  });

  it("an unverified account cannot redeem an invitation for its address", async () => {
    await invite("unv@x.test");
    const token = lastToken();
    const u = await signIn("unv@x.test");
    await admin.query("update credentials set email_verified_at = null where user_id = $1", [u.id]);
    expect((await call("POST", "/v1/invites/accept", { token: u.token, body: { token } })).status).toBe(404);
  });

  it("a failing mail relay still records the invitation and says it was not emailed", async () => {
    const auth = createAuth({ pool, secretKey: randomBytes(32), baseUrl: "x", mailer: { send: async () => {} }, cost: { N: 2 ** 12, r: 8, p: 1 } });
    const broken = createApp({ pool, auth, publicOrigin: ORIGIN, mailer: { send: async () => { throw new Error("relay down"); } }, rateLimit: false, log: (l) => void logs.push(l) });
    const r = await broken.request(`${base}/invites`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${owner.token}` }, body: JSON.stringify({ email: "nomail@x.test", role: "volunteer" }) });
    expect(r.status).toBe(201);
    expect((await r.json()).emailed).toBe(false);
    expect(logs.some((l) => l.msg === "invitation email failed")).toBe(true);
  });

  it("at most 50 open invitations per organisation", async () => {
    await admin.query("insert into org_invites (org_id,email,role,token_hash,invited_by,expires_at) select $1, 'bulk'||g||'@x.test', 'volunteer', 'h'||g, $2, now()+interval '1 day' from generate_series(1,60) g", [orgId, owner.id]);
    const r = await invite("onetoomany@x.test");
    expect(r.status).toBe(429);
    expect(r.json.error.code).toBe("too_many_invites");
    await admin.query("delete from org_invites where email like 'bulk%'");
  });

  it("validates input and never lets staff of another organisation see the list", async () => {
    expect((await invite("not-an-email")).status).toBe(400);
    expect((await invite("a@b.co", "superuser")).status).toBe(400);
    expect((await call("POST", `${base}/invites`, { token: owner.token, body: { email: "a@b.co", role: "admin", extra: 1 } })).status).toBe(400);
    const other = await signIn("inv-other-owner@x.test", { mfa: true });
    const otherOrg = (await call("POST", "/v1/orgs", { token: other.token, body: { name: "Other" } })).json.id;
    expect((await call("GET", `${base}/invites`, { token: other.token })).status).toBe(404);
    expect((await call("GET", `/v1/orgs/${otherOrg}/invites`, { token: other.token })).json.invites).toEqual([]);
  });
});
