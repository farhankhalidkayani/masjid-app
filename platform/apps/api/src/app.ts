import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import type { Pool } from "pg";
import { pgEventStore, processWebhook, type PaymentProvider } from "@platform/payments";
import { consoleMailer, pickLocale, renderEmail, type Mailer } from "@platform/messaging";
import { AuthError, BusyError, type createAuth, type Session } from "@platform/auth";
import {
  addPayment, recordOnlineDonation, recordOnlineRefund, approveMember, cancelMember, createAnnouncement, createCampaign, DONATION_METHODS, donationsCsv, donorStatements, FUNDS, listCampaigns, listDonations, publicCampaigns, recordDonation, recordDonationExport, statementsCsv, summarize, updateCampaign, createCategory, createMasjid, createMemberRecord, deleteAnnouncement, listCategories, listMemberRecords, listPayments, membersCsv, publicCategories, publicSignup, recordExport, renewMember, updateCategory, updateMemberRecord, getMasjid, listAnnouncements, listJumuah, listMasjids, listSpecial, setJumuah, setSpecial, SPECIAL_KINDS, NotFoundError, publicAnnouncements, publicTimes, setTimes, timesFor, updateMasjid, METHODS,
} from "@platform/masjid-domain";
import { acceptInvite, addMember, can, inviteMember, listInvites, revokeInvite, createOrg, permissionsFor, listMembers, listMyOrgs, mfaRequired, removeMember, roleIn, ROLES, setMemberRole, type Permission, type Role } from "@platform/org";
import { createReportPeriod, getCard, listCards, listComments, listReportPeriods, portalReportCards, publishReportPeriod, setReportComment, acceptPortalInvite, invitePortalGuardian, portalChildren, portalCharge, portalOverview, revokePortalAccess, createAssessment, deleteAssessment, getGradebook, gradeSummary, gradesCsv, gradesExportRows, listAssessments, recordGradesExport, setGrades, APPLICATION_STATUSES, enrollApplication, listApplications, publicAdmissions, setApplicationStatus, setSchoolAdmissions, submitApplication, assignTeacher, chargesCsv, CHARGE_STATUSES, createCharges, createPayLink, FEE_METHODS, listCharges, publicCharge, recordFeeExport, recordOnlineChargePayment, recordOnlineChargeRefund, recordPayment, voidCharge, claimAbsenceNotices, releaseAbsenceNotices, setSchoolNotify, importStudents, addGuardian, attendanceCsv, attendanceSummary, ATTENDANCE_STATUSES, createClass, createSchool, createStudent, enrolStudent, getClass, getStudent, listClasses, listSchools, listStudents, recordSchoolExport, removeGuardian, removeTeacher, roster, SchoolNotFoundError, setAttendance, STUDENT_STATUSES, unenrolStudent, updateClass, updateStudent } from "@platform/school-domain";
import { sendFeeReminders } from "./reminders.ts";
import { createStaticHandler } from "./static.ts";
import { createLimiter } from "./ratelimit.ts";
import { arrayOf, bool, calendarDate, currency, email, hhmm, int, nullable, isoDateTime, nonEmpty, num, object, oneOf, optional, slug, str, timesBody, timeZone, uuid, ValidationError } from "./validate.ts";

export class HttpError extends Error {
  readonly status: 400 | 401 | 403 | 404 | 409 | 429 | 502 | 503;
  readonly code: string;
  constructor(status: 400 | 401 | 403 | 404 | 409 | 429 | 502 | 503, code: string, message = code) { super(message); this.status = status; this.code = code; }
}

type Env = { Variables: { session: Session; token: string; viaCookie: boolean; rid: string } };
export interface Deps {
  pool: Pool; auth: ReturnType<typeof createAuth>;
  /** Origin of the web app (e.g. https://app.example.com): cookies are Secure when https, and cookie-authenticated writes must come from it. */
  publicOrigin: string;
  /** Directory of the built web app (vite build output). When set, the API also serves the app, with an index.html fallback for client routes. */
  webDist?: string;
  /** Sends invitation emails. Defaults to printing them (development). */
  mailer?: Mailer;
  /** Online donations. Without it the donate and webhook routes answer as if they did not exist. */
  payments?: { provider: PaymentProvider; currency: string };
  /** `false` disables limiting (tests). Otherwise override any of the default per-IP limits. */
  rateLimit?: false | Partial<Record<LimitName, { windowMs: number; max: number }>>;
  /** Owner, admin and finance must have two-factor on before they can use their organisation (default true). false makes it opt-in: private trials only. */
  requireMfa?: boolean;
  log?: (line: Record<string, unknown>) => void;
}
type LimitName = "auth" | "verify" | "public" | "api" | "signup";
const DEFAULT_LIMITS: Record<LimitName, { windowMs: number; max: number }> = {
  auth: { windowMs: 60_000, max: 10 },    // login, sign-up, password reset, MFA code: the guessing targets
  verify: { windowMs: 60_000, max: 20 },
  signup: { windowMs: 60_000, max: 10 },  // public membership applications
  public: { windowMs: 60_000, max: 120 }, // widgets and signage; they are CDN-cacheable
  api: { windowMs: 60_000, max: 600 },
};
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const COOKIE_MAX_AGE = 30 * 24 * 3600; // ponytail: mirrors auth's default session TTL; the server-side expiry is authoritative

const AUTH_STATUS: Record<string, 400 | 401 | 403 | 409 | 429> = {
  invalid_credentials: 401, locked: 429, email_not_verified: 403, invalid_token: 400, invalid_session: 401,
  weak_password: 400, invalid_email: 400, mfa_invalid: 401, mfa_state: 409,
};

const parseId = (c: Context, name = "id") => {
  const bad: string[] = [];
  const v = uuid(c.req.param(name), name, (m) => bad.push(m));
  if (bad.length) throw new ValidationError(bad);
  return v;
};
const body = async <T>(c: Context, parse: (x: unknown) => T): Promise<T> => {
  let json: unknown;
  try { json = await c.req.json(); } catch { throw new HttpError(400, "invalid_json", "request body must be valid JSON"); }
  return parse(json);
};

const asset = (f: string) => readFileSync(join(import.meta.dirname, "..", "public", f), "utf8");
const WIDGET_JS = asset("widget.js"), DISPLAY_JS = asset("display.js"), DISPLAY_SW = asset("display-sw.js"), DISPLAY_HTML = asset("display.html");
const DISPLAY_CSP = "default-src 'self'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

