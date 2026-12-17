// What every model scored, as tables any chart can read. Built from the `evaluationRun` records the Evaluate step leaves in the project, joined with
// the model each one scored. Pure functions over plain records, so they are tested without a project store. Three tables, as in
// transform_and_dashboard_plan.md §4.13:
//   results    one row per model, part (train / validation / test), class and metric
//   curves     one row per point on a ROC or precision-recall curve
//   confusion  one row per cell of a confusion matrix
// plus the two views the Compare models page opens with: precision / recall / F1 by model (M1) and train against validation ROC-AUC (M2).
//
// A model scored twice on the same part keeps only its latest score, so the tables always describe the current state of each model.

import type { ClassificationMetrics, RegressionMetrics } from "./metrics";
import type { ScoreSummary } from "./scoreMetrics";

export type SplitName = "train" | "validation" | "test";

/** The part of a project asset these tables read. */
export interface AssetLike {
  id: string;
  name: string;
  createdAt: number;
  updatedAt?: number;
  metadata: Record<string, unknown>;
}

export interface ModelResultRow {
  model: string;
  modelAssetId: string;
  algorithm: string;
  /** When the score was made. */
  evaluatedAt: number;
  dataVersionId: string;
  target: string;
  split: SplitName;
  /** A class label, "macro" (classes averaged equally), "weighted" (by class size), or "all" for a number about every row. */
  class: string;
  metric: string;
  value: number;
  /** Rows scored. */
  rows: number;
}

export interface ModelCurveRow {
  model: string;
  modelAssetId: string;
  split: SplitName;
  class: string;
  curve: "roc" | "pr";
  x: number;
  y: number;
  threshold: number | null;
}

export interface ModelConfusionRow {
  model: string;
  modelAssetId: string;
  split: SplitName;
  actual: string;
  predicted: string;
  count: number;
}

export interface ModelTables {
  results: ModelResultRow[];
  curves: ModelCurveRow[];
  confusion: ModelConfusionRow[];
}

/** Metrics where a smaller number is the better one. */
export const LOWER_IS_BETTER = new Set(["Log loss", "RMSE", "MAE", "MSE"]);

/** The part of the data a score was made on, in the words the tables use. */
export function splitOf(partition: unknown): SplitName | null {
  if (partition === "train") return "train";
  if (partition === "val" || partition === "validation") return "validation";
  if (partition === "test") return "test";
  return null;
}

const isNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** A name for each model that tells two models with the same name apart. */
export function modelLabels(models: readonly AssetLike[]): Map<string, string> {
  const counts = new Map<string, number>();
  for (const m of models) counts.set(m.name, (counts.get(m.name) ?? 0) + 1);
  return new Map(models.map((m) => [m.id, (counts.get(m.name) ?? 0) > 1 ? `${m.name} (${m.id.slice(-4)})` : m.name]));
}

function algorithmOf(model: AssetLike | undefined): string {
  const named = model?.metadata.algorithm ?? model?.metadata.algorithmName;
  return typeof named === "string" && named.trim() !== "" ? named : "Neural network";
}

/** The latest evaluation of each (model, output, part): an older score of the same thing is replaced by a newer one. */
function latestEvaluations(evaluations: readonly AssetLike[]): AssetLike[] {
  const latest = new Map<string, AssetLike>();
  for (const evaluation of evaluations) {
    const split = splitOf(evaluation.metadata.partition);
    const modelId = evaluation.metadata.modelAssetId;
    if (!split || typeof modelId !== "string") continue;
    const key = `${modelId}\u0000${String(evaluation.metadata.head ?? "")}\u0000${split}`;
    const seen = latest.get(key);
    if (!seen || (evaluation.updatedAt ?? evaluation.createdAt) >= (seen.updatedAt ?? seen.createdAt)) latest.set(key, evaluation);
  }
  return [...latest.values()].sort((a, b) => a.createdAt - b.createdAt);
}

