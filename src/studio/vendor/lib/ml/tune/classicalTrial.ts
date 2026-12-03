// One trial of a search over a classical model: apply the settings to the algorithm's node, turn the graph into its training script (the generator Model
// Builder uses), run it on each fit's rows in a pool worker, and score the fitted model on the validation rows of that fit. A trial with several fits
// (k-fold) scores the mean.

import { generateClassicalCode } from "@/components/studio/builder/classicalCodeGenerator";
import type { BuilderNodeData } from "@/components/studio/builder/types";
import type { DatasetMLSchema } from "@/lib/dataHub/schema/mlSchema";
import { buildClassicalModelFile } from "../classical/file";
import type { ClassicalModelFile } from "../classical/types";
import { ClassicalPool } from "./classicalWorker";
import { thinFit, type Fit } from "./data";
import type { TrialContext, TrialOutcome } from "./study";
import { poolPredictions, predictionsOf, scoreModelOn, scorePredictions, type Predictions, type TuneMetric } from "./metrics";
import { applyToConfig } from "./spaces";
import type { TrialData } from "./data";
import type { Params } from "./types";

export interface ClassicalTrialSetup {
  nodes: BuilderNodeData[];
  /** The algorithm node being tuned. */
  nodeId: string;
  target: string;
  metric: TuneMetric;
  /** Seeds the algorithm: every trial uses it, so trials differ only in their settings. */
  seed: number;
  data: TrialData;
  pool: ClassicalPool;
  name?: string;
  /** The Schema Editor's column roles: id, timestamp and ignored columns are left out of the features, as when the model is trained. */
  mlSchema?: DatasetMLSchema;
  /** The target is a number: thinning the train rows spreads no classes. */
  regression?: boolean;
}

/** The shares of the train rows a trial is tried on first, when poor trials are to be stopped early: a trial that is clearly behind on a ninth of the rows, or a third of them, is not
 *  worth the whole. Left out when there are too few rows for a share to mean anything. */
export const FIDELITY_SHARES = [1 / 9, 1 / 3];
export const MIN_ROWS_AT_FIRST_RUNG = 20;

export function fidelityRungs(data: { fits: readonly Pick<Fit, "trainRows">[]; plan?: { kind: string } }): number[] {
  // A leave-one-out fit is scored on one row (or one group), so a score on a thinned fit says nothing a pooled one would not.
  if (data.plan?.kind === "leave-one-out") return [];
  const smallest = Math.min(...data.fits.map((f) => f.trainRows));
  return FIDELITY_SHARES.filter((share) => smallest * share >= MIN_ROWS_AT_FIRST_RUNG);
}

/** The graph with a trial's settings on the algorithm node. */
export function nodesWithParams(nodes: readonly BuilderNodeData[], nodeId: string, params: Params): BuilderNodeData[] {
  return nodes.map((n) => (n.id === nodeId ? { ...n, config: applyToConfig(n.config, params) } : n));
}

type Row = Record<string, unknown>;

/** One fit: train on its train rows with the settings; the model, and the validation rows the script held apart (which the model has never seen). */
async function trainFit(setup: ClassicalTrialSetup, fitIndex: number, params: Params, signal?: AbortSignal, share = 1): Promise<{ file: ClassicalModelFile; valRows: Row[] }> {
  const fit = thinFit(setup.data.fits[fitIndex], share, setup.target, setup.seed, !!setup.regression);
  const code = generateClassicalCode(nodesWithParams(setup.nodes, setup.nodeId, params), { name: setup.name ?? "search", headers: fit.headers, rows: [], records: fit.records as Record<string, string | number>[], mlSchema: setup.mlSchema, targetColumn: setup.target }, { seed: setup.seed });
  // When it cannot make a script the generator returns a one-line comment saying why.
  if (!code.includes("dlway.reportMetrics")) throw new Error(code.split("\n")[0].replace(/^\/\/\s*/, "") || "No training script could be made from this graph.");
  const payload = (await setup.pool.run({ code, hubData: fit.records, dataHeaders: fit.headers, signal })) as { partitions?: { val?: number[] } } | null;
  const built = buildClassicalModelFile(payload, { name: setup.name ?? "search", targetColumn: setup.target, trainRows: fit.trainRows });
  if (!built.ok) throw new Error(built.message);
  // The validation rows are the ones the script held apart, so the model has never seen them.
  const valIndices = payload?.partitions?.val ?? [];
  const valRows = valIndices.map((i) => fit.records[i]).filter(Boolean);
  if (valRows.length === 0) throw new Error("The script held no rows apart to score on.");
  return { file: built.file, valRows };
}

/** The score of one fit: train on its train rows with the settings, score on its validation rows. */
export async function scoreFit(setup: ClassicalTrialSetup, fitIndex: number, params: Params, signal?: AbortSignal, share = 1): Promise<number> {
  const { file, valRows } = await trainFit(setup, fitIndex, params, signal, share);
  const score = scoreModelOn(file, valRows, setup.metric);
  if (score === null || !Number.isFinite(score)) throw new Error("The model could not be scored on the validation rows.");
  return score;
}

export interface FoldScore {
  fold: number;
  trainRows: number;
  validationRows: number;
  /** The metric on this fold's validation rows; for leave-one-out, the share right (a class) or the absolute error (a number) on the one row or group left out. */
  score: number | null;
}

export interface CrossValidation {
  /** One entry per fold; for leave-one-out, one per row or group. */
  folds: FoldScore[];
  leaveOneOut: boolean;
  /** The mean and standard deviation of the fold scores (for k-fold). */
  mean: number | null;
  sd: number | null;
  /** The metric over the predictions of every fold taken together: how a model of this kind does on rows it has not seen. For leave-one-out this is the score of the search. */
  pooled: number | null;
}