export function createApp({ pool, auth, publicOrigin, mailer = consoleMailer, payments, webDist, rateLimit, requireMfa = true, log = (l) => console.log(JSON.stringify(l)) }: Deps) {
  const app = new Hono<Env>();
  const limiters = rateLimit === false ? null : Object.fromEntries(
    (Object.entries({ ...DEFAULT_LIMITS, ...rateLimit }) as [LimitName, { windowMs: number; max: number }][]).map(([k, v]) => [k, createLimiter(v)]),
  ) as Record<LimitName, ReturnType<typeof createLimiter>>;
  /** Per client address (set by the server adapter, never by the client). */
  const limit = (name: LimitName) => async (c: Context, next: () => Promise<void>) => {
    if (limiters) {
      const r = limiters[name].take(`${name}:${c.req.header("x-client-ip") ?? "unknown"}`);
      if (!r.ok) { c.header("retry-after", String(r.retryAfterSecs)); throw new HttpError(429, "rate_limited", "too many requests"); }
    }
    await next();
  };
  const secure = publicOrigin.startsWith("https://");
  const cookieOpts = { httpOnly: true, secure, sameSite: "Lax", path: "/", ...(secure ? { prefix: "host" as const } : {}) } as const;
  const isWeb = (c: Context) => c.req.header("x-requested-with") === "web";
  /** Browsers attach cookies automatically, so a cookie session needs proof the request came from our own page:
   *  a custom header (cross-site pages cannot send it without a CORS preflight, which we never grant) and a matching Origin. */
  const assertSameOrigin = (c: Context) => {
    const origin = c.req.header("origin");
    if (!isWeb(c) || (origin !== undefined && origin !== publicOrigin)) throw new HttpError(403, "csrf", "cross-site request refused");
  };

  app.use("*", async (c, next) => {
    const rid = randomUUID();
    c.set("rid", rid);
    c.header("x-request-id", rid);
    c.header("x-content-type-options", "nosniff");
    await next();
  });
  app.use("*", bodyLimit({ maxSize: 100 * 1024, onError: (c) => c.json({ error: { code: "payload_too_large", message: "body too large" } }, 413) }));

  app.use("/v1/*", async (c, next) => (c.req.path.startsWith("/v1/public/") ? next() : limit("api")(c, next)));

  /** Requires a valid session; `mfa: "pending-ok"` lets a half-signed-in session reach the MFA endpoints. */
  const authed = (opts: { pendingMfaOk?: boolean } = {}) => async (c: Context<Env>, next: () => Promise<void>) => {
    const h = c.req.header("authorization") ?? "";
    const bearer = h.startsWith("Bearer ") ? h.slice(7).trim() : "";
    const cookie = bearer ? "" : getCookie(c, "sid", secure ? "host" : undefined) ?? "";
    const token = bearer || cookie;
    if (cookie && !SAFE_METHODS.has(c.req.method)) assertSameOrigin(c);
    const s = await auth.getSession(token);
    if (!s) throw new HttpError(401, "unauthenticated", "sign in required");
    if (s.mfaEnabled && !s.mfaVerified && !opts.pendingMfaOk) throw new HttpError(401, "mfa_required", "second factor required");
    c.set("session", s); c.set("token", token); c.set("viaCookie", !!cookie);
    c.header("cache-control", "no-store");
    await next();
  };

  /** Role check + MFA rule for roles that move money or manage access. Unknown/no access answers 404, not 403. */
  async function authorize(c: Context<Env>, orgId: string, perm: Permission): Promise<Role> {
    const s = c.get("session");
    const role = await roleIn(pool, s.userId, orgId);
    if (!role) throw new HttpError(404, "not_found");
    if (!can(role, perm)) throw new HttpError(403, "forbidden", "your role cannot do this");
    if (requireMfa && mfaRequired(role) && !s.mfaEnabled) throw new HttpError(403, "mfa_enrollment_required", "set up two-factor authentication first");
    return role;
  }
  /** Masjid routes are addressed by masjid id; resolve its org (RLS hides other tenants) before authorising. */
  async function authorizeMasjid(c: Context<Env>, perm: Permission) {
    const id = parseId(c);
    const m = await getMasjid(pool, c.get("session").userId, id);
    await authorize(c, m.orgId, perm);
    return m;
  }

  app.get("/healthz", async (c) => {
    try { await pool.query("select 1"); return c.json({ ok: true }); }
    catch { return c.json({ ok: false }, 503); }
  });
  // ponytail: served by the API; move to a CDN when widget traffic matters.
  app.get("/widget.js", (c) => c.body(WIDGET_JS, 200, {
    "content-type": "text/javascript; charset=utf-8", "cache-control": "public, max-age=3600", "access-control-allow-origin": "*",
  }));

  // Signage player for TVs: static page + script, no login. The page reads the public endpoints.
  app.get("/display.js", (c) => c.body(DISPLAY_JS, 200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-cache" }));
  app.get("/display/sw.js", (c) => c.body(DISPLAY_SW, 200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-cache", "service-worker-allowed": "/display/" }));
  app.get("/display/:slug", (c) => {
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(c.req.param("slug"))) throw new HttpError(404, "not_found");
    return c.html(DISPLAY_HTML, 200, { "content-security-policy": DISPLAY_CSP, "cache-control": "no-cache", "referrer-policy": "no-referrer" });
  });

  // ---- auth ---------------------------------------------------------------------------------------------------
  const cred = object({ email, password: str(1, 128) });
  const LANGS = ["en", "ar", "ur"] as const;
  /** The language for emails: what the page says, else the browser's Accept-Language, else English. */
  const mailLocale = (c: Context, lang: string | undefined) => lang ?? pickLocale(c.req.header("accept-language"));
  app.post("/v1/auth/signup", limit("auth"), async (c) => {
    const b = await body(c, object({ email, password: str(1, 128), lang: optional(oneOf(LANGS)) }));
    await auth.signUp(b.email, b.password, mailLocale(c, b.lang));
    return c.json({ ok: true }, 202);
  });
  app.post("/v1/auth/verify-email", limit("verify"), async (c) => { const b = await body(c, object({ token: str(1, 200) })); await auth.verifyEmail(b.token); return c.json({ ok: true }); });
  app.post("/v1/auth/login", limit("auth"), async (c) => {
    const b = await body(c, cred);
    const r = await auth.login(b.email, b.password, c.req.header("user-agent"));
    c.header("cache-control", "no-store");
    if (isWeb(c)) { // browsers: the token lives only in an HttpOnly cookie and never appears in the response body
      assertSameOrigin(c);
      setCookie(c, "sid", r.token, { ...cookieOpts, maxAge: COOKIE_MAX_AGE });
      return c.json({ mfaRequired: r.mfaRequired });
    }
    return c.json(r); // bearer clients (mobile, scripts)
  });
  app.post("/v1/auth/logout", authed({ pendingMfaOk: true }), async (c) => {
    await auth.logout(c.get("token"));
    if (c.get("viaCookie")) deleteCookie(c, "sid", { path: "/", secure, ...(secure ? { prefix: "host" as const } : {}) });
    return c.body(null, 204);
  });
  app.post("/v1/auth/password/forgot", limit("auth"), async (c) => {
    const b = await body(c, object({ email, lang: optional(oneOf(LANGS)) }));
    await auth.requestPasswordReset(b.email, mailLocale(c, b.lang));
    return c.json({ ok: true }, 202);
  });
  app.post("/v1/auth/password/reset", limit("auth"), async (c) => {
    const b = await body(c, object({ token: str(1, 200), password: str(1, 128) }));
    await auth.resetPassword(b.token, b.password);
    return c.json({ ok: true });
  });
  app.post("/v1/auth/password/change", authed(), async (c) => {
    const b = await body(c, object({ oldPassword: str(1, 128), newPassword: str(1, 128) }));
    await auth.changePassword(c.get("token"), b.oldPassword, b.newPassword);
    return c.json({ ok: true });
  });
  app.post("/v1/auth/mfa/enroll", authed(), async (c) => c.json(await auth.mfa.beginEnroll(c.get("token"))));
  app.post("/v1/auth/mfa/confirm", authed(), async (c) => {
    const b = await body(c, object({ code: str(6, 6) }));
    return c.json({ recoveryCodes: await auth.mfa.confirmEnroll(c.get("token"), b.code) });
  });
  app.post("/v1/auth/mfa/verify", limit("auth"), authed({ pendingMfaOk: true }), async (c) => {
    const b = await body(c, object({ code: str(6, 20) }));
    await auth.mfa.verify(c.get("token"), b.code);
    return c.json({ ok: true });
  });
  app.get("/v1/me", authed({ pendingMfaOk: true }), (c) => c.json(c.get("session")));

  // ---- organisations ------------------------------------------------------------------------------------------
  app.post("/v1/orgs", authed(), async (c) => {
    const b = await body(c, object({ name: str(1, 200), parentOrgId: optional(uuid) }));
    return c.json({ id: await createOrg(pool, c.get("session").userId, b.name, b.parentOrgId) }, 201);
  });
  app.get("/v1/orgs", authed(), async (c) => {
    const orgs = await listMyOrgs(pool, c.get("session").userId);
    return c.json({ orgs: orgs.map((o) => ({ ...o, permissions: permissionsFor(o.role), mfaRequired: requireMfa && !!o.role && mfaRequired(o.role) })) }); // UI uses this; it never re-implements the matrix
  });
  app.get("/v1/orgs/:id/members", authed(), async (c) => {
    const id = parseId(c); await authorize(c, id, "members.manage");
    return c.json({ members: await listMembers(pool, c.get("session").userId, id) });
  });
  app.post("/v1/orgs/:id/members", authed(), async (c) => {
    const id = parseId(c); await authorize(c, id, "members.manage");
    const b = await body(c, object({ email, role: oneOf(ROLES) }));
    return c.json({ id: await addMember(pool, c.get("session").userId, id, b.email, b.role) }, 201);
  });

  // Invitations by email: the token only ever travels by email; the response never contains it.
  app.get("/v1/orgs/:id/invites", authed(), async (c) => {
    const id = parseId(c); await authorize(c, id, "members.manage");
    return c.json({ invites: await listInvites(pool, c.get("session").userId, id) });
  });
  app.post("/v1/orgs/:id/invites", authed(), async (c) => {
    const id = parseId(c); await authorize(c, id, "members.manage");
    const b = await body(c, object({ email, role: oneOf(ROLES) }));
    const inv = await inviteMember(pool, c.get("session").userId, id, b.email, b.role);
    let emailed = true;
    try {
      const m = renderEmail("org_invite", pickLocale(c.req.header("accept-language")), { link: `${publicOrigin}/accept-invite?token=${inv.token}`, org: inv.orgName });
      await mailer.send({ to: b.email, ...m });
    } catch (e) { emailed = false; log({ level: "error", rid: c.get("rid"), msg: "invitation email failed", error: String((e as Error)?.message) }); }
    return c.json({ id: inv.id, emailed }, 201);
  });
  app.delete("/v1/orgs/:id/invites/:iid", authed(), async (c) => {
    const id = parseId(c); await authorize(c, id, "members.manage");
    await revokeInvite(pool, c.get("session").userId, id, parseId(c, "iid"));
    return c.body(null, 204);
  });
  app.post("/v1/invites/accept", limit("verify"), authed(), async (c) => {
    const b = await body(c, object({ token: str(1, 200) }));
    return c.json({ orgId: await acceptInvite(pool, c.get("session").userId, b.token) });
  });
  app.patch("/v1/orgs/:id/members/:uid", authed(), async (c) => {
    const id = parseId(c); await authorize(c, id, "members.manage");
    const b = await body(c, object({ role: oneOf(ROLES) }));
    await setMemberRole(pool, c.get("session").userId, id, parseId(c, "uid"), b.role);
    return c.json({ ok: true });
  });
  app.delete("/v1/orgs/:id/members/:uid", authed(), async (c) => {
    const id = parseId(c); await authorize(c, id, "members.manage");
    await removeMember(pool, c.get("session").userId, id, parseId(c, "uid"));
    return c.body(null, 204);
  });

  // ---- membership (personal data: owner/admin/finance only) -----------------------------------------------------
  const categoryShape = {
    name: str(1, 100), kind: oneOf(["individual", "family", "group"] as const), feeCents: int(0, 10_000_000), currency,
    period: oneOf(["year", "month", "once", "none"] as const), active: bool,
  };
  const memberShape = { categoryId: uuid, fullName: str(1, 200), email: optional(email), phone: optional(str(0, 40)), householdSize: optional(int(1, 30)), notes: optional(str(0, 1000)) };
  const asPatch = (shape: Record<string, never>) => Object.fromEntries(Object.entries(shape).map(([k, p]) => [k, optional(p)]));
  const STATUSES = ["pending", "active", "expired", "cancelled"] as const;

  app.get("/v1/orgs/:id/membership/categories", authed(), async (c) => {
    const id = parseId(c); await authorize(c, id, "membership.read");
    return c.json({ categories: await listCategories(pool, c.get("session").userId, id) });
  });
  app.post("/v1/orgs/:id/membership/categories", authed(), async (c) => {
    const id = parseId(c); await authorize(c, id, "membership.write");
    const b = await body(c, object({ ...categoryShape, currency: optional(currency), period: optional(categoryShape.period), active: optional(bool) }));
    return c.json({ id: await createCategory(pool, c.get("session").userId, id, { ...b, currency: b.currency ?? "USD", period: b.period ?? "year", active: b.active ?? true }) }, 201);
  });
  app.patch("/v1/orgs/:id/membership/categories/:cid", authed(), async (c) => {
    const id = parseId(c); await authorize(c, id, "membership.write");
    const patch = nonEmpty(await body(c, object(asPatch(categoryShape as never) as never)));
    await updateCategory(pool, c.get("session").userId, id, parseId(c, "cid"), patch as never);
    return c.json({ ok: true });
  });
  app.get("/v1/orgs/:id/membership/members", authed(), async (c) => {
    const id = parseId(c); await authorize(c, id, "membership.read");
    const q = c.req.query(), bad: string[] = [];
    const status = q.status === undefined ? undefined : oneOf(STATUSES)(q.status, "status", (m) => bad.push(m));
    const expiring = q.expiring === undefined ? undefined : int(1, 365)(Number(q.expiring), "expiring", (m) => bad.push(m));
    const text = q.q === undefined ? undefined : str(1, 100)(q.q, "q", (m) => bad.push(m));
    if (bad.length) throw new ValidationError(bad);
    return c.json({ members: await listMemberRecords(pool, c.get("session").userId, id, { ...(status && { status }), ...(text && { q: text }), ...(expiring && { expiringInDays: expiring }) }) });
  });
  app.get("/v1/orgs/:id/membership/export.csv", authed(), async (c) => {
    const id = parseId(c); await authorize(c, id, "membership.read");
    const rows = await listMemberRecords(pool, c.get("session").userId, id);
    await recordExport(pool, c.get("session").userId, id, rows.length);
    return c.body(membersCsv(rows), 200, { "content-type": "text/csv; charset=utf-8", "content-disposition": 'attachment; filename="members.csv"', "cache-control": "no-store" });
  });
  app.post("/v1/orgs/:id/membership/members", authed(), async (c) => {
    const id = parseId(c); await authorize(c, id, "membership.write");
    const b = await body(c, object({ ...memberShape, renewsOn: optional(calendarDate) }));
    return c.json({ id: await createMemberRecord(pool, c.get("session").userId, id, b) }, 201);
  });
  app.patch("/v1/orgs/:id/membership/members/:mid", authed(), async (c) => {
    const id = parseId(c); await authorize(c, id, "membership.write");
    const patch = nonEmpty(await body(c, object(asPatch(memberShape as never) as never)));
    await updateMemberRecord(pool, c.get("session").userId, id, parseId(c, "mid"), patch as never);
    return c.json({ ok: true });
  });
  app.post("/v1/orgs/:id/membership/members/:mid/approve", authed(), async (c) => {
    const id = parseId(c); await authorize(c, id, "membership.write");
    const b = await body(c, object({ renewsOn: optional(calendarDate) }));
    await approveMember(pool, c.get("session").userId, id, parseId(c, "mid"), b.renewsOn);
    return c.json({ ok: true });
  });
  app.post("/v1/orgs/:id/membership/members/:mid/renew", authed(), async (c) => {
    const id = parseId(c); await authorize(c, id, "membership.write");
    const b = await body(c, object({ renewsOn: calendarDate }));
    await renewMember(pool, c.get("session").userId, id, parseId(c, "mid"), b.renewsOn);
    return c.json({ ok: true });
  });
  app.post("/v1/orgs/:id/membership/members/:mid/cancel", authed(), async (c) => {
    const id = parseId(c); await authorize(c, id, "membership.write");
    await cancelMember(pool, c.get("session").userId, id, parseId(c, "mid"));
    return c.json({ ok: true });
  });
  app.get("/v1/orgs/:id/membership/members/:mid/payments", authed(), async (c) => {
    const id = parseId(c); await authorize(c, id, "membership.read");
    return c.json({ payments: await listPayments(pool, c.get("session").userId, id, parseId(c, "mid")) });
  });
  app.post("/v1/orgs/:id/membership/members/:mid/payments", authed(), async (c) => {
    const id = parseId(c); await authorize(c, id, "membership.payments");
    const b = await body(c, object({
      amountCents: (x, at, bad) => { const v = int(-100_000_000, 100_000_000)(x, at, bad); if (v === 0) bad(`${at}: must not be zero (use a negative amount for a refund)`); return v; },
      currency: optional(currency), paidOn: optional(calendarDate), method: oneOf(["cash", "check", "bank", "other"] as const), reference: optional(str(0, 100)),
    }));
    return c.json({ id: await addPayment(pool, c.get("session").userId, id, parseId(c, "mid"), b) }, 201);
  });

  // ---- donations: campaigns and an append-only ledger of gifts recorded by staff -------------------------------------
  const campaignShape = { name: str(1, 100), goalCents: nullable(int(1, 1_000_000_000)), fund: oneOf(FUNDS), startsOn: nullable(calendarDate), endsOn: nullable(calendarDate), active: bool };
  const yearOf = (c: Context) => { const q = c.req.query("year"); if (q === undefined) return new Date().getUTCFullYear(); const y = Number(q); if (!Number.isInteger(y) || y < 2000 || y > 2100) throw new ValidationError(["year: a year between 2000 and 2100 required"]); return y; };
  const fileHeaders = (name: string) => ({ "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${name}"`, "cache-control": "no-store" });

  app.get("/v1/orgs/:id/donations/campaigns", authed(), async (c) => {
    const id = parseId(c); await authorize(c, id, "donations.read");
    return c.json({ campaigns: await listCampaigns(pool, c.get("session").userId, id) });
  });
  app.post("/v1/orgs/:id/donations/campaigns", authed(), async (c) => {
    const id = parseId(c); await authorize(c, id, "campaigns.write");
    const b = await body(c, object({ ...campaignShape, goalCents: optional(campaignShape.goalCents), fund: optional(campaignShape.fund), startsOn: optional(campaignShape.startsOn), endsOn: optional(campaignShape.endsOn), active: optional(bool) }));
    return c.json({ id: await createCampaign(pool, c.get("session").userId, id, b) }, 201);
  });
  app.patch("/v1/orgs/:id/donations/campaigns/:cid", authed(), async (c) => {
    const id = parseId(c); await authorize(c, id, "campaigns.write");
    const patch = nonEmpty(await body(c, object(Object.fromEntries(Object.entries(campaignShape).map(([k, p]) => [k, optional(p as never)])) as never)));
    await updateCampaign(pool, c.get("session").userId, id, parseId(c, "cid"), patch as never);
    return c.json({ ok: true });
  });
  app.get("/v1/orgs/:id/donations", authed(), async (c) => {
    const id = parseId(c); await authorize(c, id, "donations.read");
    const q = c.req.query(), bad: string[] = [];
    const fund = q.fund === undefined ? undefined : oneOf(FUNDS)(q.fund, "fund", (m) => bad.push(m));
    const campaignId = q.campaign === undefined ? undefined : uuid(q.campaign, "campaign", (m) => bad.push(m));
    const text = q.q === undefined ? undefined : str(1, 100)(q.q, "q", (m) => bad.push(m));
    if (bad.length) throw new ValidationError(bad);
    const year = q.year === undefined ? undefined : yearOf(c);
    return c.json({ donations: await listDonations(pool, c.get("session").userId, id, { ...(fund && { fund }), ...(campaignId && { campaignId }), ...(year && { year }), ...(text && { q: text }) }) });
  });
  app.post("/v1/orgs/:id/donations", authed(), async (c) => {
    const id = parseId(c); await authorize(c, id, "donations.write");
    const b = await body(c, object({
      campaignId: optional(uuid), fund: optional(oneOf(FUNDS)), currency: optional(currency), donatedOn: optional(calendarDate), method: oneOf(DONATION_METHODS),
      amountCents: (x, at, bad) => { const v = int(-1_000_000_000, 1_000_000_000)(x, at, bad); if (v === 0) bad(`${at}: must not be zero (use a negative amount for a refund)`); return v; },
      donorName: optional(str(0, 200)), donorEmail: optional(email), anonymous: optional(bool), note: optional(str(0, 500)),
    }));
    return c.json(await recordDonation(pool, c.get("session").userId, id, b), 201);
  });
  app.get("/v1/orgs/:id/donations/summary", authed(), async (c) => {
    const id = parseId(c); await authorize(c, id, "donations.read");
    return c.json(await summarize(pool, c.get("session").userId, id, yearOf(c)));
  });
  app.get("/v1/orgs/:id/donations/export.csv", authed(), async (c) => {
    const id = parseId(c); await authorize(c, id, "donations.read");
    const rows = await listDonations(pool, c.get("session").userId, id, { year: yearOf(c) });
    await recordDonationExport(pool, c.get("session").userId, id, "donations", rows.length);
    return c.body(donationsCsv(rows), 200, fileHeaders("donations.csv"));
  });
  app.get("/v1/orgs/:id/donations/statements.csv", authed(), async (c) => {
    const id = parseId(c); await authorize(c, id, "donations.read");
    const rows = await donorStatements(pool, c.get("session").userId, id, yearOf(c));
    await recordDonationExport(pool, c.get("session").userId, id, "statements", rows.length);
    return c.body(statementsCsv(rows), 200, fileHeaders("statements.csv"));
  });

  // ---- masjids ------------------------------------------------------------------------------------------------
  const masjidShape = {
    name: str(1, 200), latitude: num(-90, 90), longitude: num(-180, 180),
    timeZone, method: oneOf(METHODS), asr: oneOf(["standard", "hanafi"] as const),
  };
  app.post("/v1/orgs/:id/masjids", authed(), async (c) => {
    const orgId = parseId(c); await authorize(c, orgId, "masjid.write");
    const b = await body(c, object({ ...masjidShape, slug, method: optional(oneOf(METHODS)), asr: optional(oneOf(["standard", "hanafi"] as const)) }));
    const id = await createMasjid(pool, c.get("session").userId, orgId, { ...b, method: b.method ?? "NorthAmerica", asr: b.asr ?? "standard" });
    return c.json({ id }, 201);
  });
  app.get("/v1/orgs/:id/masjids", authed(), async (c) => {
    const orgId = parseId(c); await authorize(c, orgId, "masjid.read");
    return c.json({ masjids: await listMasjids(pool, c.get("session").userId, orgId) });
  });
  app.get("/v1/masjids/:id", authed(), async (c) => c.json(await authorizeMasjid(c, "masjid.read")));
  app.patch("/v1/masjids/:id", authed(), async (c) => {
    const m = await authorizeMasjid(c, "masjid.write");
    const patch = nonEmpty(await body(c, object(Object.fromEntries(Object.entries(masjidShape).map(([k, p]) => [k, optional(p as never)])) as { [K in keyof typeof masjidShape]: ReturnType<typeof optional> })));
    await updateMasjid(pool, c.get("session").userId, m.id, patch as never);
    return c.json({ ok: true });
  });
  app.put("/v1/masjids/:id/times", authed(), async (c) => {
    const m = await authorizeMasjid(c, "masjid.times.write");
    await setTimes(pool, c.get("session").userId, m.id, await body(c, timesBody));
    return c.json({ ok: true });
  });
  app.get("/v1/masjids/:id/times", authed(), async (c) => {
    const m = await authorizeMasjid(c, "masjid.read");
    return c.json(await timesFor(pool, c.get("session").userId, m.id, c.req.query("date")));
  });

  // ---- Jumu'ah (Friday) slots ----------------------------------------------------------------------------------
  const jumuahSlot = object({ khutbah: hhmm, iqamah: optional(hhmm), khateeb: optional(str(0, 100)), language: optional(str(0, 30)) });
  app.get("/v1/masjids/:id/jumuah", authed(), async (c) => {
    const m = await authorizeMasjid(c, "masjid.read");
    return c.json({ slots: await listJumuah(pool, c.get("session").userId, m.id) });
  });
  app.put("/v1/masjids/:id/jumuah", authed(), async (c) => {
    const m = await authorizeMasjid(c, "masjid.times.write");
    const b = await body(c, object({ slots: (x, at, bad) => {
      if (!Array.isArray(x) || x.length > 5) { bad(`${at}: a list of at most 5 slots required`); return []; }
      const out: ReturnType<typeof jumuahSlot>[] = [];
      x.forEach((s, i) => { try { out.push(jumuahSlot(s)); } catch (e) { if (e instanceof ValidationError) e.issues.forEach((m2) => bad(`${at}[${i}].${m2}`)); else throw e; } });
      const times = out.map((s) => s.khutbah);
      if (new Set(times).size !== times.length) bad(`${at}: khutbah times must be different`);
      out.forEach((s, i) => { if (s.iqamah && s.iqamah <= s.khutbah) bad(`${at}[${i}].iqamah: must be after the khutbah`); });
      return out;
    } }));
    await setJumuah(pool, c.get("session").userId, m.id, b.slots);
    return c.json({ ok: true });
  });

  // ---- special prayers (Eid, Taraweeh, Tahajjud, ...) on date ranges ------------------------------------------
  const specialEvent = object({ kind: oneOf(SPECIAL_KINDS), title: str(1, 100), startsOn: calendarDate, endsOn: calendarDate, time: hhmm, note: optional(str(0, 200)) });
  app.get("/v1/masjids/:id/special", authed(), async (c) => {
    const m = await authorizeMasjid(c, "masjid.read");
    return c.json({ events: await listSpecial(pool, c.get("session").userId, m.id) });
  });
  app.put("/v1/masjids/:id/special", authed(), async (c) => {
    const m = await authorizeMasjid(c, "masjid.times.write");
    const b = await body(c, object({ events: (x, at, bad) => {
      if (!Array.isArray(x) || x.length > 30) { bad(`${at}: a list of at most 30 events required`); return []; }
      const out: ReturnType<typeof specialEvent>[] = [];
      x.forEach((e, i) => { try { out.push(specialEvent(e)); } catch (err) { if (err instanceof ValidationError) err.issues.forEach((m2) => bad(`${at}[${i}].${m2}`)); else throw err; } });
      out.forEach((e, i) => {
        if (e.endsOn < e.startsOn) bad(`${at}[${i}].endsOn: must not be before startsOn`);
        else if ((Date.parse(e.endsOn) - Date.parse(e.startsOn)) / 86_400_000 > 45) bad(`${at}[${i}].endsOn: at most 45 days after startsOn`);
      });
      return out;
    } }));
    await setSpecial(pool, c.get("session").userId, m.id, b.events);
    return c.json({ ok: true });
  });

  // ---- announcements -------------------------------------------------------------------------------------------
  app.get("/v1/masjids/:id/announcements", authed(), async (c) => {
    const m = await authorizeMasjid(c, "masjid.read");
    return c.json({ announcements: await listAnnouncements(pool, c.get("session").userId, m.id) });
  });
  app.post("/v1/masjids/:id/announcements", authed(), async (c) => {
    const m = await authorizeMasjid(c, "announcements.write");
    const b = await body(c, object({ title: str(1, 120), body: optional(str(0, 1000)), priority: optional(oneOf(["normal", "urgent"] as const)), endsAt: optional(isoDateTime) }));
    if (b.endsAt && Date.parse(b.endsAt) <= Date.now()) throw new ValidationError(["endsAt: must be in the future"]);
    return c.json({ id: await createAnnouncement(pool, c.get("session").userId, m.id, b) }, 201);
  });
  app.delete("/v1/masjids/:id/announcements/:aid", authed(), async (c) => {
    const m = await authorizeMasjid(c, "announcements.write");
    await deleteAnnouncement(pool, c.get("session").userId, m.id, parseId(c, "aid"));
    return c.body(null, 204);
  });

  // ---- public (widgets): no auth, CDN-cacheable, CORS-open ----------------------------------------------------
  app.use("/v1/public/*", async (c, next) => { c.header("access-control-allow-origin", "*"); await next(); });
  app.get("/v1/public/masjids/:slug/times", limit("public"), async (c) => {
    const bad: string[] = [];
    const s = slug(c.req.param("slug"), "slug", (m) => bad.push(m));
    if (bad.length) throw new HttpError(404, "not_found");
    const r = await publicTimes(pool, s, c.req.query("date"));
    if (!r) throw new HttpError(404, "not_found");
    c.header("cache-control", "public, max-age=60, stale-while-revalidate=300");
    return c.json(r);
  });

  app.get("/v1/public/masjids/:slug/announcements", limit("public"), async (c) => {
    const bad: string[] = [];
    const s = slug(c.req.param("slug"), "slug", (m) => bad.push(m));
    if (bad.length) throw new HttpError(404, "not_found");
    const r = await publicAnnouncements(pool, s);
    if (!r) throw new HttpError(404, "not_found");
    c.header("cache-control", "public, max-age=30, stale-while-revalidate=120");
    return c.json({ announcements: r });
  });

  // Public membership application: no login, tightly rate limited, answers the same whether or not it was a duplicate.
  app.get("/v1/public/masjids/:slug/membership", limit("public"), async (c) => {
    const bad: string[] = [];
    const s = slug(c.req.param("slug"), "slug", (m) => bad.push(m));
    if (bad.length) throw new HttpError(404, "not_found");
    const r = await publicCategories(pool, s);
    if (!r) throw new HttpError(404, "not_found");
    c.header("cache-control", "public, max-age=60");
    return c.json({ categories: r });
  });
  app.post("/v1/public/masjids/:slug/membership/signup", limit("signup"), async (c) => {
    const bad: string[] = [];
    const s = slug(c.req.param("slug"), "slug", (m) => bad.push(m));
    if (bad.length) throw new HttpError(404, "not_found");
    const b = await body(c, object({ categoryId: uuid, fullName: str(1, 200), email: optional(email), phone: optional(str(0, 40)), householdSize: optional(int(1, 30)), website: optional(str(0, 200)) }));
    if (b.website) return c.json({ ok: true }, 202); // honeypot: a field humans never see; bots fill it. Pretend success, store nothing.
    const { website: _w, ...input } = b;
    await publicSignup(pool, s, input);
    return c.json({ ok: true }, 202);
  });

  app.get("/v1/public/masjids/:slug/campaigns", limit("public"), async (c) => {
    const bad: string[] = [];
    const s = slug(c.req.param("slug"), "slug", (m) => bad.push(m));
    if (bad.length) throw new HttpError(404, "not_found");
    const r = await publicCampaigns(pool, s);
    if (!r) throw new HttpError(404, "not_found");
    c.header("cache-control", "public, max-age=30, stale-while-revalidate=120");
    return c.json({ campaigns: r, currency: payments?.currency ?? "USD", online: !!payments });
  });

  // ---- school: students, classes, attendance (children's data: owners/admins see all, teachers only their classes) ----------
  const me = (c: Context<Env>) => c.get("session").userId;
  app.get("/v1/orgs/:id/school/schools", authed(), async (c) => { const id = parseId(c); await authorize(c, id, "school.read"); return c.json({ schools: await listSchools(pool, me(c), id) }); });
  app.post("/v1/orgs/:id/school/schools", authed(), async (c) => {
    const id = parseId(c); await authorize(c, id, "school.write");
    const b = await body(c, object({ name: str(1, 200) }));
    return c.json({ id: await createSchool(pool, me(c), id, b.name) }, 201);
  });
  app.get("/v1/orgs/:id/school/students", authed(), async (c) => {
    const id = parseId(c); await authorize(c, id, "school.read");
    const q = c.req.query(), bad: string[] = [];
    const status = q.status === undefined ? undefined : oneOf(STUDENT_STATUSES)(q.status, "status", (m) => bad.push(m));
    const classId = q.classId === undefined ? undefined : uuid(q.classId, "classId", (m) => bad.push(m));
    const schoolId = q.schoolId === undefined ? undefined : uuid(q.schoolId, "schoolId", (m) => bad.push(m));
    if (bad.length) throw new ValidationError(bad);
    return c.json({ students: await listStudents(pool, me(c), id, { ...(status && { status }), ...(classId && { classId }), ...(schoolId && { schoolId }), ...(q.q && { q: q.q.slice(0, 100) }) }) });
  });
  app.post("/v1/orgs/:id/school/students", authed(), async (c) => {
    const id = parseId(c); await authorize(c, id, "school.write");
    const b = await body(c, object({ schoolId: uuid, fullName: str(1, 200), dateOfBirth: optional(nullable(calendarDate)), grade: optional(nullable(str(1, 50))) }));
    return c.json({ id: await createStudent(pool, me(c), id, { schoolId: b.schoolId, fullName: b.fullName, dateOfBirth: b.dateOfBirth ?? null, grade: b.grade ?? null }) }, 201);
  });
  // Bulk import from CSV: dryRun (default true) only reports; a real import is all-or-nothing and refused if any row has an error.
  app.post("/v1/orgs/:id/school/students/import", authed(), async (c) => {
    const id = parseId(c); await authorize(c, id, "school.write");
    const b = await body(c, object({ schoolId: uuid, csv: str(1, 90_000), dryRun: optional(bool) }));
    return c.json(await importStudents(pool, me(c), id, b.schoolId, b.csv, { dryRun: b.dryRun ?? true }));
  });
  app.get("/v1/orgs/:id/school/students/:sid", authed(), async (c) => {
    const id = parseId(c); await authorize(c, id, "school.read");
    return c.json(await getStudent(pool, me(c), id, parseId(c, "sid")));
  });
  app.patch("/v1/orgs/:id/school/students/:sid", authed(), async (c) => {
    const id = parseId(c); await authorize(c, id, "school.write");
    const b = nonEmpty(await body(c, object({ fullName: optional(str(1, 200)), dateOfBirth: optional(nullable(calendarDate)), grade: optional(nullable(str(1, 50))), status: optional(oneOf(STUDENT_STATUSES)) })));
    await updateStudent(pool, me(c), id, parseId(c, "sid"), b);
    return c.json({ ok: true });
  });
  app.post("/v1/orgs/:id/school/students/:sid/guardians", authed(), async (c) => {
    const id = parseId(c); await authorize(c, id, "school.write");
    const b = await body(c, object({ fullName: str(1, 200), relationship: optional(str(1, 50)), phone: optional(str(1, 40)), email: optional(email), isPrimary: optional(bool) }));
    return c.json({ id: await addGuardian(pool, me(c), id, parseId(c, "sid"), nonEmpty(b) as never) }, 201);
  });
  app.delete("/v1/orgs/:id/school/students/:sid/guardians/:gid", authed(), async (c) => {
    const id = parseId(c); await authorize(c, id, "school.write");
    await removeGuardian(pool, me(c), id, parseId(c, "sid"), parseId(c, "gid"));
    return c.body(null, 204);
  });
  app.get("/v1/orgs/:id/school/classes", authed(), async (c) => { const id = parseId(c); await authorize(c, id, "school.read"); return c.json({ classes: await listClasses(pool, me(c), id) }); });
  app.post("/v1/orgs/:id/school/classes", authed(), async (c) => {
    const id = parseId(c); await authorize(c, id, "school.write");
    const b = await body(c, object({ schoolId: uuid, name: str(1, 100) }));
    return c.json({ id: await createClass(pool, me(c), id, b.schoolId, b.name) }, 201);
  });
  app.get("/v1/orgs/:id/school/classes/:cid", authed(), async (c) => { const id = parseId(c); await authorize(c, id, "school.read"); return c.json(await getClass(pool, me(c), id, parseId(c, "cid"))); });
  app.patch("/v1/orgs/:id/school/classes/:cid", authed(), async (c) => {
    const id = parseId(c); await authorize(c, id, "school.write");
    await updateClass(pool, me(c), id, parseId(c, "cid"), nonEmpty(await body(c, object({ name: optional(str(1, 100)), active: optional(bool) }))));
    return c.json({ ok: true });
  });
  app.post("/v1/orgs/:id/school/classes/:cid/students", authed(), async (c) => {
    const id = parseId(c); await authorize(c, id, "school.write");
    const b = await body(c, object({ studentId: uuid }));
    await enrolStudent(pool, me(c), parseId(c, "cid"), b.studentId);
    return c.json({ ok: true }, 201);
  });
  app.delete("/v1/orgs/:id/school/classes/:cid/students/:sid", authed(), async (c) => {
    const id = parseId(c); await authorize(c, id, "school.write");
    await unenrolStudent(pool, me(c), parseId(c, "cid"), parseId(c, "sid"));
    return c.body(null, 204);
  });
  app.post("/v1/orgs/:id/school/classes/:cid/teachers", authed(), async (c) => {
    const id = parseId(c); await authorize(c, id, "school.write");
    const b = await body(c, object({ userId: uuid }));
    await assignTeacher(pool, me(c), parseId(c, "cid"), b.userId);
    return c.json({ ok: true }, 201);
  });
  app.delete("/v1/orgs/:id/school/classes/:cid/teachers/:uid", authed(), async (c) => {
    const id = parseId(c); await authorize(c, id, "school.write");
    await removeTeacher(pool, me(c), parseId(c, "cid"), parseId(c, "uid"));
    return c.body(null, 204);
  });
  const dateParam = (c: Context<Env>, name: string, fallback: string) => {
    const bad: string[] = [], raw = c.req.query(name);
    const d = raw === undefined ? fallback : calendarDate(raw, name, (m) => bad.push(m));
    if (bad.length) throw new ValidationError(bad);
    return d;
  };
  const today = () => new Date().toISOString().slice(0, 10);
  app.get("/v1/orgs/:id/school/classes/:cid/attendance", authed(), async (c) => {
    const id = parseId(c); await authorize(c, id, "school.read");
    const date = dateParam(c, "date", today());
    return c.json({ date, roster: await roster(pool, me(c), parseId(c, "cid"), date) });
  });
  app.put("/v1/orgs/:id/school/classes/:cid/attendance", authed(), async (c) => {
    const id = parseId(c); await authorize(c, id, "attendance.take");
    const b = await body(c, object({ date: calendarDate, marks: arrayOf(object({ studentId: uuid, status: oneOf(ATTENDANCE_STATUSES), note: optional(nullable(str(1, 300))) }), 300) }));
    const cid = parseId(c, "cid");
    const saved = await setAttendance(pool, me(c), cid, b.date, b.marks.map((m) => ({ studentId: m.studentId, status: m.status, ...(m.note && { note: m.note }) })));
    return c.json({ saved, notified: await notifyAbsences(c, cid, b.date) });
  });
  // ---- school fees (owners and admins only) ------------------------------------------------------------------------------------
  const oneId = (x: unknown) => { const bad: string[] = []; const v = uuid(x, "id", (m) => bad.push(m)); if (bad.length) throw new ValidationError(bad); return v; };
  const money = (cents: number, currency: string) => { try { return new Intl.NumberFormat("en-US", { style: "currency", currency, currencyDisplay: "narrowSymbol" }).format(cents / 100); } catch { return `${(cents / 100).toFixed(2)} ${currency}`; } };
  app.get("/v1/orgs/:id/school/fees", authed(), async (c) => {
    const id = parseId(c); await authorize(c, id, "fees.read");
    const q = c.req.query(), bad: string[] = [];
    const status = q.status === undefined ? undefined : oneOf(CHARGE_STATUSES)(q.status, "status", (m) => bad.push(m));
    const studentId = q.studentId === undefined ? undefined : uuid(q.studentId, "studentId", (m) => bad.push(m));
    const classId = q.classId === undefined ? undefined : uuid(q.classId, "classId", (m) => bad.push(m));
    if (bad.length) throw new ValidationError(bad);
    return c.json({ charges: await listCharges(pool, me(c), id, { ...(status && { status }), ...(studentId && { studentId }), ...(classId && { classId }) }) });
  });
  app.post("/v1/orgs/:id/school/fees", authed(), async (c) => {
    const id = parseId(c); await authorize(c, id, "fees.write");
    const b = await body(c, object({ studentIds: optional(arrayOf(oneId, 300)), classId: optional(uuid), description: str(1, 200), amountCents: int(1, 100_000_000), dueOn: calendarDate }));
    if ((b.studentIds === undefined) === (b.classId === undefined)) throw new ValidationError(["send either studentIds or classId"]);
    const created = await createCharges(pool, me(c), id, { ...(b.studentIds && { studentIds: b.studentIds }), ...(b.classId && { classId: b.classId }), description: b.description, amountCents: b.amountCents, currency: payments?.currency ?? "USD", dueOn: b.dueOn });
    return c.json({ created }, 201);
  });
  app.get("/v1/orgs/:id/school/fees/export.csv", authed(), async (c) => {
    const id = parseId(c); await authorize(c, id, "fees.read");
    const rows = await listCharges(pool, me(c), id);
    await recordFeeExport(pool, me(c), id, rows.length);
    return c.body(chargesCsv(rows), 200, { "content-type": "text/csv; charset=utf-8", "content-disposition": 'attachment; filename="fees.csv"', "cache-control": "no-store" });
  });
  app.post("/v1/orgs/:id/school/fees/:cid/payments", authed(), async (c) => {
    const id = parseId(c); await authorize(c, id, "fees.write");
    const b = await body(c, object({ amountCents: int(-100_000_000, 100_000_000), method: oneOf(FEE_METHODS), paidOn: optional(calendarDate), note: optional(str(1, 300)) }));
    const receiptNo = await recordPayment(pool, me(c), parseId(c, "cid"), { amountCents: b.amountCents, method: b.method, paidOn: b.paidOn ?? new Date().toISOString().slice(0, 10), ...(b.note && { note: b.note }) });
    return c.json({ receiptNo }, 201);
  });
  app.post("/v1/orgs/:id/school/fees/:cid/void", authed(), async (c) => {
    const id = parseId(c); await authorize(c, id, "fees.write");
    await voidCharge(pool, me(c), parseId(c, "cid"));
    return c.json({ ok: true });
  });
  // Emails every guardian of the student a private pay link (issuing a new one: older links stop working).
  app.post("/v1/orgs/:id/school/fees/:cid/send", authed(), async (c) => {
    const id = parseId(c); await authorize(c, id, "fees.write");
    const l = await createPayLink(pool, me(c), id, parseId(c, "cid"));
    if (l.balanceCents <= 0) throw new HttpError(409, "nothing_due", "this charge is already paid");
    if (!l.emails.length) throw new HttpError(409, "no_guardian_email", "no guardian of this student has an email address");
    let sent = 0, failed = 0;
    for (const to of l.emails) {
      try { await mailer.send({ to, ...renderEmail("fee_invoice", pickLocale(c.req.header("accept-language")), { student: oneLine(l.studentName), school: oneLine(l.schoolName), item: oneLine(l.description), amount: money(l.balanceCents, l.currency), date: l.dueOn, link: `${publicOrigin}/pay/${l.token}` }) }); sent++; }
      catch (e) { failed++; log({ level: "error", rid: c.get("rid"), msg: "fee invoice email failed", error: String((e as Error)?.message) }); }
    }
    return c.json({ sent, failed });
  });
  // "Send reminders now": overdue charges not reminded in the last 7 days; a new pay link is issued per charge (older links stop working).
  app.post("/v1/orgs/:id/school/fees/reminders", authed(), async (c) => {
    const id = parseId(c); await authorize(c, id, "fees.write");
    return c.json(await sendFeeReminders({ pool, mailer, publicOrigin, log }, { orgId: id, userId: me(c) }));
  });
  // ---- grades: assessments per class, one score per student (teachers: own classes only; staff: all) ---------------------------------
  app.get("/v1/orgs/:id/school/classes/:cid/assessments", authed(), async (c) => { const id = parseId(c); await authorize(c, id, "school.read"); return c.json({ assessments: await listAssessments(pool, me(c), parseId(c, "cid")) }); });
  app.post("/v1/orgs/:id/school/classes/:cid/assessments", authed(), async (c) => {
    const id = parseId(c); await authorize(c, id, "grades.write");
    const b = await body(c, object({ title: str(1, 100), maxPoints: num(0.01, 10000), heldOn: calendarDate }));
    return c.json({ id: await createAssessment(pool, me(c), parseId(c, "cid"), b) }, 201);
  });
  app.get("/v1/orgs/:id/school/assessments/:aid", authed(), async (c) => { const id = parseId(c); await authorize(c, id, "school.read"); return c.json(await getGradebook(pool, me(c), parseId(c, "aid"))); });
  app.put("/v1/orgs/:id/school/assessments/:aid/grades", authed(), async (c) => {
    const id = parseId(c); await authorize(c, id, "grades.write");
    const b = await body(c, object({ marks: arrayOf(object({ studentId: uuid, score: nullable(num(0, 10000)), note: optional(nullable(str(1, 200))) }), 300) }));
    return c.json({ saved: await setGrades(pool, me(c), parseId(c, "aid"), b.marks.map((m) => ({ studentId: m.studentId, score: m.score, ...(m.note && { note: m.note }) }))) });
  });
  app.delete("/v1/orgs/:id/school/assessments/:aid", authed(), async (c) => {
    const id = parseId(c); await authorize(c, id, "grades.write");
    await deleteAssessment(pool, me(c), parseId(c, "aid"));
    return c.body(null, 204);
  });
  app.get("/v1/orgs/:id/school/classes/:cid/grades/summary", authed(), async (c) => { const id = parseId(c); await authorize(c, id, "school.read"); return c.json(await gradeSummary(pool, me(c), parseId(c, "cid"))); });
  app.get("/v1/orgs/:id/school/classes/:cid/grades/export.csv", authed(), async (c) => {
    const id = parseId(c); await authorize(c, id, "school.write"); // staff only: a download of children's records
    const x = await gradesExportRows(pool, me(c), parseId(c, "cid"));
    await recordGradesExport(pool, me(c), id, x.rows.length);
    return c.body(gradesCsv(x.assessments, x.rows), 200, { "content-type": "text/csv; charset=utf-8", "content-disposition": 'attachment; filename="grades.csv"', "cache-control": "no-store" });
  });

  // ---- report cards: periods, teacher comments, a frozen snapshot per student on publish --------------------------------------------
  app.get("/v1/orgs/:id/school/report-periods", authed(), async (c) => { const id = parseId(c); await authorize(c, id, "school.read"); return c.json({ periods: await listReportPeriods(pool, me(c), id) }); });
  app.post("/v1/orgs/:id/school/report-periods", authed(), async (c) => {
    const id = parseId(c); await authorize(c, id, "school.write");
    const b = await body(c, object({ schoolId: uuid, name: str(1, 100), startsOn: calendarDate, endsOn: calendarDate }));
    return c.json({ id: await createReportPeriod(pool, me(c), b.schoolId, { name: b.name, startsOn: b.startsOn, endsOn: b.endsOn }) }, 201);
  });
  app.get("/v1/orgs/:id/school/report-periods/:pid/comments", authed(), async (c) => {
    const id = parseId(c); await authorize(c, id, "school.read");
    const bad: string[] = [], cls = uuid(c.req.query("classId"), "classId", (m) => bad.push(m));
    if (bad.length) throw new ValidationError(bad);
    return c.json({ rows: await listComments(pool, me(c), parseId(c, "pid"), cls) });
  });
  app.put("/v1/orgs/:id/school/report-periods/:pid/comments", authed(), async (c) => {
    const id = parseId(c); await authorize(c, id, "grades.write");
    const b = await body(c, object({ classId: uuid, studentId: uuid, comment: str(0, 1000) }));
    await setReportComment(pool, me(c), parseId(c, "pid"), b.classId, b.studentId, b.comment);
    return c.json({ ok: true });
  });
  app.post("/v1/orgs/:id/school/report-periods/:pid/publish", authed(), async (c) => {
    const id = parseId(c); await authorize(c, id, "school.write");
    return c.json({ published: await publishReportPeriod(pool, me(c), parseId(c, "pid")) });
  });
  app.get("/v1/orgs/:id/school/report-periods/:pid/cards", authed(), async (c) => { const id = parseId(c); await authorize(c, id, "school.write"); return c.json({ cards: await listCards(pool, me(c), parseId(c, "pid")) }); });
  app.get("/v1/orgs/:id/school/report-periods/:pid/cards/:sid", authed(), async (c) => { const id = parseId(c); await authorize(c, id, "school.write"); return c.json(await getCard(pool, me(c), parseId(c, "pid"), parseId(c, "sid"))); });

  // ---- parent portal -------------------------------------------------------------------------------------------------------------------
  // Staff: invite a guardian's email address to the portal, or take access away.
  app.post("/v1/orgs/:id/school/students/:sid/guardians/:gid/portal-invite", authed(), async (c) => {
    const id = parseId(c); await authorize(c, id, "school.write");
    const inv = await invitePortalGuardian(pool, me(c), parseId(c, "gid"));
    let emailed = true;
    try { await mailer.send({ to: inv.email, ...renderEmail("portal_invite", pickLocale(c.req.header("accept-language")), { student: oneLine(inv.studentName), school: oneLine(inv.schoolName), link: `${publicOrigin}/portal-invite?token=${inv.token}` }) }); }
    catch (e) { emailed = false; log({ level: "error", rid: c.get("rid"), msg: "portal invitation email failed", error: String((e as Error)?.message) }); }
    return c.json({ emailed }, 201);
  });
  app.delete("/v1/orgs/:id/school/students/:sid/guardians/:gid/portal", authed(), async (c) => {
    const id = parseId(c); await authorize(c, id, "school.write");
    await revokePortalAccess(pool, me(c), parseId(c, "gid"));
    return c.body(null, 204);
  });
  // The parent (any signed-in account; no organisation membership needed). Everything is checked against the parent's own links in the database.
  app.post("/v1/portal/accept", limit("verify"), authed(), async (c) => {
    const b = await body(c, object({ token: str(1, 200) }));
    return c.json({ children: await acceptPortalInvite(pool, me(c), b.token) });
  });
  app.get("/v1/portal/children", authed(), async (c) => c.json({ children: await portalChildren(pool, me(c)) }));
  app.get("/v1/portal/children/:sid", authed(), async (c) => c.json(await portalOverview(pool, me(c), parseId(c, "sid"))));
  app.get("/v1/portal/children/:sid/reports", authed(), async (c) => c.json({ reports: await portalReportCards(pool, me(c), parseId(c, "sid")) }));
  app.post("/v1/portal/charges/:cid/checkout", limit("signup"), authed(), async (c) => {
    if (!payments) throw new HttpError(503, "payments_disabled", "online payment is not set up");
    const ch = await portalCharge(pool, me(c), parseId(c, "cid"));
    if (!ch) throw new HttpError(404, "not_found");
    if (ch.balanceCents <= 0) throw new HttpError(409, "nothing_due", "this charge is already paid");
    const co = await payments.provider.createCheckout({
      orgId: ch.chargeId, amountCents: ch.balanceCents, currency: ch.currency, description: `${oneLine(ch.description)} - ${oneLine(ch.studentName)}`,
      successUrl: `${publicOrigin}/portal?status=thanks`, cancelUrl: `${publicOrigin}/portal?status=cancelled`,
      metadata: { kind: "school_fee", chargeId: ch.chargeId }, idempotencyKey: randomUUID(),
    }).catch((e) => { log({ level: "error", rid: c.get("rid"), msg: "portal checkout failed", error: String((e as Error)?.message) }); throw new HttpError(502, "payment_unavailable", "could not start the payment, try again shortly"); });
    c.header("cache-control", "no-store");
    return c.json({ url: co.url }, 201);
  });

  // ---- admissions -----------------------------------------------------------------------------------------------------------------
  app.get("/v1/orgs/:id/school/applications", authed(), async (c) => {
    const id = parseId(c); await authorize(c, id, "school.write");
    const bad: string[] = [], q = c.req.query("status");
    const status = q === undefined ? undefined : oneOf(APPLICATION_STATUSES)(q, "status", (m) => bad.push(m));
    if (bad.length) throw new ValidationError(bad);
    return c.json({ applications: await listApplications(pool, me(c), id, status) });
  });
  app.patch("/v1/orgs/:id/school/applications/:aid", authed(), async (c) => {
    const id = parseId(c); await authorize(c, id, "school.write");
    const b = await body(c, object({ status: oneOf(["new", "contacted", "accepted", "rejected"] as const) }));
    await setApplicationStatus(pool, me(c), parseId(c, "aid"), b.status);
    return c.json({ ok: true });
  });
  app.post("/v1/orgs/:id/school/applications/:aid/enroll", authed(), async (c) => {
    const id = parseId(c); await authorize(c, id, "school.write");
    const b = await body(c, object({ classId: optional(uuid) }));
    return c.json({ studentId: await enrollApplication(pool, me(c), parseId(c, "aid"), b.classId) });
  });
  // Public application form: no login, rate limited like the other public forms. Answers the same whether or not it was a repeat.
  app.get("/v1/public/schools/:slug/admissions", limit("public"), async (c) => {
    const bad: string[] = [];
    const sl = slug(c.req.param("slug"), "slug", (m) => bad.push(m));
    const r = bad.length ? null : await publicAdmissions(pool, sl);
    if (!r) throw new HttpError(404, "not_found");
    c.header("cache-control", "public, max-age=30, stale-while-revalidate=120");
    return c.json({ schoolName: r.schoolName, lang: r.lang });
  });
  app.post("/v1/public/schools/:slug/apply", limit("signup"), async (c) => {
    const bad: string[] = [];
    const sl = slug(c.req.param("slug"), "slug", (m) => bad.push(m));
    if (bad.length) throw new HttpError(404, "not_found");
    const b = await body(c, object({ childName: str(1, 200), dateOfBirth: optional(calendarDate), grade: optional(str(1, 50)), guardianName: str(1, 200), guardianEmail: email, guardianPhone: optional(str(1, 40)), notes: optional(str(1, 1000)), website: optional(str(0, 200)) }));
    if (b.website) return c.json({ ok: true }, 202);   // honeypot: a field people never see; bots fill it. Pretend success, store nothing.
    const { website: _w, ...input } = b;
    const r = await submitApplication(pool, sl, input);
    if (r.created) {
      try { await mailer.send({ to: b.guardianEmail.trim().toLowerCase(), ...renderEmail("application_received", r.lang, { student: oneLine(b.childName), school: oneLine(r.schoolName) }) }); }
      catch (e) { log({ level: "error", rid: c.get("rid"), msg: "application confirmation email failed", error: String((e as Error)?.message) }); }
    }
    return c.json({ ok: true }, 202);
  });

  // The public pay page: found only by the secret token from the email.
  const payToken = (c: Context<Env>) => { const t = c.req.param("token") ?? ""; if (!/^[A-Za-z0-9_-]{20,100}$/.test(t)) throw new HttpError(404, "not_found"); return t; };
  app.get("/v1/public/pay/:token", limit("public"), async (c) => {
    const ch = await publicCharge(pool, payToken(c));
    if (!ch) throw new HttpError(404, "not_found");
    c.header("cache-control", "no-store");
    const { chargeId: _id, ...rest } = ch;
    return c.json({ ...rest, paid: ch.balanceCents <= 0, online: !!payments });
  });
  app.post("/v1/public/pay/:token/checkout", limit("signup"), async (c) => {
    if (!payments) throw new HttpError(503, "payments_disabled", "online payment is not set up");
    const token = payToken(c);
    const ch = await publicCharge(pool, token);
    if (!ch) throw new HttpError(404, "not_found");
    if (ch.balanceCents <= 0) throw new HttpError(409, "nothing_due", "this charge is already paid");
    const co = await payments.provider.createCheckout({
      orgId: ch.chargeId, amountCents: ch.balanceCents, currency: ch.currency, description: `${oneLine(ch.description)} - ${oneLine(ch.studentName)}`,
      successUrl: `${publicOrigin}/pay/${token}?status=thanks`, cancelUrl: `${publicOrigin}/pay/${token}?status=cancelled`,
      metadata: { kind: "school_fee", chargeId: ch.chargeId }, idempotencyKey: randomUUID(),
    }).catch((e) => { log({ level: "error", rid: c.get("rid"), msg: "fee checkout failed", error: String((e as Error)?.message) }); throw new HttpError(502, "payment_unavailable", "could not start the payment, try again shortly"); });
    c.header("cache-control", "no-store");
    return c.json({ url: co.url }, 201);
  });

  /** Emails guardians of children marked absent (if the school opted in). Never fails the save: a failed send is released so the next save retries it. */
  const oneLine = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, 200); // names go into a subject line: no line breaks
  async function notifyAbsences(c: Context<Env>, classId: string, date: string): Promise<number> {
    let sent = 0;
    try {
      for (let round = 0; round < 3; round++) {
        const batch = await claimAbsenceNotices(pool, me(c), classId, date, 100);
        if (!batch.length) break;
        for (const n of batch) {
          try {
            for (const to of n.emails) { await mailer.send({ to, ...renderEmail("absence", n.lang, { student: oneLine(n.studentName), klass: oneLine(n.className), school: oneLine(n.schoolName), date }) }); sent++; }
          } catch (e) {
            await releaseAbsenceNotices(pool, me(c), [n.id]).catch(() => undefined);
            log({ level: "error", rid: c.get("rid"), msg: "absence email failed", error: String((e as Error)?.message) });
          }
        }
      }
    } catch (e) { log({ level: "error", rid: c.get("rid"), msg: "absence notices failed", error: String((e as Error)?.message) }); }
    return sent;
  }
  app.patch("/v1/orgs/:id/school/schools/:sid", authed(), async (c) => {
    const id = parseId(c); await authorize(c, id, "school.write");
    const sid = parseId(c, "sid");
    const all = nonEmpty(await body(c, object({ notifyAbsent: optional(bool), notifyLang: optional(oneOf(["en", "ar", "ur"] as const)), remindOverdue: optional(bool), acceptingApplications: optional(bool), slug: optional(slug) })));
    const { acceptingApplications, slug: schoolSlug, ...notify } = all;
    if (Object.keys(notify).length) await setSchoolNotify(pool, me(c), id, sid, notify);
    if (acceptingApplications !== undefined || schoolSlug !== undefined) await setSchoolAdmissions(pool, me(c), id, sid, { ...(acceptingApplications !== undefined && { acceptingApplications }), ...(schoolSlug !== undefined && { slug: schoolSlug }) });
    return c.json({ ok: true });
  });
  const range = (c: Context<Env>) => {
    const to = dateParam(c, "to", today()), from = dateParam(c, "from", new Date(Date.parse(to) - 29 * 86_400_000).toISOString().slice(0, 10));
    if (from > to) throw new ValidationError(["from: must not be after to"]);
    return { from, to };
  };
  app.get("/v1/orgs/:id/school/classes/:cid/attendance/summary", authed(), async (c) => {
    const id = parseId(c); await authorize(c, id, "school.read");
    const { from, to } = range(c);
    return c.json({ from, to, rows: await attendanceSummary(pool, me(c), parseId(c, "cid"), from, to) });
  });
  app.get("/v1/orgs/:id/school/classes/:cid/attendance/export.csv", authed(), async (c) => {
    const id = parseId(c); await authorize(c, id, "school.write"); // staff only: a download of children's records
    const { from, to } = range(c);
    const rows = await attendanceSummary(pool, me(c), parseId(c, "cid"), from, to);
    await recordSchoolExport(pool, me(c), id, "attendance", rows.length);
    return c.body(attendanceCsv(rows), 200, { "content-type": "text/csv; charset=utf-8", "content-disposition": 'attachment; filename="attendance.csv"', "cache-control": "no-store" });
  });

  // ---- online donations (Stripe Checkout) ---------------------------------------------------------------------------
  // The donor is sent to the processor's page; nothing is recorded until the signed webhook says the money arrived.
  app.post("/v1/public/masjids/:slug/campaigns/:cid/donate", limit("signup"), async (c) => {
    if (!payments) throw new HttpError(503, "payments_disabled", "online giving is not set up");
    const bad: string[] = [];
    const s = slug(c.req.param("slug"), "slug", (m) => bad.push(m)), cid = uuid(c.req.param("cid"), "cid", (m) => bad.push(m));
    if (bad.length) throw new HttpError(404, "not_found");
    const b = await body(c, object({ amountCents: int(100, 5_000_000) }));
    const camp = (await publicCampaigns(pool, s))?.find((x) => x.id === cid);
    if (!camp) throw new HttpError(404, "not_found");
    const co = await payments.provider.createCheckout({
      orgId: s /* the slug; the Stripe adapter does not use it */, amountCents: b.amountCents, currency: payments.currency, description: camp.name,
      successUrl: `${publicOrigin}/donate/${s}?status=thanks`, cancelUrl: `${publicOrigin}/donate/${s}?status=cancelled`,
      metadata: { kind: "donation", campaignId: cid }, idempotencyKey: randomUUID(),
    }).catch((e) => { log({ level: "error", rid: c.get("rid"), msg: "checkout failed", error: String((e as Error)?.message) }); throw new HttpError(502, "payment_unavailable", "could not start the payment, try again shortly"); });
    c.header("cache-control", "no-store");
    return c.json({ url: co.url }, 201);
  });

  // The processor calls this. Signature first (400 if not authentic); duplicates are answered 200 without effect; a failure
  // while recording answers 500 so the processor retries.
  app.post("/v1/webhooks/stripe", async (c) => {
    if (!payments) throw new HttpError(404, "not_found", "no such route");
    const raw = await c.req.text();
    const r = await processWebhook({ provider: payments.provider, store: pgEventStore(pool) }, raw, { "stripe-signature": c.req.header("stripe-signature") }, async (e) => {
      if (e.metadata.kind === "school_fee") { // a school fee paid from the public pay page
        const chargeId = e.metadata.chargeId;
        if (!chargeId || !uuid(chargeId, "chargeId", () => {})) return;
        if (e.type === "checkout.completed") await recordOnlineChargePayment(pool, { chargeId, amountCents: e.amountCents, ref: e.checkoutId });
        else if (e.type === "refund.created" && e.amountCents > 0) await recordOnlineChargeRefund(pool, { chargeId, stripeChargeId: e.checkoutId, totalRefundedCents: e.amountCents });
        return;
      }
      const cid = e.metadata.kind === "donation" ? e.metadata.campaignId : undefined;
      if (!cid || !uuid(cid, "campaignId", () => {})) return; // not a gift we started (another product on the same Stripe account)
      if (e.type === "checkout.completed") await recordOnlineDonation(pool, { campaignId: cid, amountCents: e.amountCents, currency: e.currency, ...(e.customerName && { donorName: e.customerName }), ...(e.customerEmail && { donorEmail: e.customerEmail }), ref: e.checkoutId });
      else if (e.type === "refund.created" && e.amountCents > 0) await recordOnlineRefund(pool, { campaignId: cid, chargeId: e.checkoutId, totalRefundedCents: e.amountCents, currency: e.currency });
    });
    if (r.status !== 200) log({ level: r.status === 400 ? "warn" : "error", rid: c.get("rid"), msg: "stripe webhook not accepted", status: r.status });
    return c.json({ ok: r.status === 200 }, r.status);
  });

  if (webDist) {
    const serve = createStaticHandler({ root: webDist, https: publicOrigin.startsWith("https://") });
    app.on(["GET", "HEAD"], "*", async (c) => {
      const r = await serve(new URL(c.req.url).pathname, c.req.method);
      return r ? c.body(r.body as never, r.status as never, r.headers) : c.json({ error: { code: "not_found", message: "no such route" } }, 404);
    });
  }
  app.notFound((c) => c.json({ error: { code: "not_found", message: "no such route" } }, 404));

  app.onError((e, c) => {
    const send = (status: number, code: string, message: string, details?: unknown) =>
      c.json({ error: { code, message, ...(details ? { details } : {}) } }, status as never);
    if (e instanceof HttpError) return send(e.status, e.code, e.message);
    if (e instanceof BusyError) { c.header("retry-after", "5"); return send(503, "busy", "server is busy, try again shortly"); }
    if (e instanceof AuthError) return send(AUTH_STATUS[e.code] ?? 400, e.code, e.message);
    if (e instanceof ValidationError) return send(400, "validation_failed", "invalid request", e.issues);
    if (e instanceof NotFoundError || e instanceof SchoolNotFoundError) return send(404, "not_found", "not found");
    if (e instanceof RangeError) return send(400, "invalid_date", "date must be a real calendar date, YYYY-MM-DD");
    const pg = (e as { code?: string }).code;
    if (pg === "42501") return send(403, "forbidden", "not allowed");
    if (pg === "54000") return send(429, "too_many_invites", "too many open invitations; revoke some first");
    if (pg === "23505") return send(409, "conflict", "already exists");
    if (pg === "55006") return send(409, "last_owner", "an organisation needs at least one owner");
    if (pg === "55000") return send(409, "invalid_state", "not allowed in the current state");
    if (pg === "23503" || pg === "23514") return send(400, "invalid_value", "value rejected");
    if (pg === "P0002") return send(404, "not_found", "not found");
    // Never leak internals: log the detail with the request id, return a generic message.
    log({ level: "error", rid: c.get("rid"), msg: String((e as Error)?.message), stack: (e as Error)?.stack });
    return send(500, "internal", `unexpected error (request ${c.get("rid")})`);
  });

  return app;
}
