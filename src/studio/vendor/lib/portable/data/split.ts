// Which rows of a dataset train, validate and test, decided once, here, and written into the exported data as its `__split` column, so no runtime ever
// re-derives it (docs/project-format.md, "Data").
//
// The rules are the browser trainer's, exactly (tfCodeGenerator.ts): a "split" column, when the dataset has one, says which rows train ("train"), validate
// ("val") and test ("test"); rows with any other value are not used. With no validation rows, 20% of the training rows are held out at random, drawn from every
// class (the label column) so a file sorted by class is not validated on its last class, from a generator seeded with 42, so every run holds out the same rows.
//
// `holdOutPositions` is the algorithm of HOLD_OUT_HELPER, the text the generated training code carries. Generated code runs in a worker, where it can be
// evaluated; this runs on the page, which does not allow eval, so the algorithm is written twice and the tests run both on many inputs and require the same rows.

export type SplitLabel = "train" | "validation" | "test" | "excluded";

export const HOLD_OUT_FRACTION = 0.2;

type Row = Record<string, unknown>;

/**
 * The rows held out for validation, as a mask over `keys` (the label of each row, or the same value for every row to draw from one pool): 1 for a held-out row. The one
 * implementation behind every split in this file, so a split made from records and one made from a table the data engine holds are the same split.
 *
 * Rows are grouped by key in the order each key first appears, each group is shuffled with the seeded generator (one stream across the groups), and the first
 * `round(group size x fraction)` of each group (at least one, never all of it) are held. A group of one row holds nothing out.
 */
export function holdOutMask(keys: ArrayLike<string | number>, fraction: number, seedValue?: number): Uint8Array {
  let seed = seedValue === undefined ? 42 : seedValue | 0;
  const random = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  // Counted first so each group is one typed array of exactly its size (four bytes a row, not an array of boxed numbers).
  const sizes = new Map<string | number, number>();
  for (let index = 0; index < keys.length; index++) sizes.set(keys[index], (sizes.get(keys[index]) ?? 0) + 1);
  const groups = new Map<string | number, { rows: Int32Array; filled: number }>();
  for (const [key, size] of sizes) groups.set(key, { rows: new Int32Array(size), filled: 0 });
  for (let index = 0; index < keys.length; index++) {
    const group = groups.get(keys[index])!;
    group.rows[group.filled++] = index;
  }
  const held = new Uint8Array(keys.length);
  for (const { rows: indices } of groups.values()) {
    if (indices.length < 2) continue;
    for (let i = indices.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      const swap = indices[i];
      indices[i] = indices[j];
      indices[j] = swap;
    }
    const count = Math.min(indices.length - 1, Math.max(1, Math.round(indices.length * fraction)));
    for (let k = 0; k < count; k++) held[indices[k]] = 1;
  }
  return held;
}

/** The positions (in `rows`) of the rows held out for validation. `column` is the label column, or null to draw from one pool. */
export function holdOutPositions(rows: readonly Row[], column: string | null, fraction: number, seedValue?: number): Set<number> {
  const mask = holdOutMask(rows.map((row) => (column ? String(row[column]) : "")), fraction, seedValue);
  const held = new Set<number>();
  for (let index = 0; index < mask.length; index++) if (mask[index]) held.add(index);
  return held;
}

export interface SplitInput {
  records: readonly Row[];
  headers: readonly string[];
  /** The label column of a classification, or null for a regression (one pool). Ignored for an image dataset. */
  holdOutColumn: string | null;
  /** An image-folder dataset: the browser trains on its images in batches and holds nothing out by itself. */
  image: boolean;
  fraction?: number;
  /** The run's seed (the Builder's Training settings): which rows are held out. 42 when unset. */
  seed?: number;
}

/** The parts of a split as the small numbers a table of millions of rows can afford to carry. */
export const SPLIT_CODES = { train: 0, validation: 1, test: 2, excluded: 3 } as const;
export const SPLIT_LABELS: readonly SplitLabel[] = ["train", "validation", "test", "excluded"];

export interface SplitColumnsInput {
  /** How many rows there are. */
  count: number;
  /** What each row's `split` column says (`train`, `val`, `test`; anything else, null included, is kept out), or null when the table has no such column. */
  splitValues: ArrayLike<string | null | undefined> | null;
  /** The label of each row (any value that tells two labels apart), or null to draw from one pool. */
  keys: ArrayLike<string | number> | null;
  image: boolean;
  fraction?: number;
  seed?: number;
}

/** The split of every row, in row order, from the columns that decide it. */
export function assignSplitCodes({ count, splitValues, keys, image, fraction = HOLD_OUT_FRACTION, seed }: SplitColumnsInput): Uint8Array {
  const codes = new Uint8Array(count).fill(SPLIT_CODES.excluded);
  let trainRows = 0;
  let validating = false;
  for (let index = 0; index < count; index++) {
    const value = splitValues ? splitValues[index] : "train";
    if (value === "train") {
      codes[index] = SPLIT_CODES.train;
      trainRows++;
    } else if (value === "val") {
      codes[index] = SPLIT_CODES.validation;
      validating = true;
    } else if (value === "test") codes[index] = SPLIT_CODES.test;
  }
  if (!image && !validating && trainRows > 0) {
    const trainKeys: (string | number)[] = new Array(trainRows);
    let at = 0;
    for (let index = 0; index < count; index++) if (codes[index] === SPLIT_CODES.train) trainKeys[at++] = keys ? keys[index] : "";
    const held = holdOutMask(trainKeys, fraction, seed);
    at = 0;
    for (let index = 0; index < count; index++) {
      if (codes[index] === SPLIT_CODES.train && held[at++]) codes[index] = SPLIT_CODES.validation;
    }
  }
  return codes;
}

/** The split of every row, in row order. */
export function assignSplit({ records, headers, holdOutColumn, image, fraction = HOLD_OUT_FRACTION, seed }: SplitInput): SplitLabel[] {
  const codes = assignSplitCodes({
    count: records.length,
    splitValues: headers.includes("split") ? records.map((record) => String(record.split)) : null,
    keys: holdOutColumn ? records.map((record) => String(record[holdOutColumn])) : null,
    image,
    fraction,
    seed,
  });
  return Array.from(codes, (code) => SPLIT_LABELS[code]);
}
