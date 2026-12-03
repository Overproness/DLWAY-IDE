// A QR code for a published page's address (M11, section 4.3). Dependency-free, and small on purpose: byte mode, error correction level M, versions 1 to 10 (up to 213 bytes, which
// holds a Hugging Face Space or a GitHub Pages address with room to spare). A longer address is refused with a sentence, not cut. The matrix is plain data (`boolean[][]`, true is a
// dark module), so the Studio draws it as an SVG and a test can read it back.
//
// The standard is ISO/IEC 18004. The tables below are its tables for level M; `__tests__/deploy/qr.test.ts` holds the output to matrices made by an independent encoder
// (Python's `qrcode` package, fixtures in `__tests__/fixtures/qr/`).

export interface QrCode {
  version: number;
  /** Modules per side: 17 + 4 × version. */
  size: number;
  mask: number;
  /** modules[row][column]; true is dark. Without the quiet zone. */
  modules: boolean[][];
}

/** [data codewords per block of the first kind, blocks of it, data codewords per block of the second kind, blocks of it], and the error-correction codewords in every block. Level M. */
const BLOCKS: Record<number, { ec: number; groups: [number, number][] }> = {
  1: { ec: 10, groups: [[1, 16]] },
  2: { ec: 16, groups: [[1, 28]] },
  3: { ec: 26, groups: [[1, 44]] },
  4: { ec: 18, groups: [[2, 32]] },
  5: { ec: 24, groups: [[2, 43]] },
  6: { ec: 16, groups: [[4, 27]] },
  7: { ec: 18, groups: [[4, 31]] },
  8: { ec: 22, groups: [[2, 38], [2, 39]] },
  9: { ec: 22, groups: [[3, 36], [2, 37]] },
  10: { ec: 26, groups: [[4, 43], [1, 44]] },
};

/** Where the alignment patterns' centres are, by version (rows and columns alike). */
const ALIGNMENT: Record<number, number[]> = { 1: [], 2: [6, 18], 3: [6, 22], 4: [6, 26], 5: [6, 30], 6: [6, 34], 7: [6, 22, 38], 8: [6, 24, 42], 9: [6, 26, 46], 10: [6, 28, 50] };

const dataCapacity = (version: number) => BLOCKS[version].groups.reduce((sum, [count, size]) => sum + count * size, 0);

/** The most bytes the encoder takes. */
export const QR_MAX_BYTES = (() => {
  let best = 0;
  for (let v = 1; v <= 10; v++) best = Math.max(best, dataCapacity(v) - (v < 10 ? 2 : 3));
  return best;
})();

// ── Reed-Solomon over GF(256), polynomial x^8 + x^4 + x^3 + x^2 + 1 ──
const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
})();
const multiply = (a: number, b: number) => (a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]]);

function generator(degree: number): number[] {
  let poly = [1];
  for (let i = 0; i < degree; i++) {
    const next = new Array<number>(poly.length + 1).fill(0);
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= multiply(poly[j], EXP[i]);
    }
    poly = next;
  }
  return poly;
}

function remainder(data: number[], degree: number): number[] {
  const gen = generator(degree);
  const result = new Array<number>(degree).fill(0);
  for (const byte of data) {
    const factor = byte ^ result[0];
    result.shift();
    result.push(0);
    for (let i = 0; i < degree; i++) result[i] ^= multiply(gen[i + 1], factor);
  }
  return result;
}

// ── the bit stream ──
function dataCodewords(bytes: Uint8Array, version: number): number[] {
  const bits: number[] = [];
  const push = (value: number, count: number) => {
    for (let i = count - 1; i >= 0; i--) bits.push((value >>> i) & 1);
  };
  push(0b0100, 4); // byte mode
  push(bytes.length, version < 10 ? 8 : 16);
  for (const byte of bytes) push(byte, 8);
  const capacityBits = dataCapacity(version) * 8;
  push(0, Math.min(4, capacityBits - bits.length)); // terminator
  while (bits.length % 8 !== 0) bits.push(0);
  const words: number[] = [];
  for (let i = 0; i < bits.length; i += 8) words.push(parseInt(bits.slice(i, i + 8).join(""), 2));
  for (let pad = 0xec; words.length < dataCapacity(version); pad = pad === 0xec ? 0x11 : 0xec) words.push(pad);
  return words;
}

