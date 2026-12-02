import { randomBytes } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDb } from "@platform/db";
import { AuthError, createAuth } from "../src/index.ts";
import { sha256 } from "../src/crypto.ts";
import { open } from "../src/crypto.ts";
import { base32Decode, stepOf, totpCode } from "../src/totp.ts";

let admin: pg.Client, pool: pg.Pool, close: () => Promise<void>;
let mails: { to: string; subject: string; text: string }[] = [];
let clock = 1_700_000_000_000;
const key = randomBytes(32);
let auth: ReturnType<typeof createAuth>;

const PW = "correct-horse-battery";
const tokenFrom = (text: string) => new URL(text.match(/https?:\S+/)![0]).searchParams.get("token")!;
const lastMail = () => mails[mails.length - 1]!;
const code = (e: unknown) => (e instanceof AuthError ? e.code : `not-auth-error:${e}`);
const fails = async (p: Promise<unknown>) => p.then(() => "no-error", code);

/** Sign up, verify email, log in. */
async function user(email: string) {
  await auth.signUp(email, PW);
  await auth.verifyEmail(tokenFrom(lastMail().text));
  return auth.login(email, PW);
}

beforeAll(async () => {
  ({ admin, pool, close } = await createTestDb("platform_test_auth"));
  auth = createAuth({
    pool, secretKey: key, baseUrl: "https://app.test", now: () => clock, cost: { N: 2 ** 12, r: 8, p: 1 },
    mailer: { send: async (m) => void mails.push(m) },
  });
});
afterAll(() => close());
beforeEach(() => { mails = []; });

describe("sign-up and email verification", () => {
  it("sends a verification link; login is refused until verified", async () => {
    await auth.signUp("New@Example.com ", PW);
    expect(mails).toHaveLength(1);
    expect(mails[0]!.to).toBe("new@example.com");
    expect(await fails(auth.login("new@example.com", PW))).toBe("email_not_verified");
    await auth.verifyEmail(tokenFrom(lastMail().text));
    const { token } = await auth.login("new@example.com", PW);
    expect((await auth.getSession(token))?.emailVerified).toBe(true);
  });
  it("verification tokens are single-use", async () => {
    await auth.signUp("once@example.com", PW);
    const t = tokenFrom(lastMail().text);
    await auth.verifyEmail(t);
    expect(await fails(auth.verifyEmail(t))).toBe("invalid_token");
  });
  it("signing up again with a VERIFIED address resolves identically and sends nothing (no enumeration)", async () => {
    await user("dup@example.com");
    mails = [];
    await expect(auth.signUp("dup@example.com", "another-long-password")).resolves.toBeUndefined();
    expect(mails).toHaveLength(0);
  });
  it("signing up again with an UNVERIFIED address re-sends the link, and the original password stays in force (no takeover)", async () => {
    await auth.signUp("resend@example.com", PW);
    mails = [];
    await expect(auth.signUp("resend@example.com", "attackers-own-password-1")).resolves.toBeUndefined();
    expect(mails).toHaveLength(1);
    await auth.verifyEmail(tokenFrom(lastMail().text));
    expect(await fails(auth.login("resend@example.com", "attackers-own-password-1"))).toBe("invalid_credentials");
    await expect(auth.login("resend@example.com", PW)).resolves.toHaveProperty("token");
  });
  it("the older verification link stops working once a new one is sent", async () => {
    await auth.signUp("twice@example.com", PW);
    const first = tokenFrom(lastMail().text);
    await auth.signUp("twice@example.com", PW);
    expect(await fails(auth.verifyEmail(first))).toBe("invalid_token");
    await expect(auth.verifyEmail(tokenFrom(lastMail().text))).resolves.toBeUndefined();
  });
  it("rejects bad email and weak password", async () => {
    expect(await fails(auth.signUp("not-an-email", PW))).toBe("invalid_email");
    expect(await fails(auth.signUp("w@example.com", "short"))).toBe("weak_password");
  });
});

