// Splitting the rows of a table into train, validation and test. Four ways, in the words the Data Hub screen uses:
//
//   random      Shuffle the rows and deal them out.
//   stratified  Keep the same mix of a column in every part (with 26.5% churners overall, each part gets about 26.5% churners). A number column is
//               balanced by quartile.
//   grouped     Keep related rows together: every row of one customer lands in the same part.
//   time        Oldest rows train, newest rows test.
//
// Nothing here is random in the Math.random sense: a row's place in the shuffle is a hash of the seed and the row's key (its id column when there is
// one, else its position), so the same seed on the same rows gives the same split, and a row keeps its part when other rows are added. Parts have
// exactly the sizes asked for (to the row), and a stratified or grouped split keeps them within the same limits inside each stratum.

export type SplitMode = "random" | "stratified" | "grouped" | "time";
export type SplitPart = "train" | "val" | "test";

export interface RowSplitConfig {
  mode: SplitMode;
  /** Shares of the rows, as fractions: they are scaled to add up to 1. */
  train: number;
  val: number;
  test: number;
  seed: number;
  /** Stratified: the column to balance. Grouped: the column that says which rows belong together. By time: the date column. */
  column?: string;
  /** Grouped, instead of a column: rows that are copies of each other (the same value in every one of these columns) stay in the same part. */
  identicalOn?: string[];
  /** The column whose value identifies a row (an id), so a row keeps its part whatever its position. */
  keyColumn?: string;
  /** Keep the rows already in "test" there, and deal the others between train and validation. */
  lockTest?: boolean;
}

export interface RowSplitData {
  rowCount: number;
  /** A text that identifies row `i`: its id, or its position. */
  key: (i: number) => string;
  /** The value of the mode's column for row `i`. */
  value?: (i: number) => unknown;
  /** What the row's split column holds now (for locking the test rows). */
  existing?: (i: number) => unknown;
}

/** A 32-bit hash of a seed and a text: FNV-1a over the text, mixed with the seed, then a murmur-style finalizer so nearby inputs scatter. */
export function hash32(seed: number, text: string): number {
  let h = 0x811c9dc5 ^ (Math.trunc(seed) >>> 0);
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

/** The sizes of train, validation and test for `n` rows, to the row, from shares that need not add up to 1. */
export function partSizes(n: number, config: Pick<RowSplitConfig, "train" | "val" | "test">): { train: number; val: number; test: number } {
  const total = Math.max(0, config.train) + Math.max(0, config.val) + Math.max(0, config.test);
  if (total <= 0 || n === 0) return { train: n, val: 0, test: 0 };
  const train = Math.min(n, Math.round((n * Math.max(0, config.train)) / total));
  const val = Math.min(n - train, Math.round((n * Math.max(0, config.val)) / total));
  return { train, val, test: n - train - val };
}

const label = (index: number, sizes: { train: number; val: number }): SplitPart => (index < sizes.train ? "train" : index < sizes.train + sizes.val ? "val" : "test");

/** Whether a value stands for a missing one. */
const isEmpty = (v: unknown): boolean => v === null || v === undefined || (typeof v === "string" && v.trim() === "") || (typeof v === "number" && Number.isNaN(v));

/** The stratum each row belongs to: its value as text, or for a number column with many values its quartile. A missing value is its own stratum. */
export function strata(values: readonly unknown[]): string[] {
  const present = values.filter((v) => !isEmpty(v));
  const numeric = present.length > 0 && present.every((v) => typeof v === "number" || (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))));
  if (numeric && new Set(present.map((v) => Number(v))).size > 10) {
    const sorted = present.map((v) => Number(v)).sort((a, b) => a - b);
    const at = (q: number): number => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
    const cuts = [at(0.25), at(0.5), at(0.75)];
    return values.map((v) => (isEmpty(v) ? "(empty)" : `q${1 + cuts.filter((c) => Number(v) >= c).length}`));
  }
  return values.map((v) => (isEmpty(v) ? "(empty)" : String(v)));
}

function timeOf(v: unknown): number {
  if (isEmpty(v)) return Number.NEGATIVE_INFINITY;
  if (typeof v === "number") return v;
  if (v instanceof Date) return v.getTime();
  const parsed = Date.parse(String(v));
  return Number.isNaN(parsed) ? Number.NEGATIVE_INFINITY : parsed;
}

/** Deals `rows` (positions) out in the order of their hash, with exact sizes. */
function dealByHash(rows: readonly number[], hashes: readonly number[], sizes: { train: number; val: number }, out: SplitPart[]): void {
  const order = [...rows].sort((a, b) => hashes[a] - hashes[b] || a - b);
  order.forEach((row, rank) => {
    out[row] = label(rank, sizes);
  });
}

