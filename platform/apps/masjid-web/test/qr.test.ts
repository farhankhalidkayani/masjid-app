import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { blockLayout, encodeQr, functionModules, MAX_BYTES, penalty, qrPath } from "../src/qr.ts";

// --- an independent reader, written from the specification, that does not share code with the encoder ---------------
const EXP = new Uint8Array(512), LOG = new Uint8Array(256);
{ let x = 1; for (let i = 0; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 0x100) x ^= 0x11d; } for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255]!; }
const gmul = (a: number, b: number) => (a && b ? EXP[LOG[a]! + LOG[b]!]! : 0);
const MASK = [(x: number, y: number) => (x + y) % 2 === 0, (_x: number, y: number) => y % 2 === 0, (x: number) => x % 3 === 0, (x: number, y: number) => (x + y) % 3 === 0,
  (x: number, y: number) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0, (x: number, y: number) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x: number, y: number) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0, (x: number, y: number) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0];

function readBack(q: ReturnType<typeof encodeQr>): { bytes: number[]; syndromesOk: boolean } {
  const n = q.size, fn = functionModules(q.version), bits: number[] = [];
  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < n; vert++) for (let j = 0; j < 2; j++) {
      const x = right - j, y = ((right + 1) & 2) === 0 ? n - 1 - vert : vert;
      if (!fn[y]![x]) bits.push((q.modules[y]![x]! !== MASK[q.mask]!(x, y)) ? 1 : 0); // undo the mask
    }
  }
  const cw: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) cw.push(parseInt(bits.slice(i, i + 8).join(""), 2));
  const { ec, dataBlocks } = blockLayout(q.version);
  const blocks: number[][] = dataBlocks.map(() => []), eblocks: number[][] = dataBlocks.map(() => []);
  let at = 0;
  for (let i = 0; i < Math.max(...dataBlocks); i++) for (let b = 0; b < blocks.length; b++) if (i < dataBlocks[b]!) blocks[b]!.push(cw[at++]!);
  for (let i = 0; i < ec; i++) for (let b = 0; b < blocks.length; b++) eblocks[b]!.push(cw[at++]!);
  let ok = at === cw.length;
  for (let b = 0; b < blocks.length; b++) { // a valid Reed-Solomon codeword has zero syndromes
    const word = [...blocks[b]!, ...eblocks[b]!];
    for (let s = 0; s < ec; s++) { let acc = 0; for (const c of word) acc = gmul(acc, EXP[s]!) ^ c; if (acc !== 0) ok = false; }
  }
  const stream = blocks.flat().flatMap((c) => Array.from({ length: 8 }, (_, i) => (c >>> (7 - i)) & 1));
  const take = (n2: number, from: number) => parseInt(stream.slice(from, from + n2).join("") || "0", 2);
  if (take(4, 0) !== 0b0100) return { bytes: [], syndromesOk: false }; // not byte mode
  const ccBits = q.version < 10 ? 8 : 16, len = take(ccBits, 4);
  const bytes = Array.from({ length: len }, (_, i) => take(8, 4 + ccBits + 8 * i));
  return { bytes, syndromesOk: ok };
}

/** BCH(15,5) format codes for level M, computed by plain polynomial long division. */
const formatCode = (mask: number) => { const data = mask; let v = data << 10; for (let i = 14; i >= 10; i--) if ((v >>> i) & 1) v ^= 0x537 << (i - 10); return ((data << 10) | v) ^ 0x5412; };
const versionCode = (ver: number) => { let v = ver << 12; for (let i = 17; i >= 12; i--) if ((v >>> i) & 1) v ^= 0x1f25 << (i - 12); return (ver << 12) | v; };
const bitsOf = (n: number, w: number) => Array.from({ length: w }, (_, i) => (n >>> i) & 1);

const CAPACITY_M = [14, 26, 42, 62, 84, 106, 122, 152, 180, 213]; // byte-mode capacity per version at level M (ISO 18004 table)
const text = (len: number) => Array.from({ length: len }, (_, i) => String.fromCharCode(33 + ((i * 7 + 3) % 90))).join("");

describe("capacity and version selection", () => {
  it("matches the standard's byte capacity for every version at level M", () => {
    CAPACITY_M.forEach((cap, i) => {
      expect(encodeQr(text(cap)).version, `${cap} bytes`).toBe(i + 1);
      if (i < 9) expect(encodeQr(text(cap + 1)).version, `${cap + 1} bytes`).toBe(i + 2);
    });
    expect(MAX_BYTES).toBe(213);
  });
  it("symbol size is 4v+17", () => { for (let v = 1; v <= 10; v++) expect(encodeQr(text(CAPACITY_M[v - 1]!)).size).toBe(4 * v + 17); });
  it("refuses text that does not fit, with a clear error (never a corrupt symbol)", () => {
    expect(() => encodeQr(text(214))).toThrow(RangeError);
    expect(() => encodeQr(text(214))).toThrow(/too long/);
    expect(() => encodeQr("ع".repeat(110))).toThrow(RangeError); // 220 UTF-8 bytes
  });
  it("empty text still makes a valid version-1 symbol", () => {
    const q = encodeQr("");
    expect(q.version).toBe(1);
    expect(readBack(q)).toEqual({ bytes: [], syndromesOk: true });
  });
});