export function buildModelTables(evaluations: readonly AssetLike[], models: readonly AssetLike[]): ModelTables {
  const modelById = new Map(models.map((m) => [m.id, m]));
  const labels = modelLabels(models);
  const tables: ModelTables = { results: [], curves: [], confusion: [] };

  for (const evaluation of latestEvaluations(evaluations)) {
    const meta = evaluation.metadata;
    const split = splitOf(meta.partition)!;
    const modelId = String(meta.modelAssetId);
    const model = modelById.get(modelId);
    const modelName = labels.get(modelId) ?? model?.name ?? evaluation.name;
    const head = typeof meta.head === "string" && meta.head ? ` [${meta.head}]` : "";
    const name = `${modelName}${head}`;
    const rowsScored = isNumber((meta.rows as { scored?: unknown } | undefined)?.scored) ? (meta.rows as { scored: number }).scored : 0;
    const base = {
      model: name,
      modelAssetId: modelId,
      algorithm: algorithmOf(model),
      evaluatedAt: evaluation.updatedAt ?? evaluation.createdAt,
      dataVersionId: typeof meta.dataVersionId === "string" ? meta.dataVersionId : "",
      target: typeof meta.targetColumn === "string" ? meta.targetColumn : "",
      split,
      rows: rowsScored,
    };
    const add = (cls: string, metric: string, value: unknown) => {
      if (isNumber(value)) tables.results.push({ ...base, class: cls, metric, value });
    };

    const metrics = meta.metrics as ClassificationMetrics | RegressionMetrics | undefined;
    if (metrics?.kind === "classification") {
      add("all", "Accuracy", metrics.accuracy);
      for (const [cls, averages] of [["macro", metrics.macro], ["weighted", metrics.weighted]] as const) {
        add(cls, "Precision", averages?.precision);
        add(cls, "Recall", averages?.recall);
        add(cls, "F1", averages?.f1);
      }
      for (const row of metrics.perClass ?? []) {
        add(row.label, "Precision", row.precision);
        add(row.label, "Recall", row.recall);
        add(row.label, "F1", row.f1);
      }
      const labelsInOrder = (metrics.perClass ?? []).map((row) => row.label);
      metrics.confusion?.forEach((counts, actual) =>
        counts.forEach((count, predicted) => {
          if (isNumber(count)) tables.confusion.push({ model: name, modelAssetId: modelId, split, actual: labelsInOrder[actual] ?? String(actual), predicted: labelsInOrder[predicted] ?? String(predicted), count });
        }),
      );
    } else if (metrics?.kind === "regression") {
      add("all", "RMSE", metrics.rmse);
      add("all", "MAE", metrics.mae);
      add("all", "MSE", metrics.mse);
      add("all", "R²", metrics.r2);
    }

    const scores = meta.scores as ScoreSummary | undefined;
    if (scores) {
      add(scores.positiveClass, "ROC-AUC", scores.rocAuc?.value);
      add("macro", "ROC-AUC", scores.rocAuc?.macro);
      add("weighted", "ROC-AUC", scores.rocAuc?.weighted);
      add(scores.positiveClass, "PR-AUC", scores.prAuc?.value);
      add("macro", "PR-AUC", scores.prAuc?.macro);
      add("weighted", "PR-AUC", scores.prAuc?.weighted);
      add("all", "Log loss", scores.logLoss);
      for (const curve of scores.curves ?? []) {
        for (const [kind, points] of [["roc", curve.roc], ["pr", curve.pr]] as const) {
          for (const point of points) tables.curves.push({ model: name, modelAssetId: modelId, split, class: curve.class, curve: kind, x: point.x, y: point.y, threshold: point.threshold });
        }
      }
    }
  }
  return tables;
}

// ---- the views the Compare models page opens with --------------------------------------------------------------------------------------------

export interface ComparisonRow {
  /** The model's name. */
  name: string;
  [measure: string]: number | string;
}

/** The value of one metric for one model on one part, or undefined. */
function lookup(results: readonly ModelResultRow[], model: string, split: SplitName, metric: string, cls: string): number | undefined {
  return results.find((r) => r.model === model && r.split === split && r.metric === metric && r.class === cls)?.value;
}

/** The models that have any result, in the order they were first scored. */
export function modelsIn(results: readonly ModelResultRow[]): string[] {
  return [...new Set(results.map((r) => r.model))];
}

/** M1: precision, recall and F1 of each model on one part, for one class ("macro" averages them equally). Models with none of the three are left out. */
export function precisionRecallF1(results: readonly ModelResultRow[], split: SplitName = "validation", cls = "macro"): { rows: ComparisonRow[]; measures: string[] } {
  const measures = ["Precision", "Recall", "F1"];
  const rows: ComparisonRow[] = [];
  for (const model of modelsIn(results)) {
    const row: ComparisonRow = { name: model };
    let any = false;
    for (const metric of measures) {
      const value = lookup(results, model, split, metric, cls);
      if (value !== undefined) {
        row[metric] = value;
        any = true;
      }
    }
    if (any) rows.push(row);
  }
  return { rows, measures };
}

export interface OverfitRow {
  model: string;
  train: number | null;
  validation: number | null;
  /** Train minus validation: how much better the model does on rows it learned from. Null unless both exist. */
  gap: number | null;
  likelyOverfitting: boolean;
}

/** The gap above which a model is called likely overfitting, as a fraction of the metric's scale. */
export const OVERFITTING_GAP = 0.05;

/** M2: a metric (ROC-AUC by default) on the train rows against the validation rows, per model, with the gap between them. For a metric where a
 *  smaller number is better the gap is validation minus train, so a positive gap is always bad. */
