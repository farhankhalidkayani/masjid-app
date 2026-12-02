// QR Code encoder (ISO/IEC 18004), written in-house to avoid a dependency (ADR 0001).
// Byte mode, error-correction level M, versions 1-10 (up to 213 bytes): enough for any otpauth:// link.
// Verified against an independent decoder (see test/qr.test.ts and ADR 0013).

type Block = readonly [count: number, data: number];
interface VersionInfo { ec: number; blocks: readonly Block[] }

/** Level M: error-correction codewords per block and the blocks (count x data codewords), versions 1..10. */
const M_TABLE: Record<number, VersionInfo> = {
  1: { ec: 10, blocks: [[1, 16]] }, 2: { ec: 16, blocks: [[1, 28]] }, 3: { ec: 26, blocks: [[1, 44]] }, 4: { ec: 18, blocks: [[2, 32]] },
  5: { ec: 24, blocks: [[2, 43]] }, 6: { ec: 16, blocks: [[4, 27]] }, 7: { ec: 18, blocks: [[4, 31]] }, 8: { ec: 22, blocks: [[2, 38], [2, 39]] },
  9: { ec: 22, blocks: [[3, 36], [2, 37]] }, 10: { ec: 26, blocks: [[4, 43], [1, 44]] },
};
const ALIGN: Record<number, number[]> = { 1: [], 2: [6, 18], 3: [6, 22], 4: [6, 26], 5: [6, 30], 6: [6, 34], 7: [6, 22, 38], 8: [6, 24, 42], 9: [6, 26, 46], 10: [6, 28, 50] };
const REMAINDER_BITS: Record<number, number> = { 1: 0, 2: 7, 3: 7, 4: 7, 5: 7, 6: 7, 7: 0, 8: 0, 9: 0, 10: 0 };
export const MAX_BYTES = 213; // version 10, level M: 216 data codewords minus the 4-bit mode and 16-bit length header

// --- Reed-Solomon over GF(256), primitive polynomial x^8 + x^4 + x^3 + x^2 + 1 (0x11D)
const EXP = new Uint8Array(512), LOG = new Uint8Array(256);
{ let x = 1; for (let i = 0; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 0x100) x ^= 0x11d; } for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255]!; }
const mul = (a: number, b: number) => (a === 0 || b === 0 ? 0 : EXP[LOG[a]! + LOG[b]!]!);

function generator(deg: number): number[] {
  let g = [1];
  for (let i = 0; i < deg; i++) {
    const next = new Array<number>(g.length + 1).fill(0);
    g.forEach((c, j) => { next[j] = next[j]! ^ c; next[j + 1] = next[j + 1]! ^ mul(c, EXP[i]!); });
    g = next;
  }
  return g; // highest degree first, leading coefficient 1
}
function rsRemainder(data: number[], ecLen: number): number[] {
  const g = generator(ecLen), r = new Array<number>(ecLen).fill(0);
  for (const b of data) {
    const f = b ^ r.shift()!;
    r.push(0);
    if (f) for (let i = 0; i < ecLen; i++) r[i]! ^= mul(g[i + 1]!, f);
  }
  return r;
}

const sizeOf = (v: number) => 4 * v + 17;
const dataCodewords = (v: number) => M_TABLE[v]!.blocks.reduce((s, [n, d]) => s + n * d, 0);

function pickVersion(bytes: number): number {
  for (let v = 1; v <= 10; v++) {
    const ccBits = v < 10 ? 8 : 16;
    if (4 + ccBits + 8 * bytes <= 8 * dataCodewords(v)) return v;
  }
  throw new RangeError(`text is too long for this QR encoder (${bytes} bytes, maximum ${MAX_BYTES})`);
}

function dataBits(bytes: Uint8Array, v: number): number[] {
  const bits: number[] = [];
  const push = (value: number, n: number) => { for (let i = n - 1; i >= 0; i--) bits.push((value >>> i) & 1); };
  push(0b0100, 4); push(bytes.length, v < 10 ? 8 : 16);
  for (const b of bytes) push(b, 8);
  const cap = 8 * dataCodewords(v);
  push(0, Math.min(4, cap - bits.length));          // terminator
  while (bits.length % 8) bits.push(0);             // byte align
  for (let pad = 0xec; bits.length < cap; pad ^= 0xec ^ 0x11) push(pad, 8);
  return bits;
}