describe("login, sessions and storage", () => {
  it("wrong password and unknown email fail identically", async () => {
    await user("real@example.com");
    expect(await fails(auth.login("real@example.com", "wrong-password-x"))).toBe("invalid_credentials");
    expect(await fails(auth.login("ghost@example.com", "wrong-password-x"))).toBe("invalid_credentials");
  });
  it("session lifecycle: valid, logout revokes", async () => {
    const { token } = await user("life@example.com");
    expect((await auth.getSession(token))?.mfaVerified).toBe(true);
    await auth.logout(token);
    expect(await auth.getSession(token)).toBeNull();
    expect(await auth.getSession("garbage")).toBeNull();
    expect(await auth.getSession("")).toBeNull();
  });
  it("sessions expire (absolute) and go idle", async () => {
    const a = await user("exp@example.com");
    await admin.query("update sessions set expires_at = now() - interval '1 second' where token_hash = $1", [sha256(a.token)]);
    expect(await auth.getSession(a.token)).toBeNull();
    const b = await auth.login("exp@example.com", PW);
    await admin.query("update sessions set last_seen_at = now() - interval '8 days' where token_hash = $1", [sha256(b.token)]);
    expect(await auth.getSession(b.token)).toBeNull();
  });
  it("never stores raw tokens or readable password hashes where org-mates can look", async () => {
    const { token } = await user("store@example.com");
    const all = JSON.stringify((await admin.query("select * from sessions")).rows) + JSON.stringify((await admin.query("select * from auth_tokens")).rows);
    expect(all).not.toContain(token);
    expect(JSON.stringify((await admin.query("select * from users")).rows)).not.toContain("scrypt$");
  });
  it("platform_app cannot read or write auth tables directly", async () => {
    for (const t of ["credentials", "sessions", "recovery_codes", "auth_tokens", "auth_throttle"])
      await expect(pool.query(`select * from ${t}`)).rejects.toMatchObject({ code: "42501" });
    await expect(pool.query("insert into users (email) values ('x@y.z')")).rejects.toMatchObject({ code: "42501" });
  });
  it("rehashes on login when cost has increased", async () => {
    await user("rehash@example.com");
    const strong = createAuth({ pool, secretKey: key, baseUrl: "x", mailer: { send: async () => {} }, cost: { N: 2 ** 13, r: 8, p: 1 } });
    await strong.login("rehash@example.com", PW);
    const h = (await admin.query("select password_hash from credentials c join users u on u.id=c.user_id where email='rehash@example.com'")).rows[0].password_hash;
    expect(h.startsWith("scrypt$8192$")).toBe(true);
  });
});

describe("lockout", () => {
  it("locks after 5 failures, even for the right password; unlocks after the window", async () => {
    await user("lock@example.com");
    for (let i = 0; i < 5; i++) expect(await fails(auth.login("lock@example.com", "nope-nope-nope"))).toBe("invalid_credentials");
    expect(await fails(auth.login("lock@example.com", PW))).toBe("locked");
    await admin.query("update auth_throttle set locked_until = now() - interval '1 second' where key = 'login:lock@example.com'");
    await expect(auth.login("lock@example.com", PW)).resolves.toHaveProperty("token");
  });
  it("lockout also applies to unknown emails (no enumeration)", async () => {
    for (let i = 0; i < 5; i++) await fails(auth.login("nobody@example.com", "nope-nope-nope"));
    expect(await fails(auth.login("nobody@example.com", "nope-nope-nope"))).toBe("locked");
  });
  it("a success clears earlier failures", async () => {
    await user("clear@example.com");
    for (let i = 0; i < 4; i++) await fails(auth.login("clear@example.com", "nope-nope-nope"));
    await auth.login("clear@example.com", PW);
    for (let i = 0; i < 4; i++) await fails(auth.login("clear@example.com", "nope-nope-nope"));
    await expect(auth.login("clear@example.com", PW)).resolves.toHaveProperty("token");
  });
});

describe("password reset and change", () => {
  it("unknown email: resolves, sends nothing", async () => {
    await expect(auth.requestPasswordReset("ghost2@example.com")).resolves.toBeUndefined();
    expect(mails).toHaveLength(0);
  });
  it("reset signs out all sessions, old password dies, link is single-use", async () => {
    const s1 = await user("reset@example.com");
    mails = [];
    await auth.requestPasswordReset("reset@example.com");
    const t = tokenFrom(lastMail().text);
    await auth.resetPassword(t, "brand-new-password-1");
    expect(await auth.getSession(s1.token)).toBeNull();
    expect(await fails(auth.login("reset@example.com", PW))).toBe("invalid_credentials");
    await expect(auth.login("reset@example.com", "brand-new-password-1")).resolves.toHaveProperty("token");
    expect(await fails(auth.resetPassword(t, "another-new-password-2"))).toBe("invalid_token");
  });
  it("a weak new password does not burn the link", async () => {
    await user("weak@example.com");
    await auth.requestPasswordReset("weak@example.com");
    const t = tokenFrom(lastMail().text);
    expect(await fails(auth.resetPassword(t, "short"))).toBe("weak_password");
    await expect(auth.resetPassword(t, "a-good-new-password")).resolves.toBeUndefined();
  });
  it("a newer reset link voids the older one; expired links are rejected", async () => {
    await user("two@example.com");
    await auth.requestPasswordReset("two@example.com");
    const old = tokenFrom(lastMail().text);
    await auth.requestPasswordReset("two@example.com");
    const fresh = tokenFrom(lastMail().text);
    expect(await fails(auth.resetPassword(old, "a-good-new-password"))).toBe("invalid_token");
    await admin.query("update auth_tokens set expires_at = now() - interval '1 second' where token_hash = $1", [sha256(fresh)]);
    expect(await fails(auth.resetPassword(fresh, "a-good-new-password"))).toBe("invalid_token");
  });
  it("change password keeps this session and revokes the others", async () => {
    const a = await user("chg@example.com");
    const b = await auth.login("chg@example.com", PW);
    expect(await fails(auth.changePassword(a.token, "not-my-password", "changed-password-1"))).toBe("invalid_credentials");
    await auth.changePassword(a.token, PW, "changed-password-1");
    expect(await auth.getSession(a.token)).not.toBeNull();
    expect(await auth.getSession(b.token)).toBeNull();
  });
});