export function trainVersusValidation(results: readonly ModelResultRow[], metric = "ROC-AUC", cls = "macro", threshold = OVERFITTING_GAP): { rows: OverfitRow[]; metric: string } {
  const lowerIsBetter = LOWER_IS_BETTER.has(metric);
  const rows: OverfitRow[] = [];
  for (const model of modelsIn(results)) {
    const train = lookup(results, model, "train", metric, cls) ?? null;
    const validation = lookup(results, model, "validation", metric, cls) ?? null;
    if (train === null && validation === null) continue;
    const gap = train !== null && validation !== null ? (lowerIsBetter ? validation - train : train - validation) : null;
    rows.push({ model, train, validation, gap, likelyOverfitting: gap !== null && gap > threshold });
  }
  return { rows, metric };
}

/** Chart rows for M2: one row per model with its train and validation value, for a clustered column chart. */
export function trainVersusValidationChart(overfit: { rows: OverfitRow[] }): { rows: ComparisonRow[]; measures: string[] } {
  const rows: ComparisonRow[] = [];
  for (const r of overfit.rows) {
    const row: ComparisonRow = { name: r.model };
    if (r.train !== null) row.Train = r.train;
    if (r.validation !== null) row.Validation = r.validation;
    rows.push(row);
  }
  return { rows, measures: ["Train", "Validation"] };
}

/** Each model against each metric on one part, with the best value in every metric marked. For the "All metrics" table. */
export function allMetrics(results: readonly ModelResultRow[], split: SplitName = "validation", cls = "macro"): { metrics: string[]; rows: { model: string; values: Record<string, number>; best: Set<string> }[] } {
  const wanted = results.filter((r) => r.split === split && (r.class === cls || r.class === "all"));
  const metrics = [...new Set(wanted.map((r) => r.metric))];
  const models = modelsIn(wanted);
  const rows = models.map((model) => ({ model, values: {} as Record<string, number>, best: new Set<string>() }));
  for (const metric of metrics) {
    const values = models.map((model) => wanted.find((r) => r.model === model && r.metric === metric)?.value);
    models.forEach((_, i) => {
      if (values[i] !== undefined) rows[i].values[metric] = values[i]!;
    });
    const present = values.filter((v): v is number => v !== undefined);
    if (present.length < 2) continue;
    const best = LOWER_IS_BETTER.has(metric) ? Math.min(...present) : Math.max(...present);
    if (present.every((v) => v === best)) continue;
    values.forEach((v, i) => {
      if (v === best) rows[i].best.add(metric);
    });
  }
  return { metrics, rows };
}

/** Whether the models compared were scored on different versions of their data or on different targets, which makes the comparison unfair. */
export function comparabilityNotes(results: readonly ModelResultRow[]): string[] {
  const notes: string[] = [];
  const versions = new Set(results.filter((r) => r.dataVersionId).map((r) => r.dataVersionId));
  if (versions.size > 1) notes.push("These models were scored on different versions of the data, so the numbers may not compare fairly.");
  const targets = new Set(results.filter((r) => r.target).map((r) => r.target));
  if (targets.size > 1) notes.push(`These models predict different columns (${[...targets].join(", ")}); only models with the same target should be compared.`);
  return notes;
}

// ---- ROC curves ------------------------------------------------------------------------------------------------------------------------------

export interface RocSeries {
  model: string;
  /** The area under this curve: the recorded ROC-AUC when the class has one, else worked out from the curve's own points. */
  auc: number | null;
  points: { x: number; y: number }[];
}

/** Each model's ROC curve on one part of the data, for one class (two classes: the positive class; more: one class against the rest), with the
 *  classes that have curves there. `cls` defaults to the first of them. */
export function rocCurves(tables: Pick<ModelTables, "curves" | "results">, split: SplitName, cls?: string): { classes: string[]; cls: string | null; series: RocSeries[] } {
  const here = tables.curves.filter((c) => c.curve === "roc" && c.split === split);
  const classes = [...new Set(here.map((c) => c.class))];
  const chosen = cls && classes.includes(cls) ? cls : classes[0] ?? null;
  if (chosen === null) return { classes, cls: null, series: [] };
  const byModel = new Map<string, { x: number; y: number }[]>();
  for (const c of here) {
    if (c.class !== chosen) continue;
    const points = byModel.get(c.model) ?? [];
    points.push({ x: c.x, y: c.y });
    byModel.set(c.model, points);
  }
  const series = [...byModel].map(([model, points]) => {
    points.sort((a, b) => a.x - b.x || a.y - b.y);
    const recorded = lookup(tables.results, model, split, "ROC-AUC", chosen);
    // From (0, 0) to (1, 1), as the curve is drawn.
    const path = [{ x: 0, y: 0 }, ...points, { x: 1, y: 1 }];
    let area = 0;
    for (let i = 1; i < path.length; i++) area += (path[i].x - path[i - 1].x) * (path[i].y + path[i - 1].y) / 2;
    return { model, auc: recorded ?? (points.length > 1 ? area : null), points };
  });
  series.sort((a, b) => (b.auc ?? -1) - (a.auc ?? -1) || a.model.localeCompare(b.model));
  return { classes, cls: chosen, series };
}