function codewords(bytes: Uint8Array, v: number): number[] {
  const bits = dataBits(bytes, v), data: number[] = [];
  for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(""), 2));
  const { ec, blocks } = M_TABLE[v]!;
  const dBlocks: number[][] = [], eBlocks: number[][] = [];
  let at = 0;
  for (const [n, d] of blocks) for (let i = 0; i < n; i++) { const blk = data.slice(at, at + d); at += d; dBlocks.push(blk); eBlocks.push(rsRemainder(blk, ec)); }
  const out: number[] = [];
  const maxD = Math.max(...dBlocks.map((b) => b.length));
  for (let i = 0; i < maxD; i++) for (const b of dBlocks) if (i < b.length) out.push(b[i]!);
  for (let i = 0; i < ec; i++) for (const b of eBlocks) out.push(b[i]!);
  return out;
}

class Grid {
  readonly size: number;
  readonly mod: boolean[][];
  readonly fn: boolean[][];
  constructor(size: number) { this.size = size; this.mod = Array.from({ length: size }, () => new Array<boolean>(size).fill(false)); this.fn = Array.from({ length: size }, () => new Array<boolean>(size).fill(false)); }
  set(x: number, y: number, dark: boolean) { this.mod[y]![x] = dark; this.fn[y]![x] = true; }
}

function drawFunctionPatterns(g: Grid, v: number) {
  const n = g.size;
  for (let i = 0; i < n; i++) { g.set(6, i, i % 2 === 0); g.set(i, 6, i % 2 === 0); } // timing
  const finder = (cx: number, cy: number) => {
    for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
      const x = cx + dx, y = cy + dy;
      if (x < 0 || y < 0 || x >= n || y >= n) continue;
      const d = Math.max(Math.abs(dx), Math.abs(dy));
      g.set(x, y, d !== 2 && d !== 4);           // 3x3 core, light ring, 7x7 dark ring, light separator
    }
  };
  finder(3, 3); finder(n - 4, 3); finder(3, n - 4);
  const pos = ALIGN[v]!;
  for (const cy of pos) for (const cx of pos) {
    if ((cx === 6 && cy === 6) || (cx === 6 && cy === n - 7) || (cx === n - 7 && cy === 6)) continue; // would overlap a finder
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) g.set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
  }
  drawFormat(g, 0);   // reserve the format area (real bits are drawn once the mask is chosen)
  if (v >= 7) {
    let rem = v;
    for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
    const bits = (v << 12) | rem;
    for (let i = 0; i < 18; i++) { const bit = ((bits >>> i) & 1) === 1, a = n - 11 + (i % 3), b = Math.floor(i / 3); g.set(a, b, bit); g.set(b, a, bit); }
  }
}

function drawFormat(g: Grid, mask: number) {
  const n = g.size, data = (0b00 << 3) | mask; // error-correction level M = 00
  let rem = data;
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  const bits = ((data << 10) | rem) ^ 0x5412, bit = (i: number) => ((bits >>> i) & 1) === 1;
  for (let i = 0; i <= 5; i++) g.set(8, i, bit(i));
  g.set(8, 7, bit(6)); g.set(8, 8, bit(7)); g.set(7, 8, bit(8));
  for (let i = 9; i < 15; i++) g.set(14 - i, 8, bit(i));
  for (let i = 0; i < 8; i++) g.set(n - 1 - i, 8, bit(i));
  for (let i = 8; i < 15; i++) g.set(8, n - 15 + i, bit(i));
  g.set(8, n - 8, true); // the always-dark module
}

function placeData(g: Grid, cw: number[], v: number) {
  const n = g.size, bits: number[] = [];
  for (const c of cw) for (let i = 7; i >= 0; i--) bits.push((c >>> i) & 1);
  for (let i = 0; i < REMAINDER_BITS[v]!; i++) bits.push(0);
  let k = 0;
  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;                  // skip the vertical timing column
    for (let vert = 0; vert < n; vert++) for (let j = 0; j < 2; j++) {
      const x = right - j, upward = ((right + 1) & 2) === 0, y = upward ? n - 1 - vert : vert;
      if (!g.fn[y]![x] && k < bits.length) g.mod[y]![x] = bits[k++] === 1;
    }
  }
  if (k !== bits.length) throw new Error("internal error: data did not fill the symbol");
}

