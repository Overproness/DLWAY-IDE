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

/** The positions (in `rows`) of the rows held out for validation. `column` is the label column, or null to draw from one pool. */
export function holdOutPositions(rows: readonly Row[], column: string | null, fraction: number, seedValue?: number): Set<number> {
  let seed = seedValue === undefined ? 42 : seedValue | 0;
  const random = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const groups = new Map<string, number[]>();
  rows.forEach((row, index) => {
    const key = column ? String(row[column]) : "";
    let group = groups.get(key);
    if (!group) groups.set(key, (group = []));
    group.push(index);
  });
  const held = new Set<number>();
  for (const indices of groups.values()) {
    if (indices.length < 2) continue;
    for (let i = indices.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [indices[i], indices[j]] = [indices[j], indices[i]];
    }
    const count = Math.min(indices.length - 1, Math.max(1, Math.round(indices.length * fraction)));
    for (const index of indices.slice(0, count)) held.add(index);
  }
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

/** The split of every row, in row order. */
export function assignSplit({ records, headers, holdOutColumn, image, fraction = HOLD_OUT_FRACTION, seed }: SplitInput): SplitLabel[] {
  const labels: SplitLabel[] = new Array(records.length).fill("excluded");
  const hasSplit = headers.includes("split");
  const train: number[] = [];
  records.forEach((record, index) => {
    const value = hasSplit ? String(record.split) : "train";
    if (value === "train") train.push(index);
    else if (value === "val") labels[index] = "validation";
    else if (value === "test") labels[index] = "test";
  });
  for (const index of train) labels[index] = "train";
  const validating = labels.includes("validation");
  if (!image && !validating) {
    const held = holdOutPositions(train.map((index) => records[index]), holdOutColumn, fraction, seed);
    train.forEach((index, position) => {
      if (held.has(position)) labels[index] = "validation";
    });
  }
  return labels;
}
