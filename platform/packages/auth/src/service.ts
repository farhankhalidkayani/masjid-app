import type { Pool } from "pg";
import { open, randomToken, seal, sha256 } from "./crypto.ts";
import { DEFAULT_COST, hashPassword, needsRehash, passwordProblem, verifyPassword, type ScryptCost } from "./password.ts";
import { base32Decode, base32Encode, newRecoveryCode, newTotpSecret, normalizeRecovery, otpauthUri, stepOf, verifyTotp } from "./totp.ts";

export type AuthErrorCode =
  | "invalid_credentials" | "locked" | "email_not_verified" | "invalid_token"
  | "invalid_session" | "weak_password" | "invalid_email" | "mfa_invalid" | "mfa_state";
export class AuthError extends Error {
  readonly code: AuthErrorCode;
  constructor(code: AuthErrorCode, detail?: string) { super(detail ? `${code}: ${detail}` : code); this.code = code; }
}

/** Implemented by the messaging package later; auth only needs to send plain text. */
export interface Mailer { send(m: { to: string; subject: string; text: string }): Promise<void> }

export interface AuthConfig {
  pool: Pool;               // must connect as platform_app
  mailer: Mailer;
  secretKey: Buffer;        // 32 bytes, seals TOTP secrets
  baseUrl: string;          // for links in emails
  /** Builds the email for a link; the API supplies localised templates. Defaults to English. */
  compose?: (kind: "verify_email" | "reset_password", v: { link: string; locale?: string }) => { subject: string; text: string };
  /** Called when sending an email fails. The caller still gets the same answer (no account enumeration, no broken sign-up). */
  onMailError?: (e: unknown, ctx: { kind: string }) => void;
  issuer?: string;
  cost?: ScryptCost;
  now?: () => number;       // ms, injectable for tests
  sessionTtlSecs?: number;  // absolute lifetime
  sessionIdleSecs?: number;
}

export interface Session { sessionId: string; userId: string; mfaEnabled: boolean; mfaVerified: boolean; emailVerified: boolean }

const MAX_FAILS = 5, LOCK_SECS = 15 * 60;
const MAIL_MAX = 5, MAIL_WINDOW_SECS = 3600; // at most 5 emails per address per hour, so we cannot be used to flood an inbox
const defaultCompose = (kind: "verify_email" | "reset_password", v: { link: string }) => kind === "verify_email"
  ? { subject: "Verify your email", text: `Verify your email: ${v.link}` }
  : { subject: "Reset your password", text: `Reset your password (valid 1 hour): ${v.link}` };
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const normEmail = (e: string) => e.trim().toLowerCase();

