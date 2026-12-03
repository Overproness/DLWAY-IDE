// The rows a search trains and scores on. The test rows are NEVER among them: a search tries many settings and keeps the best, so any rows it scores on are
// partly "used up" by the choice, and the test rows must stay unseen to say honestly how the chosen model does.
//
//   validation   train on the train rows, score on the validation rows (the data's own, or a seeded 20% hold-out when it has none): one fit per trial
//   k-fold       pool the train and validation rows, split them into k parts (each class spread evenly), and for each part train on the others and score on
//                it; a trial's score is the mean over the k fits. k times the work, a steadier score.
//
// Each fit gets its own copy of the rows with a "split" column of train and val, which is what the training scripts read.

import { partitionDatasetRows } from "../runEvaluation";
import { makeRandom, shuffleInPlace } from "../explain/random";

type Row = Record<string, unknown>;

export type ValidationPlan = { kind: "validation" } | { kind: "folds"; folds: number } | { kind: "leave-one-out" };

/** Leave-one-out trains one model per row (or per group), so it is only offered where that many fits are affordable. */
export const LEAVE_ONE_OUT_MAX = 300;

export interface Fit {
  records: Row[];
  headers: string[];
  trainRows: number;
  valRows: number;
}

export interface TrialData {
  fits: Fit[];
  /** What was left out: the test rows (never used), and rows with no target. */
  excluded: { test: number; missingTarget: number };
  plan: ValidationPlan;
  /** In words, for the record. */
  description: string;
}

/** A fit with only a share of its train rows (every validation row stays, so every rung is scored on the same rows). Each class keeps its share, so none disappears; the rows
 *  kept are the same ones every time for the same seed, in their original order. */
export function thinFit(fit: Fit, fraction: number, target: string, seed: number, regression: boolean): Fit {
  if (fraction >= 1) return fit;
  const train = fit.records.slice(0, fit.trainRows);
  const val = fit.records.slice(fit.trainRows);
  const groups = new Map<string, number[]>();
  train.forEach((row, i) => {
    const key = regression ? "" : String(row[target]);
    groups.set(key, [...(groups.get(key) ?? []), i]);
  });
  const random = makeRandom(seed ^ 0x9e3779b1);
  const kept: number[] = [];
  for (const key of [...groups.keys()].sort()) {
    const members = shuffleInPlace([...groups.get(key)!], random);
    kept.push(...members.slice(0, Math.max(1, Math.ceil(members.length * fraction))));
  }
  kept.sort((a, b) => a - b);
  return { ...fit, records: [...kept.map((i) => train[i]), ...val], trainRows: kept.length };
}

const isMissing = (v: unknown): boolean => v === null || v === undefined || (typeof v === "string" && v.trim() === "");

export function describePlan(plan: ValidationPlan, grouped?: string): string {
  if (plan.kind === "validation") return "train rows, scored on validation rows";
  if (plan.kind === "leave-one-out") return `leave-one-out cross-validation on the train and validation rows: one model for every ${grouped ? `${grouped}` : "row"}, scored on the one it left out`;
  return `${plan.folds}-fold cross-validation on the train and validation rows${grouped ? `, the rows of one ${grouped} kept together` : ""}`;
}