describe("independent read-back: error correction, interleaving and the bit stream are all consistent", () => {
  it("every length from 0 to 213 reads back to exactly the same bytes with zero Reed-Solomon syndromes", () => {
    for (let len = 0; len <= 213; len++) {
      const t = text(len), r = readBack(encodeQr(t));
      expect(r.syndromesOk, `len ${len}`).toBe(true);
      expect(r.bytes, `len ${len}`).toEqual([...new TextEncoder().encode(t)]);
    }
  });
  it("all eight masks, at several versions, produce a readable symbol", () => {
    for (const len of [5, 20, 60, 110, 150, 200]) for (let m = 0; m < 8; m++) {
      const t = text(len), q = encodeQr(t, m), r = readBack(q);
      expect(q.mask).toBe(m);
      expect([r.syndromesOk, r.bytes.length === len]).toEqual([true, true]);
    }
  });
  it("Arabic, Urdu, accents and emoji are encoded as UTF-8", () => {
    for (const t of ["تحقق من بريدك الإلكتروني", "اپنے ای میل کی تصدیق کریں", "Café ☕ résumé", "混合 mixed текст"]) expect(readBack(encodeQr(t)).bytes).toEqual([...new TextEncoder().encode(t)]);
  });
  it("a realistic two-factor link", () => {
    const uri = "otpauth://totp/Platform:aisha%40example.org?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP&issuer=Platform&digits=6&period=30";
    const q = encodeQr(uri);
    expect(q.version).toBe(7);
    expect(new TextDecoder().decode(new Uint8Array(readBack(q).bytes))).toBe(uri);
  });
});

describe("fixed patterns", () => {
  const sample = (v: number) => encodeQr(text(CAPACITY_M[v - 1]!));
  it.each([1, 2, 6, 7, 10])("version %i: finder patterns, separators, timing, alignment and the dark module", (v) => {
    const q = sample(v), n = q.size, m = q.modules;
    const finder = (ox: number, oy: number) => {
      for (let dy = 0; dy < 7; dy++) for (let dx = 0; dx < 7; dx++) {
        const d = Math.max(Math.abs(dx - 3), Math.abs(dy - 3));
        expect(m[oy + dy]![ox + dx], `finder ${ox},${oy} at ${dx},${dy}`).toBe(d !== 2);
      }
    };
    finder(0, 0); finder(n - 7, 0); finder(0, n - 7);
    for (let i = 0; i < 8; i++) { expect(m[7]![i]).toBe(false); expect(m[i]![7]).toBe(false); expect(m[7]![n - 1 - i]).toBe(false); expect(m[i]![n - 8]).toBe(false); expect(m[n - 8]![i]).toBe(false); expect(m[n - 1 - i]![7]).toBe(false); }
    for (let i = 8; i < n - 8; i++) { expect(m[6]![i]).toBe(i % 2 === 0); expect(m[i]![6]).toBe(i % 2 === 0); }
    expect(m[n - 8]![8]).toBe(true);
    if (v >= 2) { const c = n - 7; for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) expect(m[c + dy]![c + dx], `alignment ${dx},${dy}`).toBe(Math.max(Math.abs(dx), Math.abs(dy)) !== 1); }
  });
  it("format information: both copies carry the valid BCH code for the chosen mask", () => {
    for (let mask = 0; mask < 8; mask++) {
      const q = encodeQr(text(30), mask), n = q.size, m = q.modules, want = bitsOf(formatCode(mask), 15);
      const copy1 = [m[0]![8], m[1]![8], m[2]![8], m[3]![8], m[4]![8], m[5]![8], m[7]![8], m[8]![8], m[8]![7], m[8]![5], m[8]![4], m[8]![3], m[8]![2], m[8]![1], m[8]![0]].map(Number);
      const copy2 = [m[8]![n - 1], m[8]![n - 2], m[8]![n - 3], m[8]![n - 4], m[8]![n - 5], m[8]![n - 6], m[8]![n - 7], m[8]![n - 8], m[n - 7]![8], m[n - 6]![8], m[n - 5]![8], m[n - 4]![8], m[n - 3]![8], m[n - 2]![8], m[n - 1]![8]].map(Number);
      void copy1; void copy2;
      // read by coordinates as the standard defines (x = column, y = row)
      const at = (x: number, y: number) => (m[y]![x] ? 1 : 0);
      const c1 = [at(8, 0), at(8, 1), at(8, 2), at(8, 3), at(8, 4), at(8, 5), at(8, 7), at(8, 8), at(7, 8), at(5, 8), at(4, 8), at(3, 8), at(2, 8), at(1, 8), at(0, 8)];
      const c2 = [at(n - 1, 8), at(n - 2, 8), at(n - 3, 8), at(n - 4, 8), at(n - 5, 8), at(n - 6, 8), at(n - 7, 8), at(n - 8, 8), at(8, n - 7), at(8, n - 6), at(8, n - 5), at(8, n - 4), at(8, n - 3), at(8, n - 2), at(8, n - 1)];
      expect(c1, `mask ${mask} copy 1`).toEqual(want);
      expect(c2, `mask ${mask} copy 2`).toEqual(want);
    }
  });
  it("version information (versions 7 and up): both copies carry the valid BCH code", () => {
    for (const v of [7, 8, 9, 10]) {
      const q = sample(v), n = q.size, want = bitsOf(versionCode(v), 18);
      const a = Array.from({ length: 18 }, (_, i) => (q.modules[Math.floor(i / 3)]![n - 11 + (i % 3)] ? 1 : 0));
      const b = Array.from({ length: 18 }, (_, i) => (q.modules[n - 11 + (i % 3)]![Math.floor(i / 3)] ? 1 : 0));
      expect(a, `v${v} top-right`).toEqual(want);
      expect(b, `v${v} bottom-left`).toEqual(want);
    }
  });
});