/** What each unit left out scored: the share of its rows right, or its mean absolute error. */
function perUnit(p: Predictions): number {
  if (p.task === "classification") return p.predicted.filter((v, i) => v === p.actual[i]).length / p.predicted.length;
  return p.values.reduce((s, v, i) => s + Math.abs(v - p.actual[i]), 0) / p.values.length;
}

/** Train on every fold and say how each did: a table of the score in each fold, and the score of all their predictions together. */
export async function crossValidate(setup: ClassicalTrialSetup, params: Params, signal?: AbortSignal): Promise<CrossValidation> {
  const leaveOneOut = setup.data.plan.kind === "leave-one-out";
  const parts: Predictions[] = [];
  const folds: FoldScore[] = [];
  for (let f = 0; f < setup.data.fits.length; f++) {
    const { file, valRows } = await trainFit(setup, f, params, signal);
    const p = predictionsOf(file, valRows);
    if (p) parts.push(p);
    const score = !p ? null : leaveOneOut ? perUnit(p) : scorePredictions(p, setup.metric);
    folds.push({ fold: f + 1, trainRows: setup.data.fits[f].trainRows, validationRows: setup.data.fits[f].valRows, score: score !== null && Number.isFinite(score) ? score : null });
  }
  const pooledPredictions = poolPredictions(parts);
  const pooled = pooledPredictions ? scorePredictions(pooledPredictions, setup.metric) : null;
  const scores = leaveOneOut ? [] : folds.map((f) => f.score).filter((v): v is number => v !== null);
  const mean = scores.length > 0 ? scores.reduce((a, b) => a + b, 0) / scores.length : null;
  const sd = scores.length > 1 && mean !== null ? Math.sqrt(scores.reduce((s, v) => s + (v - mean) ** 2, 0) / (scores.length - 1)) : null;
  return { folds, leaveOneOut, mean, sd, pooled: pooled !== null && Number.isFinite(pooled) ? pooled : null };
}

/** The score of a trial over all its fits: the mean of the fits, or, for leave-one-out, the metric over every left-out row's prediction. */
async function scoreAllFits(setup: ClassicalTrialSetup, params: Params, signal?: AbortSignal, share = 1): Promise<number> {
  if (setup.data.plan.kind === "leave-one-out") {
    const parts: Predictions[] = [];
    for (let f = 0; f < setup.data.fits.length; f++) {
      const { file, valRows } = await trainFit(setup, f, params, signal, share);
      const p = predictionsOf(file, valRows);
      if (p) parts.push(p);
    }
    const pooled = poolPredictions(parts);
    const score = pooled ? scorePredictions(pooled, setup.metric) : null;
    if (score === null || !Number.isFinite(score)) throw new Error("The left-out rows could not be scored.");
    return score;
  }
  let total = 0;
  for (let f = 0; f < setup.data.fits.length; f++) total += await scoreFit(setup, f, params, signal, share);
  return total / setup.data.fits.length;
}

/** The best settings scored ONCE on the test rows, which no trial was scored on: train on the train rows with these settings, score on the test rows. Throws a message when it cannot. */
export async function scoreOnTest(setup: ClassicalTrialSetup, fit: Fit, params: Params, signal?: AbortSignal): Promise<number> {
  const code = generateClassicalCode(nodesWithParams(setup.nodes, setup.nodeId, params), { name: setup.name ?? "search", headers: fit.headers, rows: [], records: fit.records as Record<string, string | number>[], mlSchema: setup.mlSchema, targetColumn: setup.target }, { seed: setup.seed });
  if (!code.includes("dlway.reportMetrics")) throw new Error(code.split("\n")[0].replace(/^\/\/\s*/, "") || "No training script could be made from this graph.");
  const payload = (await setup.pool.run({ code, hubData: fit.records, dataHeaders: fit.headers, signal })) as { partitions?: { test?: number[] } } | null;
  const built = buildClassicalModelFile(payload, { name: setup.name ?? "search", targetColumn: setup.target, trainRows: fit.trainRows });
  if (!built.ok) throw new Error(built.message);
  const testRows = (payload?.partitions?.test ?? []).map((i) => fit.records[i]).filter(Boolean);
  if (testRows.length === 0) throw new Error("The script held no test rows apart to score on.");
  const score = scoreModelOn(built.file, testRows, setup.metric);
  if (score === null || !Number.isFinite(score)) throw new Error("The model could not be scored on the test rows.");
  return score;
}

/** A trial that can be stopped early: tried on a ninth of the train rows, then a third, then all of them, reporting its score at each (`context.report` says whether it is clearly behind
 *  the others at that point). A trial stopped returns the score it had; one that goes the whole way returns the same score as `evaluateClassicalTrial`. */
export async function evaluateClassicalTrialWithStops(setup: ClassicalTrialSetup, params: Params, context: TrialContext): Promise<TrialOutcome> {
  const fits = setup.data.fits.length;
  let step = 0;
  for (const share of fidelityRungs(setup.data)) {
    let total = 0;
    for (let f = 0; f < fits; f++) total += await scoreFit(setup, f, params, context.signal, share);
    const score = total / fits;
    if (context.report(step++, score)) return { value: score, pruned: true };
  }
  const value = await scoreAllFits(setup, params, context.signal);
  context.report(step, value);
  return value;
}

/** The score of a trial: the mean over its fits, run one after another. */
export async function evaluateClassicalTrial(setup: ClassicalTrialSetup, params: Params, signal?: AbortSignal): Promise<number> {
  return scoreAllFits(setup, params, signal);
}
