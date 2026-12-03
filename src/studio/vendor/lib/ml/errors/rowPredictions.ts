// Building the per-row predictions an evaluation keeps, and the compact blob they are stored as.
//
// Blob layout (little-endian), so a 200,000-row, 10-class evaluation is about 5 MB instead of 30 MB of JSON:
//   "DLEP" | version u8 | 3 bytes padding | header length u32 | header JSON (UTF-8) | body
//   body: positions u32[n] (only when rows are found by position) | actual | predicted | scores u16[n·k] (classification: half precision)
//   actual and predicted are i32 for classification (class indexes) and f64 for regression (values).
// The header carries the task, the class names, n, k, how rows are keyed (and the ids themselves when keyed by id), and how many rows were evaluated.

import { makeRandom } from "../explain/random";
import { MAX_PREDICTION_ROWS, type ErrorTask, type RowPredictions } from "./types";

// ---- half precision --------------------------------------------------------------------------------------------------------------------

const f32 = new Float32Array(1);
const u32 = new Uint32Array(f32.buffer);

/** The IEEE half-precision bits of a number, rounded to nearest even. Probabilities keep about three decimal digits. */
export function toHalf(value: number): number {
  f32[0] = value;
  const x = u32[0];
  const sign = (x >>> 16) & 0x8000;
  const e32 = (x >>> 23) & 0xff;
  const mant = x & 0x7fffff;
  if (e32 === 0xff) return sign | 0x7c00 | (mant ? 0x200 : 0);
  const exp = e32 - 127 + 15;
  if (exp >= 31) return sign | 0x7c00;
  if (exp <= 0) {
    // A subnormal half (or zero): the full 24-bit mantissa shifted into place.
    const shift = 14 - exp;
    if (shift > 24) return sign;
    const m = mant | 0x800000;
    let h = m >> shift;
    const remainder = m & ((1 << shift) - 1);
    const half = 1 << (shift - 1);
    if (remainder > half || (remainder === half && (h & 1) === 1)) h++;
    return sign | h;
  }
  let h = sign | (exp << 10) | (mant >> 13);
  const remainder = mant & 0x1fff;
  if (remainder > 0x1000 || (remainder === 0x1000 && (h & 1) === 1)) h++;
  return h;
}

/** The number a half-precision bit pattern stands for. */
export function fromHalf(h: number): number {
  const sign = h & 0x8000 ? -1 : 1;
  const exp = (h >> 10) & 0x1f;
  const mant = h & 0x3ff;
  if (exp === 0) return sign * mant * 2 ** -24;
  if (exp === 31) return mant ? Number.NaN : sign * Infinity;
  return sign * (1 + mant / 1024) * 2 ** (exp - 15);
}

// ---- keeping a sample --------------------------------------------------------------------------------------------------------------------

/** Which of `n` rows to keep when there are more than `cap`: each stratum keeps its share (at least one row), chosen with a seeded shuffle, returned in
 *  their original order. Fewer rows than the cap keeps them all. */
export function stratifiedSample(strata: readonly number[], cap: number, seed = 1): number[] {
  const n = strata.length;
  if (n <= cap) return Array.from({ length: n }, (_, i) => i);
  const groups = new Map<number, number[]>();
  strata.forEach((s, i) => {
    const list = groups.get(s);
    if (list) list.push(i);
    else groups.set(s, [i]);
  });
  const random = makeRandom(seed);
  const kept: number[] = [];
  const ordered = [...groups.entries()].sort((a, b) => a[0] - b[0]);
  // Every stratum keeps at least one row, then the rest of the cap is shared in proportion to size.
  const quotas = ordered.map(([, rows]) => Math.max(1, Math.floor((rows.length * cap) / n)));
  let total = quotas.reduce((a, b) => a + b, 0);
  while (total > cap) {
    const biggest = quotas.indexOf(Math.max(...quotas));
    if (quotas[biggest] <= 1) break;
    quotas[biggest]--;
    total--;
  }
  ordered.forEach(([, rows], g) => {
    const pool = [...rows];
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    kept.push(...pool.slice(0, Math.min(pool.length, quotas[g])));
  });
  return kept.sort((a, b) => a - b);
}

/** The deciles of a list of numbers, as the stratum (0–9) each value falls in. */
function decileStrata(values: readonly number[]): number[] {
  const order = values.map((v, i) => [v, i] as const).sort((a, b) => a[0] - b[0]);
  const out = new Array<number>(values.length).fill(0);
  order.forEach(([, i], rank) => {
    out[i] = Math.min(9, Math.floor((rank * 10) / values.length));
  });
  return out;
}

export interface BuildRowPredictionsInput {
  task: ErrorTask;
  classes?: readonly string[];
  keyKind?: "position" | "id";
  /** The position (or id) of each scored row. */
  keys: readonly (number | string)[];
  actual: readonly number[];
  predicted: readonly number[];
  scores?: readonly (readonly number[])[] | null;
  /** Rows kept at most; a larger evaluation keeps a stratified sample. */
  cap?: number;
  seed?: number;
}