export function prepareTrialData(input: {
  records: readonly Row[];
  headers: readonly string[];
  target: string;
  regression: boolean;
  seed: number;
  plan: ValidationPlan;
  /** The column that says which rows belong together (the Schema editor's group role). In cross-validation every group falls in ONE fold, so the model is never scored on a customer it
   *  trained on. */
  groupColumn?: string;
}): TrialData {
  const { records, target, regression, plan } = input;
  const groupColumn = input.groupColumn && input.headers.includes(input.groupColumn) ? input.groupColumn : undefined;
  const headers = input.headers.includes("split") ? [...input.headers] : [...input.headers, "split"];
  const partitions = partitionDatasetRows(records, input.headers, regression ? null : target);
  const keep = (indices: number[]): number[] => indices.filter((i) => !isMissing(records[i][target]));
  const train = keep(partitions.train);
  const val = keep(partitions.val);
  const missingTarget = partitions.train.length + partitions.val.length - train.length - val.length;
  const excluded = { test: partitions.test.length, missingTarget };

  const fit = (trainIdx: number[], valIdx: number[]): Fit => ({
    records: [...trainIdx.map((i) => ({ ...records[i], split: "train" })), ...valIdx.map((i) => ({ ...records[i], split: "val" }))],
    headers,
    trainRows: trainIdx.length,
    valRows: valIdx.length,
  });

  if (plan.kind === "validation") {
    if (train.length === 0) throw new Error("There are no train rows to search on.");
    if (val.length === 0) throw new Error("There are no validation rows to score the trials on.");
    return { fits: [fit(train, val)], excluded, plan, description: describePlan(plan) };
  }

  const pool = [...train, ...val];
  const unitOf = (i: number): string => {
    if (!groupColumn) return String(i);
    const value = records[i][groupColumn];
    return isMissing(value) ? `\u0000row:${i}` : String(value);
  };
  const k = plan.kind === "leave-one-out" ? new Set(pool.map(unitOf)).size : Math.max(2, Math.floor(plan.folds));
  if (plan.kind === "leave-one-out") {
    if (k < 3) throw new Error(`There are only ${k} ${groupColumn ? `different values of ${groupColumn}` : "rows"} to leave out one at a time.`);
    if (k > LEAVE_ONE_OUT_MAX) throw new Error(`Leave-one-out trains one model for each of the ${k.toLocaleString()} ${groupColumn ? `values of ${groupColumn}` : "rows"}, which is too many to search with (the limit is ${LEAVE_ONE_OUT_MAX}). Use k-fold cross-validation.`);
  } else if (pool.length < k * 2) throw new Error(`There are only ${pool.length} rows to search on, too few for ${k} folds.`);
  const random = makeRandom(input.seed ^ 0x2545f491);
  const foldOf = new Map<number, number>();
  if (plan.kind === "leave-one-out") {
    // Every row (or, with a group column, every group) is a fold of its own.
    const folds = new Map<string, number>();
    for (const i of pool) {
      const unit = unitOf(i);
      if (!folds.has(unit)) folds.set(unit, folds.size);
      foldOf.set(i, folds.get(unit) as number);
    }
  } else if (groupColumn) {
    // Whole groups are dealt, never rows: the groups, in a seeded order, each go to the fold that has the fewest rows so far, so the folds come out close in size.
    const byGroup = new Map<string, number[]>();
    for (const i of pool) {
      const value = records[i][groupColumn];
      const key = isMissing(value) ? `\u0000row:${i}` : String(value);
      byGroup.set(key, [...(byGroup.get(key) ?? []), i]);
    }
    if (byGroup.size < k) throw new Error(`There are only ${byGroup.size} different values of ${groupColumn} to keep together, too few for ${k} folds.`);
    const sizes = new Array<number>(k).fill(0);
    for (const members of shuffleInPlace([...byGroup.keys()].sort().map((key) => byGroup.get(key)!), random)) {
      const fold = sizes.indexOf(Math.min(...sizes));
      for (const i of members) foldOf.set(i, fold);
      sizes[fold] += members.length;
    }
  } else {
    // Each class is dealt round-robin into the folds, so every fold has about the same mix.
    const groups = new Map<string, number[]>();
    for (const i of pool) {
      const key = regression ? "" : String(records[i][target]);
      groups.set(key, [...(groups.get(key) ?? []), i]);
    }
    let deal = 0;
    for (const members of [...groups.keys()].sort().map((key) => groups.get(key)!)) {
      for (const i of shuffleInPlace([...members], random)) foldOf.set(i, deal++ % k);
    }
  }
  const fits = Array.from({ length: k }, (_, f) => {
    const inFold = pool.filter((i) => foldOf.get(i) === f);
    return fit(pool.filter((i) => foldOf.get(i) !== f), inFold);
  });
  return { fits, excluded, plan, description: describePlan(plan, groupColumn) };
}

/** The one fit that holds the test rows: train on the train rows, and the test rows are the ones to score. Null when the data has no test rows. It is used ONCE, when a search ends, to say
 *  how the best settings do on rows no trial ever scored on. */
export function prepareTestFit(input: { records: readonly Row[]; headers: readonly string[]; target: string; regression: boolean }): (Fit & { testRows: number }) | null {
  const { records, target, regression } = input;
  const headers = input.headers.includes("split") ? [...input.headers] : [...input.headers, "split"];
  const partitions = partitionDatasetRows(records, input.headers, regression ? null : target);
  const present = (indices: number[]) => indices.filter((i) => !isMissing(records[i][target]));
  const train = present(partitions.train);
  const val = present(partitions.val);
  const test = present(partitions.test);
  if (test.length === 0 || train.length === 0) return null;
  return {
    records: [...train.map((i) => ({ ...records[i], split: "train" })), ...val.map((i) => ({ ...records[i], split: "val" })), ...test.map((i) => ({ ...records[i], split: "test" }))],
    headers,
    trainRows: train.length,
    valRows: val.length,
    testRows: test.length,
  };
}

/** The smallest number of validation rows any class has: how few rows a score on one class rests on. Null for a number target, or when there are no validation rows. */
export function smallestClassInValidation(data: TrialData, target: string): number | null {
  const counts = new Map<string, number>();
  for (const fit of data.fits) for (const row of fit.records.slice(fit.trainRows)) counts.set(String(row[target]), (counts.get(String(row[target])) ?? 0) + 1);
  if (counts.size === 0) return null;
  // Over several folds each row is validated once, so the counts add up to the pool's; for one fit they are the validation rows'.
  return Math.min(...counts.values());
}

/** A warning when a search has tried many more settings than there are validation rows of its rarest class: a search keeps the best of many scores, and the more trials against the fewer
 *  rows, the more likely the best one is just the luckiest on those rows. Null when there is nothing to say. */
export function overfittingWarning(trials: number, smallestClassRows: number | null): string | null {
  if (smallestClassRows === null || smallestClassRows <= 0) return null;
  if (trials <= 2 * smallestClassRows) return null;
  return `${trials} trials were scored on validation rows of which the rarest class has only ${smallestClassRows}. The best of that many scores may simply be the luckiest on those rows. Check the test score below before trusting it, or score the trials by cross-validation.`;
}