describe("MFA (TOTP + recovery codes)", () => {
  async function enrolled(email: string) {
    const { token } = await user(email);
    const { secret } = await auth.mfa.beginEnroll(token);
    const raw = base32Decode(secret);
    const recovery = await auth.mfa.confirmEnroll(token, totpCode(raw, stepOf(clock)));
    return { token, raw, recovery };
  }
  const codeAt = (raw: Buffer, plusSteps: number) => totpCode(raw, stepOf(clock) + plusSteps);

  it("enrolment needs a valid code, returns 10 recovery codes, secret is sealed at rest", async () => {
    const { token } = await user("mfa1@example.com");
    const { secret, uri } = await auth.mfa.beginEnroll(token);
    expect(uri).toContain(`secret=${secret}`);
    expect(await fails(auth.mfa.confirmEnroll(token, "000000"))).toBe("mfa_invalid");
    const codes = await auth.mfa.confirmEnroll(token, totpCode(base32Decode(secret), stepOf(clock)));
    expect(codes).toHaveLength(10);
    const sealed = (await admin.query("select mfa_secret_sealed s from credentials where mfa_enabled_at is not null limit 1")).rows[0].s as string;
    expect(sealed).not.toContain(secret);
    expect(open(key, sealed).equals(base32Decode(secret))).toBe(true);
    const rc = (await admin.query("select count(*)::int n from recovery_codes")).rows[0].n;
    expect(rc).toBeGreaterThanOrEqual(10);
    expect(JSON.stringify((await admin.query("select * from recovery_codes")).rows)).not.toContain(codes[0]!.replace("-", ""));
  });
  it("after enrolment, new logins need a second factor", async () => {
    const { raw } = await enrolled("mfa2@example.com");
    const l = await auth.login("mfa2@example.com", PW);
    expect(l.mfaRequired).toBe(true);
    expect((await auth.getSession(l.token))?.mfaVerified).toBe(false);
    expect(await fails(auth.mfa.verify(l.token, "123456"))).toBe("mfa_invalid");
    await auth.mfa.verify(l.token, codeAt(raw, 1));
    expect((await auth.getSession(l.token))?.mfaVerified).toBe(true);
  });
  it("a TOTP code cannot be replayed", async () => {
    const { raw } = await enrolled("mfa3@example.com");
    const l1 = await auth.login("mfa3@example.com", PW);
    const c = codeAt(raw, 1);
    await auth.mfa.verify(l1.token, c);
    const l2 = await auth.login("mfa3@example.com", PW);
    expect(await fails(auth.mfa.verify(l2.token, c))).toBe("mfa_invalid");
  });
  it("a TOTP code used concurrently on two sessions succeeds exactly once (atomic replay guard)", async () => {
    const { raw } = await enrolled("mfa3b@example.com");
    const sessions = await Promise.all(Array.from({ length: 6 }, () => auth.login("mfa3b@example.com", PW)));
    const c = codeAt(raw, 1);
    const results = await Promise.all(sessions.map((l) => fails(auth.mfa.verify(l.token, c))));
    expect(results.filter((r) => r === "no-error")).toHaveLength(1);
  });
  it("recovery codes work once", async () => {
    const { recovery } = await enrolled("mfa4@example.com");
    const l1 = await auth.login("mfa4@example.com", PW);
    await auth.mfa.verify(l1.token, recovery[0]!.toLowerCase().replace("-", " "));
    const l2 = await auth.login("mfa4@example.com", PW);
    expect(await fails(auth.mfa.verify(l2.token, recovery[0]!))).toBe("mfa_invalid");
    await auth.mfa.verify(l2.token, recovery[1]!);
  });
  it("MFA guessing is rate-limited", async () => {
    await enrolled("mfa5@example.com");
    const l = await auth.login("mfa5@example.com", PW);
    for (let i = 0; i < 5; i++) expect(await fails(auth.mfa.verify(l.token, "000000"))).toBe("mfa_invalid");
    expect(await fails(auth.mfa.verify(l.token, "000000"))).toBe("locked");
  });
  it("cannot re-enrol over an active factor", async () => {
    const { token } = await enrolled("mfa6@example.com");
    expect(await fails(auth.mfa.beginEnroll(token))).toBe("mfa_state");
  });
  it("sessions are rejected after logout even when MFA verified", async () => {
    const { token } = await enrolled("mfa7@example.com");
    await auth.logout(token);
    expect(await fails(auth.mfa.verify(token, "123456"))).toBe("invalid_session");
  });
});