export interface RowSplitResult {
  parts: SplitPart[];
  /** For the screen: how many rows had no value in the mode's column, and how many were kept in test. */
  notes: { emptyValues: number; lockedTest: number };
}

/** The part of every row. */
export function assignRowSplit(data: RowSplitData, config: RowSplitConfig): RowSplitResult {
  const n = data.rowCount;
  const parts = new Array<SplitPart>(n).fill("train");
  const hashes = Array.from({ length: n }, (_, i) => hash32(config.seed, data.key(i)));
  const notes = { emptyValues: 0, lockedTest: 0 };

  // Rows held in test stay there; the rest are dealt between train and validation in the proportion asked for.
  let rows = Array.from({ length: n }, (_, i) => i);
  let shares = { train: config.train, val: config.val, test: config.test };
  if (config.lockTest && data.existing) {
    const locked = rows.filter((i) => String(data.existing!(i)).trim().toLowerCase() === "test");
    notes.lockedTest = locked.length;
    for (const i of locked) parts[i] = "test";
    const lockedSet = new Set(locked);
    rows = rows.filter((i) => !lockedSet.has(i));
    shares = { train: config.train, val: config.val, test: 0 };
  }
  const sizesOf = (count: number) => partSizes(count, shares);

  if (config.mode === "time") {
    const times = new Map(rows.map((i) => [i, timeOf(data.value?.(i))] as const));
    notes.emptyValues = rows.filter((i) => times.get(i) === Number.NEGATIVE_INFINITY).length;
    const order = [...rows].sort((a, b) => (times.get(a)! === times.get(b)! ? a - b : times.get(a)! < times.get(b)! ? -1 : 1));
    const sizes = sizesOf(order.length);
    order.forEach((row, rank) => {
      parts[row] = label(rank, sizes);
    });
  } else if (config.mode === "stratified") {
    const values = rows.map((i) => data.value?.(i));
    notes.emptyValues = values.filter(isEmpty).length;
    const labels = strata(values);
    const groups = new Map<string, number[]>();
    rows.forEach((row, k) => groups.set(labels[k], [...(groups.get(labels[k]) ?? []), row]));
    // Each stratum is dealt on its own, so every part gets its share of each. A stratum's rounding leftovers go to test, so the parts stay close to the
    // sizes asked for overall.
    for (const members of groups.values()) dealByHash(members, hashes, sizesOf(members.length), parts);
  } else if (config.mode === "grouped") {
    // Each group is placed whole. Groups are put in the order of their hash and walked: a group goes to train until train has its share of the rows, then
    // to validation, then to test. A row with no group value is a group of its own.
    const groups = new Map<string, number[]>();
    rows.forEach((row) => {
      const value = data.value?.(row);
      if (isEmpty(value)) notes.emptyValues++;
      const id = isEmpty(value) ? `\u0000row:${row}` : String(value);
      groups.set(id, [...(groups.get(id) ?? []), row]);
    });
    const ordered = [...groups.entries()].map(([id, members]) => ({ members, hash: hash32(config.seed, id) })).sort((a, b) => a.hash - b.hash || a.members[0] - b.members[0]);
    const sizes = sizesOf(rows.length);
    let taken = 0;
    for (const group of ordered) {
      const part = label(taken, sizes);
      for (const row of group.members) parts[row] = part;
      taken += group.members.length;
    }
  } else {
    dealByHash(rows, hashes, sizesOf(rows.length), parts);
  }
  return { parts, notes };
}

export interface PartSummary {
  part: SplitPart;
  rows: number;
  /** The share of each stratum in this part (for the balance bar), in the same order as `strata`. */
  balance: { stratum: string; rows: number; share: number }[];
}

/** Per part: the rows and the mix of `values` (strata), for the screen's bars. `values` is a column read in row order. */
export function summariseSplit(parts: readonly SplitPart[], values?: readonly unknown[]): { parts: PartSummary[]; strata: string[] } {
  const labels = values ? strata(values) : parts.map(() => "all rows");
  const names = [...new Set(labels)].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const out: PartSummary[] = (["train", "val", "test"] as const).map((part) => {
    const inPart = parts.map((p, i) => (p === part ? labels[i] : null)).filter((l): l is string => l !== null);
    return {
      part,
      rows: inPart.length,
      balance: names.map((stratum) => {
        const rows = inPart.filter((l) => l === stratum).length;
        return { stratum, rows, share: inPart.length === 0 ? 0 : rows / inPart.length };
      }),
    };
  });
  return { parts: out, strata: names };
}
