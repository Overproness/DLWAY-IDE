// Split integrity (M8, §4.2 S1 to S7): does the split let a result be trusted? Rows that are in training and in test, a patient on both sides, a test set older than the training set,
// a class the model never saw, a part too small to measure anything, a part that does not look like the others.

import { isMissing, keyOf, rowsOf, type ScanContext } from "../context";
import { median, plural, percent, psiAdjusted, quantile, sampleOf, share } from "../stats";
import type { CheckNote, IntegrityLimits, Part } from "../types";
import { s1Finding, s3Finding, s4Finding, s5Findings, s6Findings, type Found } from "./splitFindings";

export type { Found } from "./splitFindings";
export interface CheckResult {
  findings: Found[];
  notes: CheckNote[];
}

const EVAL_PARTS: Part[] = ["validation", "test"];

/** "test", "validation", "validation and test": the held-out parts that have rows. */
export function evalWords(context: ScanContext): string {
  const have = EVAL_PARTS.filter((p) => context.part.includes(p));
  return have.length === 2 ? "validation and test" : (have[0] ?? "test");
}

const featureKey = (context: ScanContext) => {
  const columns = context.keyFeatures.map((name) => context.columns.get(name)!);
  return (row: number) => columns.map((column) => keyOf(column[row])).join("\u0001");
};

// ── S1 ─────────────────────────────────────────────────────────────────────────────────────────

/** Rows of a held-out part whose features are identical to those of a training row. */
export function exactDuplicates(context: ScanContext, limits: IntegrityLimits): Found[] {
  const evalRows = rowsOf(context, ...EVAL_PARTS);
  const trainRows = rowsOf(context, "train");
  if (context.keyFeatures.length === 0 || evalRows.length === 0 || trainRows.length === 0) return [];
  const key = featureKey(context);
  const target = context.target ? context.columns.get(context.target)! : null;
  const inTrain = new Map<string, number>();
  const labelsInTrain = new Map<string, Set<string>>();
  for (const row of trainRows) {
    const k = key(row);
    if (!inTrain.has(k)) inTrain.set(k, row);
    if (target) {
      let labels = labelsInTrain.get(k);
      if (!labels) labelsInTrain.set(k, (labels = new Set()));
      labels.add(keyOf(target[row]));
    }
  }
  const affected: number[] = [];
  const pairs: [number, number][] = [];
  let sameLabel = 0;
  for (const row of evalRows) {
    const k = key(row);
    const match = inTrain.get(k);
    if (match === undefined) continue;
    affected.push(row);
    if (pairs.length < limits.evidence) pairs.push([match, row]);
    if (target && labelsInTrain.get(k)?.has(keyOf(target[row]))) sameLabel++;
  }
  if (affected.length === 0) return [];
  return [s1Finding({ where: evalWords(context), evalCount: evalRows.length, affected: affected.length, sameLabel, hasTarget: !!target, part: context.part[affected[0]] ?? "test", rows: affected.slice(0, limits.evidence), pairs, allRows: affected, limit: limits.evidence })];
}

// ── S3 ─────────────────────────────────────────────────────────────────────────────────────────

/** A group (a patient, a customer) with rows in more than one part. */
export function groupOverlap(context: ScanContext, limits: IntegrityLimits): Found[] {
  const evalRows = rowsOf(context, ...EVAL_PARTS);
  if (evalRows.length === 0 || !context.part.includes("train")) return [];
  const out: Found[] = [];
  for (const { column, declared } of context.groups) {
    const values = context.columns.get(column)!;
    const trainGroups = new Set<string>();
    for (const row of rowsOf(context, "train")) if (!isMissing(values[row])) trainGroups.add(keyOf(values[row]));
    const affected = evalRows.filter((row) => !isMissing(values[row]) && trainGroups.has(keyOf(values[row])));
    if (affected.length === 0) continue;
    const shared = new Set(affected.map((row) => keyOf(values[row])));
    out.push(s3Finding({ column, declared, where: evalWords(context), shared: shared.size, values: [...shared], affected: affected.length, evalCount: evalRows.length, rows: sampleOf(affected, limits.evidence), limit: limits.evidence }));
  }
  return out;
}

// ── S4 ─────────────────────────────────────────────────────────────────────────────────────────

function asTime(value: unknown): number | null {
  if (isMissing(value)) return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  const text = String(value).trim();
  if (/^-?\d+(\.\d+)?$/.test(text)) return Number(text);
  const parsed = Date.parse(text);
  return Number.isFinite(parsed) ? parsed : null;
}