describe("housekeeping", () => {
  it("purge removes old expired sessions only", async () => {
    const live = await user("purge@example.com");
    const dead = await auth.login("purge@example.com", PW);
    await admin.query("update sessions set expires_at = now() - interval '30 days' where token_hash = $1", [sha256(dead.token)]);
    await auth.purgeExpired();
    expect((await admin.query("select count(*)::int n from sessions where token_hash = $1", [sha256(dead.token)])).rows[0].n).toBe(0);
    expect(await auth.getSession(live.token)).not.toBeNull();
  });
});

describe("email delivery", () => {
  const make = (over: object = {}) => {
    const errors: { kind: string; msg: string }[] = [];
    const sent: { to: string; subject: string; text: string }[] = [];
    const a = createAuth({
      pool, secretKey: key, baseUrl: "https://app.test", now: () => clock, cost: { N: 2 ** 12, r: 8, p: 1 },
      mailer: { send: async (m) => void sent.push(m) }, onMailError: (e, ctx) => void errors.push({ kind: ctx.kind, msg: String((e as Error).message) }), ...over,
    });
    return { a, errors, sent };
  };
  it("a mail server that is down does not break sign-up or password reset, and the caller cannot tell", async () => {
    const { a, errors } = make({ mailer: { send: async () => { throw new Error("SMTP unavailable") } } });
    await expect(a.signUp("down@example.com", PW)).resolves.toBeUndefined();
    await expect(a.requestPasswordReset("down@example.com")).resolves.toBeUndefined();
    expect(errors.map((e) => e.kind)).toEqual(["verify_email", "reset_password"]);
    expect(errors[0]!.msg).toBe("SMTP unavailable");
    // the account exists even though no mail went out; a later request can still deliver
    expect((await admin.query("select 1 from users where email = 'down@example.com'")).rowCount).toBe(1);
  });
  it("the default error handler never throws either", async () => {
    const { a } = make({ onMailError: undefined, mailer: { send: async () => { throw new Error("boom") } } });
    await expect(a.signUp("quiet@example.com", PW)).resolves.toBeUndefined();
  });
  it("at most 5 emails per address per hour; other addresses are unaffected; the caller still sees the same answer", async () => {
    const { a, sent } = make();
    await a.signUp("flood@example.com", PW);
    await a.signUp("other@example.com", PW);
    for (let i = 0; i < 9; i++) await expect(a.requestPasswordReset("flood@example.com")).resolves.toBeUndefined();
    expect(sent.filter((m) => m.to === "flood@example.com")).toHaveLength(5);
    expect(sent.filter((m) => m.to === "other@example.com")).toHaveLength(1);
  });
  it("uses the injected template and passes the locale through", async () => {
    const seen: unknown[] = [];
    const { a, sent } = make({ compose: (kind: string, v: { link: string; locale?: string }) => { seen.push([kind, v.locale]); return { subject: `S-${kind}-${v.locale}`, text: `T ${v.link}` }; } });
    await a.signUp("tpl@example.com", PW, "ar");
    await a.requestPasswordReset("tpl@example.com", "ur");
    expect(seen).toEqual([["verify_email", "ar"], ["reset_password", "ur"]]);
    expect(sent.map((m) => m.subject)).toEqual(["S-verify_email-ar", "S-reset_password-ur"]);
    expect(sent[0]!.text).toMatch(/^T https:\/\/app\.test\/verify-email\?token=/);
  });
  it("without a template the English default is used and the link is intact", async () => {
    const { a, sent } = make();
    await a.signUp("def@example.com", PW, "xx");
    expect(sent[0]).toMatchObject({ subject: "Verify your email" });
    expect(sent[0]!.text).toContain("https://app.test/verify-email?token=");
  });
});