const MASKS: ((x: number, y: number) => boolean)[] = [
  (x, y) => (x + y) % 2 === 0, (_x, y) => y % 2 === 0, (x) => x % 3 === 0, (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0, (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0, (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

function applyMask(g: Grid, m: number) { for (let y = 0; y < g.size; y++) for (let x = 0; x < g.size; x++) if (!g.fn[y]![x] && MASKS[m]!(x, y)) g.mod[y]![x] = !g.mod[y]![x]; }

/** The standard four penalty rules; the mask with the lowest total is used. */
export function penalty(mod: boolean[][]): number {
  const n = mod.length;
  let p = 0;
  const lines = [...mod, ...Array.from({ length: n }, (_, x) => mod.map((row) => row[x]!))];
  for (const line of lines) {
    let run = 1;
    for (let i = 1; i <= n; i++) {
      if (i < n && line[i] === line[i - 1]) run++;
      else { if (run >= 5) p += 3 + (run - 5); run = 1; }
    }
    for (let i = 0; i + 11 <= n; i++) { // 1:1:3:1:1 finder-like pattern with 4 light modules on either side
      const w = line.slice(i, i + 11).map((b) => (b ? 1 : 0)).join("");
      if (w === "10111010000" || w === "00001011101") p += 40;
    }
  }
  for (let y = 0; y < n - 1; y++) for (let x = 0; x < n - 1; x++) { const c = mod[y]![x]; if (c === mod[y]![x + 1] && c === mod[y + 1]![x] && c === mod[y + 1]![x + 1]) p += 3; }
  const dark = mod.flat().filter(Boolean).length, pct = (dark * 100) / (n * n);
  p += 10 * Math.floor(Math.abs(pct - 50) / 5);
  return p;
}

export interface QrMatrix { size: number; version: number; mask: number; modules: boolean[][] }

/** The modules that are not data (finders, timing, alignment, format and version areas), for tests. */
export function functionModules(v: number): boolean[][] { const g = new Grid(sizeOf(v)); drawFunctionPatterns(g, v); return g.fn; }
/** Data codewords per block for a version, and the error-correction codewords per block, for tests. */
export const blockLayout = (v: number) => ({ ec: M_TABLE[v]!.ec, dataBlocks: M_TABLE[v]!.blocks.flatMap(([n, d]) => Array<number>(n).fill(d)) });

/** Encodes UTF-8 text. Throws RangeError when it does not fit (more than 213 bytes). `forceMask` (0-7) exists for tests; normally the lowest-penalty mask is chosen. */
export function encodeQr(text: string, forceMask?: number): QrMatrix {
  const bytes = new TextEncoder().encode(text);
  const v = pickVersion(bytes.length);
  const cw = codewords(bytes, v);
  let best: { mask: number; modules: boolean[][]; score: number } | null = null;
  for (let m = forceMask ?? 0; m < (forceMask === undefined ? 8 : forceMask + 1); m++) {
    const g = new Grid(sizeOf(v));
    drawFunctionPatterns(g, v);
    placeData(g, cw, v);
    applyMask(g, m);
    drawFormat(g, m);
    const score = penalty(g.mod);
    if (!best || score < best.score) best = { mask: m, modules: g.mod, score };
  }
  return { size: sizeOf(v), version: v, mask: best!.mask, modules: best!.modules };
}

/** SVG path data for the dark modules, one rectangle per horizontal run, inside a quiet zone of `quiet` modules. */
export function qrPath(q: QrMatrix, quiet = 4): string {
  const parts: string[] = [];
  q.modules.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      if (!row[x]) continue;
      let w = 1; while (x + w < row.length && row[x + w]) w++;
      parts.push(`M${x + quiet} ${y + quiet}h${w}v1h-${w}z`);
      x += w - 1;
    }
  });
  return parts.join("");
}