export function createAuth(cfg: AuthConfig) {
  const { pool, mailer } = cfg;
  const cost = cfg.cost ?? DEFAULT_COST;
  const now = cfg.now ?? Date.now;
  const ttl = cfg.sessionTtlSecs ?? 30 * 24 * 3600;
  const idle = cfg.sessionIdleSecs ?? 7 * 24 * 3600;
  const issuer = cfg.issuer ?? "Platform";
  const sql = async <T = any>(q: string, p: unknown[] = []) => (await pool.query(q, p)).rows as T[];
  // Equalises timing for unknown emails so response time doesn't reveal which accounts exist.
  let dummy: Promise<string> | undefined;
  const dummyHash = () => (dummy ??= hashPassword("not-a-real-password", cost));

  const locked = async (key: string) => (await sql("select auth_throttle_check($1) as t", [key]))[0].t !== null;
  const fail = (key: string) => sql("select auth_throttle_fail($1,$2,$3)", [key, MAX_FAILS, LOCK_SECS]);
  const clear = (key: string) => sql("select auth_throttle_reset($1)", [key]);

  /** Sends one email, never throwing and never more than MAIL_MAX per address per hour. */
  async function sendMail(to: string, kind: "verify_email" | "reset_password", link: string, locale?: string): Promise<void> {
    const key = `mail:${to}`;
    try {
      if (await locked(key)) return; // already got enough mail from us this hour: stay silent (same answer as always)
      await sql("select auth_throttle_fail($1,$2,$3)", [key, MAIL_MAX, MAIL_WINDOW_SECS]);
    } catch { /* throttle storage trouble must not break the flow */ }
    try {
      const m = (cfg.compose ?? defaultCompose)(kind, { link, ...(locale && { locale }) });
      await mailer.send({ to, ...m });
    } catch (e) {
      (cfg.onMailError ?? ((err, ctx) => console.error(JSON.stringify({ level: "error", msg: "email failed", kind: ctx.kind, error: String((err as Error)?.message) }))))(e, { kind });
    }
  }

  async function issueToken(userId: string, kind: "verify_email" | "reset_password", ttlSecs: number) {
    const t = randomToken();
    await sql("select auth_issue_token($1,$2,$3,$4)", [userId, kind, sha256(t), ttlSecs]);
    return t;
  }

  async function getSession(token: string): Promise<Session | null> {
    if (!token) return null;
    const r = (await sql("select * from auth_session_lookup($1,$2)", [sha256(token), idle]))[0];
    return r ? { sessionId: r.sid, userId: r.uid, mfaEnabled: r.mfa_on, mfaVerified: r.mfa_ok, emailVerified: r.email_ok } : null;
  }
  async function need(token: string) {
    const s = await getSession(token);
    if (!s) throw new AuthError("invalid_session");
    return s;
  }

  async function totpStep(userId: string, code: string): Promise<boolean> {
    const m = (await sql("select * from auth_mfa_get($1)", [userId]))[0];
    if (!m?.sealed || !m.enabled) return false;
    const step = verifyTotp(open(cfg.secretKey, m.sealed), code, now(), Number(m.last_step));
    return step !== null && (await sql("select auth_mfa_use_step($1,$2) as ok", [userId, step]))[0].ok;
  }

  return {
    getSession,

    /** Always resolves the same way whether or not the email is already registered. */
    async signUp(emailRaw: string, password: string, locale?: string): Promise<void> {
      const email = normEmail(emailRaw);
      if (!EMAIL.test(email) || email.length > 254) throw new AuthError("invalid_email");
      const problem = passwordProblem(password, email);
      if (problem) throw new AuthError("weak_password", problem);
      const id = (await sql("select auth_signup($1,$2) as id", [email, await hashPassword(password, cost)]))[0].id as string | null;
      if (!id) {
        // Already registered. If they never verified, send a fresh link (their password is NOT changed, so this cannot be used to take the account over).
        const c = (await sql("select * from auth_get_credentials($1)", [email]))[0];
        if (c && !c.email_ok) await sendMail(email, "verify_email", `${cfg.baseUrl}/verify-email?token=${await issueToken(c.uid, "verify_email", 24 * 3600)}`, locale);
        return;
      }
      const t = await issueToken(id, "verify_email", 24 * 3600);
      await sendMail(email, "verify_email", `${cfg.baseUrl}/verify-email?token=${t}`, locale);
    },

    async verifyEmail(token: string): Promise<void> {
      const uid = (await sql("select auth_consume_token('verify_email',$1) as u", [sha256(token)]))[0].u;
      if (!uid) throw new AuthError("invalid_token");
      await sql("select auth_mark_verified($1)", [uid]);
    },

    async login(emailRaw: string, password: string, userAgent?: string): Promise<{ token: string; mfaRequired: boolean }> {
      const email = normEmail(emailRaw), key = `login:${email}`;
      if (await locked(key)) throw new AuthError("locked");
      const c = (await sql("select * from auth_get_credentials($1)", [email]))[0];
      const ok = await verifyPassword(password, c?.pw_hash ?? (await dummyHash()));
      if (!c || !ok) { await fail(key); throw new AuthError("invalid_credentials"); }
      await clear(key);
      if (!c.email_ok) throw new AuthError("email_not_verified");
      if (needsRehash(c.pw_hash, cost)) await sql("select auth_rehash($1,$2)", [c.uid, await hashPassword(password, cost)]);
      const token = randomToken();
      await sql("select auth_create_session($1,$2,$3,$4,$5)", [c.uid, sha256(token), !c.mfa_on, ttl, userAgent ?? null]);
      return { token, mfaRequired: c.mfa_on };
    },

    async logout(token: string): Promise<void> {
      await sql("select auth_revoke_session($1)", [sha256(token)]);
    },

    /** Always resolves the same way; only registered emails receive mail. */
    async requestPasswordReset(emailRaw: string, locale?: string): Promise<void> {
      const email = normEmail(emailRaw);
      const c = (await sql("select * from auth_get_credentials($1)", [email]))[0];
      if (!c) return;
      const t = await issueToken(c.uid, "reset_password", 3600);
      await sendMail(email, "reset_password", `${cfg.baseUrl}/reset-password?token=${t}`, locale);
    },

    /** Consumes the token, sets the password and signs out every session. */
    async resetPassword(token: string, newPassword: string): Promise<void> {
      const hash = sha256(token);
      const peeked = (await sql("select auth_peek_token('reset_password',$1) as u", [hash]))[0].u as string | null;
      if (!peeked) throw new AuthError("invalid_token");
      const email = (await sql("select auth_user_email($1) as e", [peeked]))[0].e as string;
      const problem = passwordProblem(newPassword, email); // checked before consuming, so a weak password doesn't burn the link
      if (problem) throw new AuthError("weak_password", problem);
      const uid = (await sql("select auth_consume_token('reset_password',$1) as u", [hash]))[0].u as string | null;
      if (!uid) throw new AuthError("invalid_token");
      await sql("select auth_set_password($1,$2)", [uid, await hashPassword(newPassword, cost)]);
      await sql("select auth_mark_verified($1)", [uid]);
      await clear(`login:${email}`);
    },

    /** Keeps the current session, signs out all others. */
    async changePassword(token: string, oldPassword: string, newPassword: string): Promise<void> {
      const s = await need(token);
      const c = (await sql("select * from auth_get_credentials_by_user($1)", [s.userId]))[0];
      if (!(await verifyPassword(oldPassword, c.pw_hash))) throw new AuthError("invalid_credentials");
      const email = (await sql("select auth_user_email($1) as e", [s.userId]))[0].e as string;
      const problem = passwordProblem(newPassword, email);
      if (problem) throw new AuthError("weak_password", problem);
      await sql("select auth_set_password($1,$2,$3)", [s.userId, await hashPassword(newPassword, cost), s.sessionId]);
    },

    mfa: {
      async beginEnroll(token: string): Promise<{ secret: string; uri: string }> {
        const s = await need(token);
        const secret = newTotpSecret();
        if (!(await sql("select auth_mfa_begin($1,$2) as ok", [s.userId, seal(cfg.secretKey, secret)]))[0].ok) throw new AuthError("mfa_state", "already enabled");
        const email = (await sql("select auth_user_email($1) as e", [s.userId]))[0].e as string;
        const b32 = base32Encode(secret);
        return { secret: b32, uri: otpauthUri(b32, email, issuer) };
      },

      /** Returns recovery codes. They are shown once and stored only as hashes. */
      async confirmEnroll(token: string, code: string): Promise<string[]> {
        const s = await need(token);
        const m = (await sql("select * from auth_mfa_get($1)", [s.userId]))[0];
        if (!m?.sealed || m.enabled) throw new AuthError("mfa_state");
        const step = verifyTotp(open(cfg.secretKey, m.sealed), code, now());
        if (step === null) throw new AuthError("mfa_invalid");
        const codes = Array.from({ length: 10 }, newRecoveryCode);
        const ok = (await sql("select auth_mfa_enable($1,$2,$3) as ok", [s.userId, step, codes.map((c) => sha256(normalizeRecovery(c)))]))[0].ok;
        if (!ok) throw new AuthError("mfa_state");
        return codes;
      },

      /** Accepts a 6-digit code or a recovery code; upgrades the session to mfaVerified. Rate-limited. */
      async verify(token: string, code: string): Promise<void> {
        const s = await need(token);
        if (!s.mfaEnabled) throw new AuthError("mfa_state");
        if (s.mfaVerified) return;
        const key = `mfa:${s.userId}`;
        if (await locked(key)) throw new AuthError("locked");
        const c = code.trim();
        const ok = /^\d{6}$/.test(c)
          ? await totpStep(s.userId, c)
          : (await sql("select auth_use_recovery($1,$2) as ok", [s.userId, sha256(normalizeRecovery(c))]))[0].ok;
        if (!ok) { await fail(key); throw new AuthError("mfa_invalid"); }
        await clear(key);
        await sql("select auth_session_mfa_ok($1)", [sha256(token)]);
      },
    },

    purgeExpired: () => sql("select auth_purge()"),
  };
}