describe("mask selection", () => {
  it("the chosen mask has the lowest penalty of all eight", () => {
    for (const t of ["HELLO WORLD", text(40), text(120), "otpauth://totp/Platform:user%40example.com?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP&issuer=Platform"]) {
      const chosen = penalty(encodeQr(t).modules);
      for (let m = 0; m < 8; m++) expect(chosen).toBeLessThanOrEqual(penalty(encodeQr(t, m).modules));
    }
  });
  it("penalty rules: an all-dark symbol scores exactly the analytic total, a checkerboard scores 0", () => {
    const n = 21, all = Array.from({ length: n }, () => Array<boolean>(n).fill(true));
    expect(penalty(all)).toBe(2 * n * 3 + 2 * n * (n - 5) + 3 * (n - 1) ** 2 + 100); // runs (3+(n-5) per line) + 2x2 blocks + proportion
    const board = Array.from({ length: n }, (_, y) => Array.from({ length: n }, (_, x) => (x + y) % 2 === 0));
    expect(penalty(board)).toBe(0);
  });
  it("is deterministic", () => { expect(encodeQr(text(80))).toEqual(encodeQr(text(80))); });
});

describe("golden symbols (these exact images were decoded correctly by an independent decoder, OpenCV, when the encoder was written)", () => {
  const hash = (t: string) => { const q = encodeQr(t); return `v${q.version} mask${q.mask} ${createHash("sha256").update(q.modules.map((r) => r.map((b) => (b ? 1 : 0)).join("")).join("\n")).digest("hex").slice(0, 16)}`; };
  it("HELLO WORLD", () => expect(hash("HELLO WORLD")).toBe("v1 mask4 2d21897bf5a7ac60"));
  it("https://example.com", () => expect(hash("https://example.com")).toBe("v2 mask2 74d9360c7e51b43c"));
  it("a two-factor link", () => expect(hash("otpauth://totp/Platform:user%40example.com?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP&issuer=Platform&digits=6&period=30")).toBe("v7 mask4 1727c78bd7f89c3b"));
  it("Arabic text", () => expect(hash("تحقق من بريدك الإلكتروني")).toBe("v4 mask4 e1c864e6feae97d4"));
});

describe("SVG path", () => {
  it("covers exactly the dark modules, offset by the quiet zone", () => {
    const q = encodeQr("HELLO WORLD"), d = qrPath(q, 4);
    let area = 0, minX = Infinity, minY = Infinity, maxX = 0, maxY = 0;
    for (const m of d.matchAll(/M(\d+) (\d+)h(\d+)v1h-\d+z/g)) { const [x, y, w] = [Number(m[1]), Number(m[2]), Number(m[3])]; area += w; minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x + w); maxY = Math.max(maxY, y + 1); }
    expect(area).toBe(q.modules.flat().filter(Boolean).length);
    expect([minX, minY]).toEqual([4, 4]);
    expect([maxX, maxY]).toEqual([4 + q.size, 4 + q.size]);
  });
  it("is plain path syntax only (nothing from user text can end up in it)", () => {
    expect(qrPath(encodeQr('"><script>alert(1)</script>'))).toMatch(/^(M\d+ \d+h\d+v1h-\d+z)+$/);
  });
});