/** The data cut into blocks, each with its error-correction codewords, then interleaved: first every block's first data codeword, and so on, then the same for the error correction. */
function interleave(words: number[], version: number): number[] {
  const { ec, groups } = BLOCKS[version];
  const blocks: { data: number[]; ec: number[] }[] = [];
  let at = 0;
  for (const [count, size] of groups)
    for (let i = 0; i < count; i++) {
      const data = words.slice(at, at + size);
      at += size;
      blocks.push({ data, ec: remainder(data, ec) });
    }
  const out: number[] = [];
  const longest = Math.max(...blocks.map((b) => b.data.length));
  for (let i = 0; i < longest; i++) for (const block of blocks) if (i < block.data.length) out.push(block.data[i]);
  for (let i = 0; i < ec; i++) for (const block of blocks) out.push(block.ec[i]);
  return out;
}

// ── the matrix ──
type Grid = (boolean | null)[][];

function emptyMatrix(version: number): { modules: Grid; reserved: boolean[][] } {
  const size = 17 + 4 * version;
  const modules: Grid = Array.from({ length: size }, () => new Array<boolean | null>(size).fill(null));
  const reserved = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const set = (r: number, c: number, dark: boolean) => {
    if (r < 0 || c < 0 || r >= size || c >= size) return;
    modules[r][c] = dark;
    reserved[r][c] = true;
  };
  const finder = (top: number, left: number) => {
    for (let r = -1; r <= 7; r++)
      for (let c = -1; c <= 7; c++) {
        const inside = r >= 0 && r <= 6 && c >= 0 && c <= 6;
        const dark = inside && (r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4));
        set(top + r, left + c, dark);
      }
  };
  finder(0, 0);
  finder(0, size - 7);
  finder(size - 7, 0);
  const centres = ALIGNMENT[version];
  for (const r of centres)
    for (const c of centres) {
      if ((r === 6 && c === 6) || (r === 6 && c === size - 7) || (r === size - 7 && c === 6)) continue; // where a finder pattern is
      for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++) set(r + dr, c + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
    }
  for (let i = 8; i < size - 8; i++) {
    set(6, i, i % 2 === 0);
    set(i, 6, i % 2 === 0);
  }
  set(size - 8, 8, true); // the dark module
  // the format information's two copies and the version information's two copies are drawn later; their places are kept now
  for (let i = 0; i < 9; i++) {
    reserved[8][i] = true;
    reserved[i][8] = true;
  }
  for (let i = 0; i < 8; i++) {
    reserved[8][size - 1 - i] = true;
    reserved[size - 1 - i][8] = true;
  }
  if (version >= 7)
    for (let i = 0; i < 6; i++)
      for (let j = 0; j < 3; j++) {
        reserved[i][size - 11 + j] = true;
        reserved[size - 11 + j][i] = true;
      }
  return { modules, reserved };
}

/** The data bits go in a zigzag of two-column strips from the bottom right, upward then downward, skipping the column of the vertical timing pattern. */
function place(modules: Grid, reserved: boolean[][], codewords: number[]): void {
  const size = modules.length;
  const bits: boolean[] = [];
  for (const word of codewords) for (let i = 7; i >= 0; i--) bits.push(((word >>> i) & 1) === 1);
  let at = 0;
  let upward = true;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step++) {
      const r = upward ? size - 1 - step : step;
      for (const c of [right, right - 1]) {
        if (reserved[r][c]) continue;
        modules[r][c] = at < bits.length ? bits[at] : false;
        at++;
      }
    }
    upward = !upward;
  }
}

