import { randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from "node:crypto";
import { createGate } from "./gate.ts";

export interface ScryptCost { N: number; r: number; p: number }
/** OWASP minimum for scrypt. Switch to Argon2id (node:crypto.argon2) once we run Node >= 24.7; the stored prefix makes that a rolling upgrade. */
export const DEFAULT_COST: ScryptCost = { N: 2 ** 17, r: 8, p: 1 };

// At most 4 hashes at once (~0.5 GB), 64 waiting; more is rejected as "busy" rather than risking out-of-memory.
const gate = createGate(4, 64);
const derive = (pw: string, salt: Buffer, c: ScryptCost) => gate(() =>
  new Promise<Buffer>((res, rej) => {
    const o: ScryptOptions = { N: c.N, r: c.r, p: c.p, maxmem: 256 * c.N * c.r };
    scrypt(pw.normalize("NFKC"), salt, 32, o, (e, k) => (e ? rej(e) : res(k)));
  }));

export async function hashPassword(pw: string, c: ScryptCost = DEFAULT_COST): Promise<string> {
  const salt = randomBytes(16);
  return ["scrypt", c.N, c.r, c.p, salt.toString("base64"), (await derive(pw, salt, c)).toString("base64")].join("$");
}

function parse(stored: string) {
  const [alg, N, r, p, salt, key] = stored.split("$");
  if (alg !== "scrypt" || !N || !r || !p || !salt || !key) return null;
  return { cost: { N: +N, r: +r, p: +p }, salt: Buffer.from(salt, "base64"), key: Buffer.from(key, "base64") };
}

export async function verifyPassword(pw: string, stored: string): Promise<boolean> {
  const s = parse(stored);
  if (!s) return false;
  const k = await derive(pw, s.salt, s.cost);
  return k.length === s.key.length && timingSafeEqual(k, s.key);
}

export function needsRehash(stored: string, c: ScryptCost = DEFAULT_COST): boolean {
  const s = parse(stored);
  return !s || s.cost.N < c.N || s.cost.r < c.r || s.cost.p < c.p;
}

/** Length over composition rules (NIST 800-63B). ponytail: no breached-password list; add one if abuse appears. */
export function passwordProblem(pw: string, email: string): string | null {
  if (pw.length < 10) return "at least 10 characters";
  if (pw.length > 128) return "at most 128 characters";
  if (pw.toLowerCase() === email.toLowerCase()) return "must not equal your email";
  return null;
}