/** Held-out rows older than the training rows, when the data is ordered in time. */
export function timeOrder(context: ScanContext, limits: IntegrityLimits): Found[] {
  if (!context.timeColumn) return [];
  const times = context.columns.get(context.timeColumn)!.map(asTime);
  const train = rowsOf(context, "train").map((row) => times[row]).filter((t): t is number => t !== null);
  const evalRows = rowsOf(context, ...EVAL_PARTS).filter((row) => times[row] !== null);
  if (train.length === 0 || evalRows.length === 0) return [];
  const newest = Math.max(...train);
  const early = evalRows.filter((row) => times[row]! < newest);
  const systematic = median(evalRows.map((row) => times[row]!)) < quantile(train, 0.25);
  if (early.length === 0 || (!context.timeOrdered && !systematic)) return [];
  return [s4Finding({ column: context.timeColumn, where: evalWords(context), early: early.length, evalCount: evalRows.length, ordered: context.timeOrdered, rows: sampleOf(early, limits.evidence), limit: limits.evidence })];
}

// ── S5 and S6 ──────────────────────────────────────────────────────────────────────────────────

/** Classes the training rows lack or hold too few of. */
export function classCoverage(context: ScanContext): Found[] {
  if (context.task !== "classification" || !context.target) return [];
  const target = context.columns.get(context.target)!;
  const count = (parts: Part[]) => {
    const counts = new Map<string, number>();
    for (const row of rowsOf(context, ...parts)) if (!isMissing(target[row])) counts.set(keyOf(target[row]), (counts.get(keyOf(target[row])) ?? 0) + 1);
    return counts;
  };
  const train = count(["train"]);
  const evalCounts = count(EVAL_PARTS);
  if (train.size === 0 || evalCounts.size === 0) return [];
  const absent = [...evalCounts.keys()].filter((label) => !train.has(label));
  const rows = absent.length ? rowsOf(context, ...EVAL_PARTS).filter((row) => absent.includes(keyOf(target[row]))) : [];
  const thin = [...train].filter(([, n]) => n < 2).map(([label]) => label).filter((label) => !absent.includes(label));
  return s5Findings({ where: evalWords(context), absent, absentRows: rows.length, evalCount: rowsOf(context, ...EVAL_PARTS).length, rows, thin, trainClasses: train.size });
}

/** An empty part, one too small to measure, or fewer rows than classes. */
export function partSizes(context: ScanContext): Found[] {
  if (context.splitSource === "none") return [];
  const counts: Record<Part, number> = { train: 0, validation: 0, test: 0 };
  for (const p of context.part) if (p) counts[p]++;
  const missing: Partial<Record<"validation" | "test", string[]>> = {};
  let classes: number | null = null;
  if (context.task === "classification" && context.target) {
    const target = context.columns.get(context.target)!;
    const all = new Set(target.filter((v) => !isMissing(v)).map(keyOf));
    classes = all.size;
    for (const part of ["validation", "test"] as const) {
      const rows = rowsOf(context, part);
      if (rows.length === 0 || all.size > 50) continue;
      missing[part] = [...all].filter((label) => !rows.some((row) => keyOf(target[row]) === label));
    }
  }
  return s6Findings(counts, context.n, missing, classes);
}

// ── S7 ─────────────────────────────────────────────────────────────────────────────────────────

/** A feature whose values in the held-out rows are not distributed like the training rows': a hint the split is not random (a sorted file split in order). */
export function shift(context: ScanContext): Found[] {
  const train = rowsOf(context, "train");
  const held = rowsOf(context, ...EVAL_PARTS);
  if (train.length < 20 || held.length < 20) return [];
  const found: { column: string; psi: number }[] = [];
  for (const column of context.features) {
    if (context.kinds.get(column) !== "numeric") continue;
    const values = context.columns.get(column)!;
    const read = (rows: number[]) => rows.map((row) => Number(values[row])).filter((v) => Number.isFinite(v));
    const value = psiAdjusted(read(train), read(held));
    if (value > 0.1) found.push({ column, psi: value });
  }
  if (found.length === 0) return [];
  found.sort((a, b) => b.psi - a.psi);
  const worst = found[0].psi;
  return [
    {
      id: "S7:shift",
      check: "S7",
      category: "split",
      severity: worst > 0.25 ? "warning" : "info",
      title: `${plural(found.length, "feature")} ${found.length === 1 ? "looks" : "look"} different in ${evalWords(context)} than in training (most: ${found[0].column}, PSI ${worst.toFixed(2)})`,
      why: "On a random split every feature looks alike in every part. A large difference suggests the rows were split in the order they came in, or by something that changes what they look like.",
      measure: { affectedRows: held.length, share: share(held.length, context.n), score: worst },
      evidence: { columns: found.slice(0, 10).map((f) => f.column), limit: 10 },
      fixes: [{ kind: "resplit", label: "Split again at random, stratified", mode: "stratified" }],
    },
  ];
}

export { percent };