const MASKS: ((r: number, c: number) => boolean)[] = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (_r, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

/** The 15 format bits: the level (M is 00) and the mask, with their BCH error correction, and the fixed pattern the standard xors on. */
function formatBits(mask: number): number {
  const data = (0b00 << 3) | mask;
  let rem = data;
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  return ((data << 10) | rem) ^ 0x5412;
}

/** The 18 version bits (versions 7 and up): the version and its Golay error correction. */
function versionBits(version: number): number {
  let rem = version;
  for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
  return (version << 12) | rem;
}

function drawFormat(modules: Grid, mask: number): void {
  const size = modules.length;
  const bits = formatBits(mask);
  const bit = (i: number) => ((bits >>> i) & 1) === 1;
  for (let i = 0; i <= 5; i++) modules[i][8] = bit(i);
  modules[7][8] = bit(6);
  modules[8][8] = bit(7);
  modules[8][7] = bit(8);
  for (let i = 9; i < 15; i++) modules[8][14 - i] = bit(i);
  for (let i = 0; i < 8; i++) modules[8][size - 1 - i] = bit(i);
  for (let i = 8; i < 15; i++) modules[size - 15 + i][8] = bit(i);
  modules[size - 8][8] = true;
}

function drawVersion(modules: Grid, version: number): void {
  if (version < 7) return;
  const size = modules.length;
  const bits = versionBits(version);
  for (let i = 0; i < 18; i++) {
    const dark = ((bits >>> i) & 1) === 1;
    const a = Math.floor(i / 3);
    const b = (i % 3) + size - 11;
    modules[a][b] = dark;
    modules[b][a] = dark;
  }
}

/** The standard's four penalty rules: runs of one colour, 2×2 blocks, finder-like patterns, and an unbalanced share of dark modules. */
function penalty(grid: boolean[][]): number {
  const size = grid.length;
  let score = 0;
  const runs = (line: boolean[]) => {
    let total = 0;
    let run = 1;
    for (let i = 1; i < size; i++) {
      if (line[i] === line[i - 1]) run++;
      else {
        if (run >= 5) total += run - 2;
        run = 1;
      }
    }
    if (run >= 5) total += run - 2;
    return total;
  };
  for (let i = 0; i < size; i++) {
    score += runs(grid[i]);
    score += runs(grid.map((row) => row[i]));
  }
  for (let r = 0; r < size - 1; r++)
    for (let c = 0; c < size - 1; c++) {
      const v = grid[r][c];
      if (v === grid[r][c + 1] && v === grid[r + 1][c] && v === grid[r + 1][c + 1]) score += 3;
    }
  const pattern = [true, false, true, true, true, false, true, false, false, false, false];
  const reverse = [...pattern].reverse();
  const matches = (line: boolean[], at: number, p: boolean[]) => p.every((v, i) => line[at + i] === v);
  for (let i = 0; i < size; i++) {
    const row = grid[i];
    const column = grid.map((r) => r[i]);
    for (let j = 0; j + 11 <= size; j++) {
      if (matches(row, j, pattern)) score += 40;
      if (matches(row, j, reverse)) score += 40;
      if (matches(column, j, pattern)) score += 40;
      if (matches(column, j, reverse)) score += 40;
    }
  }
  const dark = grid.flat().filter(Boolean).length;
  const percent = (dark * 100) / (size * size);
  score += Math.floor(Math.abs(percent - 50) / 5) * 10;
  return score;
}

/** Encodes `text` (as UTF-8 bytes). Throws a sentence when it is longer than a version-10 code at level M holds. */
export function encodeQr(text: string, options: { mask?: number } = {}): QrCode {
  const bytes = new TextEncoder().encode(text);
  let version = 0;
  for (let v = 1; v <= 10; v++) {
    const overhead = v < 10 ? 2 : 3; // mode and length, in bytes, rounded up
    if (bytes.length <= dataCapacity(v) - overhead) {
      version = v;
      break;
    }
  }
  if (version === 0) throw new Error(`That address is ${bytes.length} bytes long; a QR code made here holds up to ${QR_MAX_BYTES}. Use a shorter address.`);
  const codewords = interleave(dataCodewords(bytes, version), version);
  const { modules, reserved } = emptyMatrix(version);
  place(modules, reserved, codewords);
  const size = modules.length;
  const finish = (mask: number): boolean[][] => {
    const copy: Grid = modules.map((row) => [...row]);
    for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) if (!reserved[r][c] && MASKS[mask](r, c)) copy[r][c] = !copy[r][c];
    drawFormat(copy, mask);
    drawVersion(copy, version);
    return copy.map((row) => row.map((v) => v === true));
  };
  if (options.mask !== undefined) return { version, size, mask: options.mask, modules: finish(options.mask) };
  let best = { mask: 0, score: Infinity, modules: [] as boolean[][] };
  for (let mask = 0; mask < 8; mask++) {
    const candidate = finish(mask);
    const score = penalty(candidate);
    if (score < best.score) best = { mask, score, modules: candidate };
  }
  return { version, size, mask: best.mask, modules: best.modules };
}

/** The code as an SVG string, with the quiet zone (4 modules) the standard asks for. Black on white: a code on a dark page must still be dark on light. */
export function qrSvg(code: QrCode, options: { moduleSize?: number; label?: string } = {}): string {
  const quiet = 4;
  const total = code.size + quiet * 2;
  const unit = options.moduleSize ?? 4;
  const rects: string[] = [];
  for (let r = 0; r < code.size; r++) {
    let start = -1;
    for (let c = 0; c <= code.size; c++) {
      const dark = c < code.size && code.modules[r][c];
      if (dark && start < 0) start = c;
      if (!dark && start >= 0) {
        rects.push(`M${start + quiet} ${r + quiet}h${c - start}v1h${-(c - start)}z`);
        start = -1;
      }
    }
  }
  const label = (options.label ?? "QR code").replace(/[<>&"]/g, "");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="${total * unit}" height="${total * unit}" role="img" aria-label="${label}" shape-rendering="crispEdges"><rect width="${total}" height="${total}" fill="#fff"/><path d="${rects.join("")}" fill="#000"/></svg>`;
}
