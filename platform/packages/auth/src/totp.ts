import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

const ALPHA = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Encode(buf: Buffer): string {
  let bits = 0, val = 0, out = "";
  for (const b of buf) {
    val = (val << 8) | b; bits += 8;
    while (bits >= 5) { out += ALPHA[(val >>> (bits - 5)) & 31]; bits -= 5; }
  }
  return bits ? out + ALPHA[(val << (5 - bits)) & 31] : out;
}

export function base32Decode(s: string): Buffer {
  let bits = 0, val = 0;
  const out: number[] = [];
  for (const ch of s.replace(/=+$/, "").toUpperCase()) {
    const i = ALPHA.indexOf(ch);
    if (i < 0) throw new Error("bad base32");
    val = (val << 5) | i; bits += 5;
    if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

export const newTotpSecret = () => randomBytes(20);
export const stepOf = (ms: number, period = 30) => Math.floor(ms / 1000 / period);

/** RFC 4226 HOTP over the RFC 6238 time step. SHA-1 is the authenticator-app standard. */
export function totpCode(secret: Buffer, step: number, digits = 6): string {
  const ctr = Buffer.alloc(8);
  ctr.writeBigUInt64BE(BigInt(step));
  const h = createHmac("sha1", secret).update(ctr).digest();
  const o = h[19]! & 15;
  const bin = ((h[o]! & 0x7f) << 24) | (h[o + 1]! << 16) | (h[o + 2]! << 8) | h[o + 3]!;
  return String(bin % 10 ** digits).padStart(digits, "0");
}

/** Returns the matched step (accepts +/- `window` steps) only if it is newer than `lastStep` (replay guard). */
export function verifyTotp(secret: Buffer, code: string, nowMs: number, lastStep = 0, window = 1): number | null {
  const now = stepOf(nowMs);
  let hit: number | null = null;
  for (let s = now - window; s <= now + window; s++) {
    const a = Buffer.from(code), b = Buffer.from(totpCode(secret, s));
    if (a.length === b.length && timingSafeEqual(a, b) && s > lastStep) hit = s;
  }
  return hit;
}

export const otpauthUri = (secretB32: string, account: string, issuer: string) =>
  `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(account)}?secret=${secretB32}&issuer=${encodeURIComponent(issuer)}&digits=6&period=30`;

/** 10 chars of base32 (50 bits), shown as XXXXX-XXXXX. */
export function newRecoveryCode(): string {
  const raw = base32Encode(randomBytes(7)).slice(0, 10);
  return `${raw.slice(0, 5)}-${raw.slice(5)}`;
}
export const normalizeRecovery = (c: string) => c.replace(/[\s-]/g, "").toUpperCase();