/** The record an evaluation keeps: all its rows, or a stratified sample of `cap` of them with `rowsEvaluated` saying how many there were. */
export function buildRowPredictions(input: BuildRowPredictionsInput): RowPredictions {
  const n = input.keys.length;
  if (input.actual.length !== n || input.predicted.length !== n) throw new Error("buildRowPredictions: keys, actual and predicted differ in length.");
  if (input.scores && input.scores.length !== n) throw new Error("buildRowPredictions: scores and keys differ in length.");
  const cap = input.cap ?? MAX_PREDICTION_ROWS;
  const strata = input.task === "classification" ? [...input.actual] : decileStrata(input.actual);
  const keep = stratifiedSample(strata, cap, input.seed ?? 1);
  const pick = <T,>(list: readonly T[]): T[] => (keep.length === n ? [...list] : keep.map((i) => list[i]));
  return {
    task: input.task,
    classes: [...(input.classes ?? [])],
    keyKind: input.keyKind ?? "position",
    keys: pick(input.keys),
    actual: pick(input.actual),
    predicted: pick(input.predicted),
    scores: input.task === "classification" && input.scores ? keep.map((i) => [...(input.scores as readonly (readonly number[])[])[i]]) : null,
    rowsEvaluated: n,
  };
}

/** `buildRowPredictions`, or undefined when the arrays do not line up. An evaluation must never fail because its per-row record could not be made. */
export function tryBuildRowPredictions(input: BuildRowPredictionsInput): RowPredictions | undefined {
  try {
    return buildRowPredictions(input);
  } catch {
    return undefined;
  }
}

// ---- the blob ----------------------------------------------------------------------------------------------------------------------------

const MAGIC = [0x44, 0x4c, 0x45, 0x50]; // "DLEP"
const VERSION = 1;

interface Header {
  task: ErrorTask;
  classes: string[];
  n: number;
  k: number;
  keyKind: "position" | "id";
  ids?: string[];
  rowsEvaluated: number;
}

/** The compact bytes of a record. */
export function encodeRowPredictions(p: RowPredictions): Uint8Array {
  const n = p.keys.length;
  const k = p.task === "classification" ? (p.scores?.[0]?.length ?? p.classes.length) : 0;
  const header: Header = { task: p.task, classes: p.classes, n, k, keyKind: p.keyKind, rowsEvaluated: p.rowsEvaluated, ...(p.keyKind === "id" ? { ids: p.keys.map(String) } : {}) };
  const headerBytes = new TextEncoder().encode(JSON.stringify(header));
  const classification = p.task === "classification";
  const valueSize = classification ? 4 : 8;
  const size = 12 + headerBytes.length + (p.keyKind === "position" ? 4 * n : 0) + 2 * valueSize * n + (classification ? 2 * n * k : 0);
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  out.set(MAGIC, 0);
  out[4] = VERSION;
  view.setUint32(8, headerBytes.length, true);
  out.set(headerBytes, 12);
  let at = 12 + headerBytes.length;
  if (p.keyKind === "position") {
    for (let i = 0; i < n; i++, at += 4) view.setUint32(at, Number(p.keys[i]), true);
  }
  for (const list of [p.actual, p.predicted]) {
    for (let i = 0; i < n; i++, at += valueSize) {
      if (classification) view.setInt32(at, list[i], true);
      else view.setFloat64(at, list[i], true);
    }
  }
  if (classification) {
    for (let i = 0; i < n; i++) {
      const row = p.scores?.[i];
      for (let c = 0; c < k; c++, at += 2) view.setUint16(at, toHalf(row?.[c] ?? Number.NaN), true);
    }
  }
  return out;
}

/** The record a blob holds, or null when the bytes are not one (wrong magic, a newer version, or cut short). */
export function decodeRowPredictions(bytes: Uint8Array): RowPredictions | null {
  if (bytes.length < 12 || MAGIC.some((b, i) => bytes[i] !== b) || bytes[4] !== VERSION) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const headerLength = view.getUint32(8, true);
  if (12 + headerLength > bytes.length) return null;
  let header: Header;
  try {
    header = JSON.parse(new TextDecoder().decode(bytes.subarray(12, 12 + headerLength))) as Header;
  } catch {
    return null;
  }
  const { n, k, task } = header;
  if (!Number.isInteger(n) || n < 0 || !Number.isInteger(k) || k < 0 || (task !== "classification" && task !== "regression")) return null;
  const classification = task === "classification";
  const valueSize = classification ? 4 : 8;
  const expected = 12 + headerLength + (header.keyKind === "position" ? 4 * n : 0) + 2 * valueSize * n + (classification ? 2 * n * k : 0);
  if (bytes.length !== expected) return null;
  let at = 12 + headerLength;
  const keys: (number | string)[] = [];
  if (header.keyKind === "position") {
    for (let i = 0; i < n; i++, at += 4) keys.push(view.getUint32(at, true));
  } else {
    if (!header.ids || header.ids.length !== n) return null;
    keys.push(...header.ids);
  }
  const readList = (): number[] => {
    const list: number[] = [];
    for (let i = 0; i < n; i++, at += valueSize) list.push(classification ? view.getInt32(at, true) : view.getFloat64(at, true));
    return list;
  };
  const actual = readList();
  const predicted = readList();
  let scores: number[][] | null = null;
  if (classification) {
    scores = [];
    for (let i = 0; i < n; i++) {
      const row: number[] = [];
      for (let c = 0; c < k; c++, at += 2) row.push(fromHalf(view.getUint16(at, true)));
      scores.push(row);
    }
  }
  return { task, classes: header.classes, keyKind: header.keyKind, keys, actual, predicted, scores, rowsEvaluated: header.rowsEvaluated };
}
