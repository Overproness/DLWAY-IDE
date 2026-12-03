// The model results as tables a dashboard can draw: "Model results", "Model curves" and "Model confusion", built from the project's evaluation
// records (lib/ml/modelResults.ts). They are live and read-only: nothing is stored, they are rebuilt from the records whenever those change, so they
// are always current and create no dataset versions. "Save a copy to Data Hub" freezes one as an ordinary dataset.
//
// Each is offered to the dashboard as an inline data source with a reserved id (`live:...`), so the same chart, field list, filter and measure
// machinery works on them as on any dataset.

import type { DataHubCell, InlineDataSource } from "@/lib/dataHub/types";
import { buildModelTables, modelLabels, type AssetLike, type ModelTables } from "./modelResults";
import { summaryOf } from "./explain/summary";

export const LIVE_MODEL_RESULTS_ID = "live:model-results";
export const LIVE_MODEL_CURVES_ID = "live:model-curves";
export const LIVE_MODEL_CONFUSION_ID = "live:model-confusion";
export const LIVE_FEATURE_IMPACT_ID = "live:feature-impact";

export const LIVE_MODEL_SOURCE_IDS: readonly string[] = [LIVE_MODEL_RESULTS_ID, LIVE_MODEL_CURVES_ID, LIVE_MODEL_CONFUSION_ID, LIVE_FEATURE_IMPACT_ID];

export interface LiveTable {
  id: string;
  name: string;
  headers: string[];
  records: Record<string, DataHubCell>[];
}

const iso = (ms: number): string => new Date(ms).toISOString().slice(0, 19).replace("T", " ");

/** One row per model, part, class and metric. */
export function modelResultsTable(tables: ModelTables): LiveTable {
  const headers = ["model", "algorithm", "trained_at", "dataset", "target", "split", "class", "metric", "value", "rows"];
  return {
    id: LIVE_MODEL_RESULTS_ID,
    name: "Model results",
    headers,
    records: tables.results.map((r) => ({
      model: r.model,
      algorithm: r.algorithm,
      trained_at: iso(r.evaluatedAt),
      dataset: r.dataVersionId,
      target: r.target,
      split: r.split,
      class: r.class,
      metric: r.metric,
      value: r.value,
      rows: r.rows,
    })),
  };
}

/** One row per point on a ROC or precision-recall curve. `point` numbers the points of each curve, so a chart can keep every one. */
export function modelCurvesTable(tables: ModelTables): LiveTable {
  const headers = ["model", "split", "class", "curve", "point", "x", "y", "threshold"];
  const counter = new Map<string, number>();
  return {
    id: LIVE_MODEL_CURVES_ID,
    name: "Model curves",
    headers,
    records: tables.curves.map((c) => {
      const key = `${c.model}\u0000${c.split}\u0000${c.class}\u0000${c.curve}`;
      const point = counter.get(key) ?? 0;
      counter.set(key, point + 1);
      return { model: c.model, split: c.split, class: c.class, curve: c.curve, point, x: c.x, y: c.y, threshold: c.threshold };
    }),
  };
}

/** One row per cell of a confusion matrix. */
export function modelConfusionTable(tables: ModelTables): LiveTable {
  const headers = ["model", "split", "actual", "predicted", "count"];
  return {
    id: LIVE_MODEL_CONFUSION_ID,
    name: "Model confusion",
    headers,
    records: tables.confusion.map((c) => ({ model: c.model, split: c.split, actual: c.actual, predicted: c.predicted, count: c.count })),
  };
}

const METHOD_NAMES: Record<string, string> = {
  "tree-shap": "Tree SHAP (exact)",
  linear: "Linear SHAP (exact)",
  "naive-bayes": "Naive Bayes SHAP (exact)",
  adaboost: "AdaBoost SHAP (exact)",
  "kernel-shap": "Kernel SHAP (estimate)",
  "expected-gradients": "Expected gradients (estimate)",
};

/** One row per model, feature and kind of importance: the mean absolute SHAP value, or the drop in the score when the feature is shuffled. `rank` is
 *  1 for the most important feature of a model and kind. */
export function featureImpactTable(explanations: readonly AssetLike[], models: readonly AssetLike[]): LiveTable {
  const headers = ["model", "feature", "kind", "impact", "spread", "rank", "method", "measured_on", "rows"];
  const labels = modelLabels(models);
  const records: Record<string, DataHubCell>[] = [];
  for (const asset of explanations) {
    const summary = summaryOf(asset);
    if (!summary) continue;
    const model = labels.get(summary.modelAssetId) ?? summary.modelName;
    if (summary.shap) {
      const method = METHOD_NAMES[summary.shap.method] ?? summary.shap.method;
      [...summary.shap.impacts]
        .sort((a, b) => b.impact - a.impact)
        .forEach((impact, i) => records.push({ model, feature: impact.feature, kind: "SHAP", impact: impact.impact, spread: null, rank: i + 1, method, measured_on: summary.shap!.target, rows: summary.shap!.rowsExplained }));
    }
    if (summary.permutation) {
      const permutation = summary.permutation;
      [...permutation.features]
        .sort((a, b) => b.mean - a.mean)
        .forEach((f, i) => records.push({ model, feature: f.feature, kind: "Permutation", impact: f.mean, spread: f.std, rank: i + 1, method: "Permutation importance", measured_on: `drop in ${permutation.metric}`, rows: permutation.rows }));
    }
  }
  return { id: LIVE_FEATURE_IMPACT_ID, name: "Feature impact", headers, records };
}

/** A short fingerprint of a table's rows: a dashboard that cached the rows it first read notices a changed table by this and reads it again. */
export function stampOf(records: readonly Record<string, DataHubCell>[]): string {
  let hash = 2166136261;
  const text = JSON.stringify(records);
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `live-${records.length}-${(hash >>> 0).toString(36)}`;
}

export function asSource(table: LiveTable): InlineDataSource {
  return {
    id: table.id,
    name: table.name,
    access: "inline",
    headers: table.headers,
    rows: table.records.map((record) => table.headers.map((h) => record[h])),
    records: table.records,
    versionId: stampOf(table.records),
    kind: "tabular",
    addedAt: 0,
    live: true,
  };
}

/** The live tables for a project's evaluation records, as dashboard data sources. Empty when nothing has been scored, so a project with no models
 *  shows no model tables in its dataset list. */
export function liveModelSources(evaluations: readonly AssetLike[], models: readonly AssetLike[], explanations: readonly AssetLike[] = []): InlineDataSource[] {
  const tables = buildModelTables(evaluations, models);
  const sources = tables.results.length === 0 ? [] : [modelResultsTable(tables), modelCurvesTable(tables), modelConfusionTable(tables)];
  const impact = featureImpactTable(explanations, models);
  if (impact.records.length > 0) sources.push(impact);
  return sources.map(asSource);
}

/** The table's rows as CSV, for "Save a copy": every value written out, quoted where it needs to be. */
export function liveTableCsv(table: Pick<LiveTable, "headers" | "records">): string {
  const cell = (v: DataHubCell): string => {
    const text = v === null || v === undefined ? "" : String(v);
    return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  return [table.headers.join(","), ...table.records.map((r) => table.headers.map((h) => cell(r[h])).join(","))].join("\n");
}
