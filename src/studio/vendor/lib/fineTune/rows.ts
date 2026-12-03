// Turning a dataset into what a fine-tune is fitted and validated on — and counting, rather than
// hiding, what was left out on the way. Pure: the screen, a pipeline step and the plan all call it.
//
// A row is used only if the model can learn from it: every output has a target for it, and for a
// classifier the label is one of the model's classes. The rows used are split into training rows and
// validation rows: by the data's own train / val column when it has one, otherwise by holding out a
// share of them — shuffled with a seed, and drawn from every class so the validation rows are not a
// single class (sorted data, the commonest kind, would otherwise be validated on its last class only).

import { DEFAULT_VALIDATION_FRACTION } from "./defaults";
import type { TuneHead } from "./model";

export type Row = Record<string, unknown>;

export interface PrepareRowsInput {
  records: readonly Row[];
  heads: readonly TuneHead[];
  /** Per record: "train", "val", or anything else (a "test" row), which is left out. Absent: the rows are split here. */
  partitions?: readonly (string | null | undefined)[] | null;
  valFraction?: number;
  seed?: number;
}

export interface PreparedRows {
  train: Row[];
  val: Row[];
  /** Where the validation rows came from. */
  split: "given" | "held-out";
  /** Rows with no target for at least one output. */
  droppedMissingTarget: number;
  /** Rows whose label is not a class of the model (classifier), or whose target is not a number (regression). */
  droppedUnseenLabel: number;
  /** Rows in a partition that is neither train nor val (a test partition), left alone. */
  leftOut: number;
  /** How many training rows each class has, for the first output when it is a classifier. */
  classCounts: Record<string, number> | null;
}

export const isBlank = (value: unknown): boolean => value === null || value === undefined || value === "" || (typeof value === "number" && Number.isNaN(value));

/** A small seeded generator, so the same data and seed always split the same way. */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffled<T>(items: readonly T[], random: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** Holds out about `fraction` of `usable` for validation, from each class in turn. Every class with
 *  two or more rows keeps at least one in training and gives at least one to validation. */
export function holdOut(usable: readonly Row[], head: TuneHead | undefined, fraction: number, seed: number): { train: Row[]; val: Row[] } {
  if (usable.length < 2 || fraction <= 0) return { train: [...usable], val: [] };
  const random = mulberry32(seed);
  const groups = new Map<string, Row[]>();
  for (const row of usable) {
    const key = head && !head.regression ? String(row[head.targetColumn]) : "";
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  const train: Row[] = [];
  const val: Row[] = [];
  for (const group of groups.values()) {
    const mixed = shuffled(group, random);
    if (mixed.length < 2) {
      train.push(...mixed);
      continue;
    }
    const held = Math.min(mixed.length - 1, Math.max(1, Math.round(mixed.length * fraction)));
    val.push(...mixed.slice(0, held));
    train.push(...mixed.slice(held));
  }
  // The groups were taken in turn; mix them again so training does not see one class after another.
  return { train: shuffled(train, random), val };
}

export function prepareFineTuneRows({ records, heads, partitions, valFraction = DEFAULT_VALIDATION_FRACTION, seed = 42 }: PrepareRowsInput): PreparedRows {
  let droppedMissingTarget = 0;
  let droppedUnseenLabel = 0;
  let leftOut = 0;
  const given = !!partitions;
  const trainRows: Row[] = [];
  const valRows: Row[] = [];
  const pool: Row[] = [];

  records.forEach((record, index) => {
    const partition = given ? partitions![index] : "train";
    if (given && partition !== "train" && partition !== "val") {
      leftOut++;
      return;
    }
    const values = heads.map((head) => record[head.targetColumn]);
    if (values.some(isBlank)) {
      droppedMissingTarget++;
      return;
    }
    const unusable = values.some((value, i) => (heads[i].regression ? Number.isNaN(Number(value)) : !heads[i].classNames.includes(String(value))));
    if (unusable) {
      droppedUnseenLabel++;
      return;
    }
    if (given) (partition === "train" ? trainRows : valRows).push(record);
    else pool.push(record);
  });

  const split = given ? { train: trainRows, val: valRows } : holdOut(pool, heads[0], valFraction, seed);
  const first = heads[0];
  let classCounts: Record<string, number> | null = null;
  if (first && !first.regression) {
    classCounts = Object.fromEntries(first.classNames.map((name) => [name, 0]));
    for (const row of split.train) classCounts[String(row[first.targetColumn])]++;
  }
  return { ...split, split: given ? "given" : "held-out", droppedMissingTarget, droppedUnseenLabel, leftOut, classCounts };
}

/** The columns a feature check looks at: how many rows are blank in each, and the first text value found. */
export function featureProblems(rows: readonly Row[], featureNames: readonly string[]): { blanks: Record<string, number>; text: { column: string; example: string } | null } {
  const blanks: Record<string, number> = {};
  let text: { column: string; example: string } | null = null;
  for (const name of featureNames) {
    for (const row of rows) {
      const value = row[name];
      if (isBlank(value)) blanks[name] = (blanks[name] ?? 0) + 1;
      else if (!text && Number.isNaN(Number(value))) text = { column: name, example: String(value) };
    }
  }
  return { blanks, text };
}
