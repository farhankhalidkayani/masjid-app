import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { open, seal } from "../src/crypto.ts";
import { hashPassword, needsRehash, passwordProblem, verifyPassword } from "../src/password.ts";
import { base32Decode, base32Encode, newRecoveryCode, stepOf, totpCode, verifyTotp } from "../src/totp.ts";

const cheap = { N: 2 ** 12, r: 8, p: 1 };

describe("password hashing", () => {
  it("verifies the right password and rejects others", async () => {
    const h = await hashPassword("correct horse battery", cheap);
    expect(h.startsWith("scrypt$4096$8$1$")).toBe(true);
    expect(await verifyPassword("correct horse battery", h)).toBe(true);
    expect(await verifyPassword("correct horse batterz", h)).toBe(false);
  });
  it("salts: same password hashes differently", async () => {
    expect(await hashPassword("same-password-1", cheap)).not.toBe(await hashPassword("same-password-1", cheap));
  });
  it("malformed stored hash never verifies", async () => {
    expect(await verifyPassword("x", "garbage")).toBe(false);
    expect(await verifyPassword("x", "scrypt$1$2")).toBe(false);
  });
  it("flags weaker params for rehash", async () => {
    const h = await hashPassword("whatever-long-1", cheap);
    expect(needsRehash(h, cheap)).toBe(false);
    expect(needsRehash(h, { N: 2 ** 13, r: 8, p: 1 })).toBe(true);
    expect(needsRehash("junk")).toBe(true);
  });
  it("unicode-normalises (NFKC)", async () => {
    const h = await hashPassword("passéword-long", cheap);
    expect(await verifyPassword("passéword-long", h)).toBe(true);
  });
  it("policy", () => {
    expect(passwordProblem("short", "a@b.co")).not.toBeNull();
    expect(passwordProblem("a@b.co".padEnd(12, "x"), "a@b.co")).toBeNull();
    expect(passwordProblem("A@B.CO", "a@b.co")).not.toBeNull();
    expect(passwordProblem("x".repeat(129), "a@b.co")).not.toBeNull();
    expect(passwordProblem("a-long-enough-pass", "a@b.co")).toBeNull();
  });
});

describe("TOTP (RFC 6238 vectors, SHA-1, secret '12345678901234567890')", () => {
  const secret = Buffer.from("12345678901234567890");
  it("matches the 8-digit RFC vectors", () => {
    expect(totpCode(secret, stepOf(59_000), 8)).toBe("94287082");
    expect(totpCode(secret, stepOf(1111111109_000), 8)).toBe("07081804");
    expect(totpCode(secret, stepOf(1234567890_000), 8)).toBe("89005924");
  });
  it("6-digit code is the tail of the 8-digit one", () => {
    expect(totpCode(secret, stepOf(59_000))).toBe("287082");
  });
  it("accepts +/- one step, rejects two", () => {
    const t = 1_700_000_000_000;
    const code = totpCode(secret, stepOf(t));
    expect(verifyTotp(secret, code, t + 29_000)).toBe(stepOf(t));
    expect(verifyTotp(secret, code, t + 30_000 + 1)).not.toBeNull(); // 1 step ahead still in window
    expect(verifyTotp(secret, code, t + 95_000)).toBeNull();
  });
  it("replay: a step at or below lastStep is rejected", () => {
    const t = 1_700_000_000_000, step = stepOf(t);
    expect(verifyTotp(secret, totpCode(secret, step), t, step)).toBeNull();
    expect(verifyTotp(secret, totpCode(secret, step), t, step - 1)).toBe(step);
  });
  it("base32 round-trips", () => {
    for (let n = 0; n < 30; n++) { const b = randomBytes(n); expect(base32Decode(base32Encode(b))).toEqual(b); }
    expect(base32Encode(Buffer.from("foobar"))).toBe("MZXW6YTBOI");
  });
  it("recovery codes look right and are unique", () => {
    const s = new Set(Array.from({ length: 200 }, newRecoveryCode));
    expect(s.size).toBe(200);
    expect([...s][0]).toMatch(/^[A-Z2-7]{5}-[A-Z2-7]{5}$/);
  });
});

describe("seal/open", () => {
  const key = randomBytes(32);
  it("round-trips", () => expect(open(key, seal(key, Buffer.from("secret"))).toString()).toBe("secret"));
  it("rejects tampering and the wrong key", () => {
    const s = seal(key, Buffer.from("secret"));
    const parts = s.split(".");
    parts[3] = Buffer.from("tampered").toString("base64url");
    expect(() => open(key, parts.join("."))).toThrow();
    expect(() => open(randomBytes(32), s)).toThrow();
  });
});
