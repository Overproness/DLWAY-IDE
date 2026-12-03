// The "Compare models" dashboard page: the charts of the Power BI lab (M1 precision, recall and F1 by model; M2 train against validation ROC-AUC) and
// the rest of a model comparison, drawn from the live model tables (lib/ml/modelTables.ts). It is added to the project's dashboard the first time two
// models that predict the same column have been scored, and "Reset page" builds it again. Charts are ordinary dashboard widgets, so every change
// the person makes to them is kept: an existing page is never overwritten except by an explicit reset.

import {
  DEFAULT_MARKS,
  createDashboardPage,
  createShelfState,
  type CalculatedField,
  type DashboardPage,
  type DashboardWidget,
  type Field,
  type FilterCondition,
  type MarksConfig,
} from "@/components/studio/dashboard/types";
import { acceptExternalDashboard, currentDashboardDocument, saveDashboardDocument, type DashboardDocument } from "@/lib/dashboard-store";
import { getAssetsByType } from "@/lib/project-store";
import { LIVE_FEATURE_IMPACT_ID, LIVE_MODEL_CONFUSION_ID, LIVE_MODEL_CURVES_ID, LIVE_MODEL_RESULTS_ID, featureImpactTable } from "./modelTables";
import { buildModelTables, modelsIn, OVERFITTING_GAP, type ModelResultRow } from "./modelResults";

export const COMPARE_MODELS_PAGE_ID = "compare-models";
export const OVERFIT_GAP_FIELD_ID = "compare-models-gap";

const dimension = (id: string): Field => ({ id, name: id, type: "dimension" });
const measure = (id: string, agg: Field["agg"] = "avg", name = id): Field => ({ id, name, type: "measure", agg });

const PERCENT: MarksConfig["valueFormat"] = { kind: "percentage", decimalPlaces: 1, percentageStored: "fraction" };
const SCORE: MarksConfig["valueFormat"] = { kind: "number", decimalPlaces: 3 };

/** The calculated measure behind the overfitting chart: how much better each model does on the rows it learned from. Worked out per model, from
 *  that model's own train and validation ROC-AUC rows. */
export function overfittingGapField(): CalculatedField {
  return {
    id: OVERFIT_GAP_FIELD_ID,
    name: "Overfitting gap (ROC-AUC)",
    expression: 'AVERAGEIF([value], [split] = "train") - AVERAGEIF([value], [split] = "validation")',
    resultType: "measure",
    datasetId: LIVE_MODEL_RESULTS_ID,
  };
}

export interface ComparePageInput {
  /** The model names in the live tables, for the confusion matrix (which shows one model at a time). */
  models: string[];
  /** The targets and dataset versions the models were scored on, for the slicers: with more than one, the first of each is picked so the page never mixes them. */
  targets?: string[];
  datasets?: string[];
  /** What was scored: a category (classification) and / or a number (regression). Without this the classification charts are drawn. */
  kinds?: { classification: boolean; regression: boolean };
  /** Feature impact has rows (an Explain run was made), so its chart is drawn. */
  hasFeatureImpact?: boolean;
}

export const COMPARE_SLICER_IDS = { dataset: "compare-slicer-dataset", target: "compare-slicer-target", split: "compare-slicer-split" } as const;

/** What the models in some results were scored on, for the page to draw the charts that fit. */
export function compareInputFrom(results: readonly ModelResultRow[], hasFeatureImpact = false): ComparePageInput {
  const kinds = {
    classification: results.some((r) => r.metric === "ROC-AUC" || r.metric === "Precision" || r.metric === "Accuracy" || r.metric === "F1"),
    regression: results.some((r) => r.metric === "RMSE" || r.metric === "MAE" || r.metric === "R²"),
  };
  return {
    models: modelsIn(results),
    targets: [...new Set(results.map((r) => r.target).filter(Boolean))],
    datasets: [...new Set(results.map((r) => r.dataVersionId).filter(Boolean))],
    kinds,
    hasFeatureImpact,
  };
}

/** The page and the calculated measure it needs. */
export function buildCompareModelsPage(input: ComparePageInput): { page: DashboardPage; calculatedFields: CalculatedField[] } {
  const kinds = input.kinds ?? { classification: true, regression: false };
  // The page is as tall as its rows need; the charts are placed in a grid of two columns below the slicers.
  const page: DashboardPage = { ...createDashboardPage("Compare models"), id: COMPARE_MODELS_PAGE_ID };
  const conditions: FilterCondition[] = [];
  const widgets: DashboardWidget[] = [];
  const W = 620;
  const H = 330;
  const gap = 20;
  // The slicers are tall enough to show their search box, their values as tiles and their footer, so the page says which target and which part it is about.
  const SLICER_HEIGHT = 118;
  const top = SLICER_HEIGHT + 24;
  let cell = 0;
  const nextBox = () => {
    const column = cell % 2;
    const row = Math.floor(cell / 2);
    cell++;
    return { x: column * (W + gap), y: top + row * (H + gap), width: W, height: H };
  };

  const add = (
    id: string,
    chartType: DashboardWidget["chartType"],
    datasetId: string,
    shelves: Partial<DashboardWidget["shelves"]>,
    marks: Partial<MarksConfig>,
    filters: { field: string; values: string[] }[] = [],
    options: { slicerExclusions?: string[]; calc?: FilterCondition[] } = {},
  ) => {
    widgets.push({ id, datasetId, chartType, shelves: { ...createShelfState(), ...shelves }, marks: { ...DEFAULT_MARKS, ...marks }, ...nextBox(), ...(options.slicerExclusions ? { slicerExclusions: options.slicerExclusions } : {}) });
    filters.forEach((f, i) => conditions.push({ id: `${id}-filter-${i}`, field: f.field, fieldType: "dimension", op: "in", values: f.values, scope: "visual", widgetId: id }));
    options.calc?.forEach((c, i) => conditions.push({ ...c, id: `${id}-extra-${i}`, scope: "visual", widgetId: id }));
  };

  // Slicers across the top: which dataset version, which target and which part (validation or test) the page is about. With several targets or dataset versions the first is picked, since
  // a comparison across them would set unlike numbers side by side.
  const slicer = (id: string, field: string, title: string, selection: string[], i: number) =>
    widgets.push({
      id,
      datasetId: LIVE_MODEL_RESULTS_ID,
      chartType: "slicer",
      shelves: { ...createShelfState(), columns: [dimension(field)] },
      marks: { ...DEFAULT_MARKS, title, slicerStyle: "tile" },
      sliceSelection: selection,
      x: i * 420,
      y: 0,
      width: 400,
      height: SLICER_HEIGHT,
    });
  slicer(COMPARE_SLICER_IDS.dataset, "dataset", "Dataset version", (input.datasets ?? []).length > 1 ? [input.datasets![0]] : [], 0);
  slicer(COMPARE_SLICER_IDS.target, "target", "Target", (input.targets ?? []).length > 1 ? [input.targets![0]] : [], 1);
  slicer(COMPARE_SLICER_IDS.split, "split", "Part of the data", ["validation"], 2);
  // A chart that sets two parts side by side (train against validation) must not be narrowed to one by the part slicer.
  const bothParts = { slicerExclusions: [COMPARE_SLICER_IDS.split] };

  if (kinds.classification) {
    // M1: precision, recall and F1 of each model, with the classes averaged equally, on the part the slicer picks.
    add(
      "compare-m1",
      "clustered-column",
      LIVE_MODEL_RESULTS_ID,
      { columns: [dimension("model")], rows: [measure("value")], color: [dimension("metric")] },
      { title: "Precision, recall and F1 by model", showLabels: true, showLegend: true, valueFormat: PERCENT, yAxisMin: 0, yAxisMax: 1 },
      [{ field: "class", values: ["macro"] }, { field: "metric", values: ["Precision", "Recall", "F1"] }],
    );
    // M2: ROC-AUC on the train rows against the validation rows.
    add(
      "compare-m2",
      "clustered-column",
      LIVE_MODEL_RESULTS_ID,
      { columns: [dimension("model")], rows: [measure("value")], color: [dimension("split")] },
      { title: "Train against validation ROC-AUC", showLabels: true, showLegend: true, valueFormat: SCORE, yAxisMin: 0, yAxisMax: 1 },
      [{ field: "metric", values: ["ROC-AUC"] }, { field: "class", values: ["macro"] }, { field: "split", values: ["train", "validation"] }],
      bothParts,
    );
    // The gap between the two, per model, with the line past which a model is called likely overfitting.
    add(
      "compare-gap",
      "bar",
      LIVE_MODEL_RESULTS_ID,
      { columns: [dimension("model")], rows: [{ id: `__calc_${OVERFIT_GAP_FIELD_ID}`, name: overfittingGapField().name, type: "measure", calc: true, formulaMeasure: true }] },
      {
        title: `Overfitting gap (a bar past ${OVERFITTING_GAP} is likely overfitting)`,
        showLabels: true,
        valueFormat: SCORE,
        referenceMarks: [{ id: "overfit-limit", kind: "line", type: "constant", value: OVERFITTING_GAP, label: "Likely overfitting above {value}", color: "#ef4444" }],
      },
      [{ field: "metric", values: ["ROC-AUC"] }, { field: "class", values: ["macro"] }, { field: "split", values: ["train", "validation"] }],
      bothParts,
    );
    // Every metric of every model, side by side.
    add(
      "compare-all",
      "matrix",
      LIVE_MODEL_RESULTS_ID,
      { columns: [dimension("model")], color: [dimension("metric")], rows: [measure("value")] },
      { title: "All metrics", showLabels: true, valueFormat: SCORE, showTotals: false },
      [{ field: "class", values: ["macro", "all"] }],
    );
    // ROC curves: every point of each model's curve (the point number keeps them apart).
    add(
      "compare-roc",
      "scatter",
      LIVE_MODEL_CURVES_ID,
      { rows: [measure("x", "avg", "False positive rate")], columns: [measure("y", "avg", "True positive rate")], color: [dimension("model")], detail: [dimension("point")] },
      { title: "ROC curves", showLegend: true, xAxisTitle: "False positive rate", yAxisTitle: "True positive rate" },
      [{ field: "curve", values: ["roc"] }],
    );
    // The confusion matrix of one model. Pick another model in this chart's filter.
    const first = input.models[0];
    add(
      "compare-confusion",
      "heatmap",
      LIVE_MODEL_CONFUSION_ID,
      { columns: [dimension("actual")], color: [dimension("predicted")], rows: [measure("count", "sum")] },
      { title: `Confusion matrix${first ? `: ${first}` : ""}`, showLabels: true },
      first ? [{ field: "model", values: [first] }] : [],
    );
  }

  if (kinds.regression) {
    // For a number as the target: how far off each model is, and whether it is worse on rows it has not seen.
    add(
      "compare-regression-errors",
      "clustered-column",
      LIVE_MODEL_RESULTS_ID,
      { columns: [dimension("model")], rows: [measure("value")], color: [dimension("metric")] },
      { title: "RMSE, MAE and R² by model", showLabels: true, showLegend: true, valueFormat: SCORE },
      [{ field: "metric", values: ["RMSE", "MAE", "R²"] }, { field: "class", values: ["all"] }],
    );
    add(
      "compare-regression-train-validation",
      "clustered-column",
      LIVE_MODEL_RESULTS_ID,
      { columns: [dimension("model")], rows: [measure("value")], color: [dimension("split")] },
      { title: "Train against validation RMSE", showLabels: true, showLegend: true, valueFormat: SCORE },
      [{ field: "metric", values: ["RMSE"] }, { field: "split", values: ["train", "validation"] }],
      bothParts,
    );
  }

  if (input.hasFeatureImpact) {
    // Which features move each model's predictions most (from an Explain run): the ten with the biggest impact, by model.
    add(
      "compare-feature-impact",
      "bar",
      LIVE_FEATURE_IMPACT_ID,
      { columns: [dimension("feature")], rows: [measure("impact")], color: [dimension("model")] },
      { title: "Feature impact: the ten that matter most", showLabels: true, showLegend: true, valueFormat: SCORE },
      [],
      { slicerExclusions: Object.values(COMPARE_SLICER_IDS), calc: [{ id: "", field: "rank", fieldType: "measure", op: "lte", numValue: 10, scope: "visual" }] },
    );
  }

  page.widgets = widgets;
  page.filterConditions = conditions;
  page.canvas = { width: 1280, height: top + Math.ceil(cell / 2) * (H + gap) };
  return { page, calculatedFields: [overfittingGapField()] };
}

// ---- adding the page to the project's dashboard ------------------------------------------------------------------------------------------------

const createdKey = (projectId: string) => `dlway:compareModelsPage:${projectId}`;

function wasCreated(projectId: string): boolean {
  try {
    return typeof localStorage !== "undefined" && localStorage.getItem(createdKey(projectId)) === "1";
  } catch {
    return false;
  }
}
function markCreated(projectId: string): void {
  try {
    if (typeof localStorage !== "undefined") localStorage.setItem(createdKey(projectId), "1");
  } catch {
    /* A browser that will not store it just offers the page again. */
  }
}

/** Whether the project has two or more models, scored on the same target, to compare. */
export function hasModelsToCompare(projectId: string): boolean {
  const { results } = buildModelTables(getAssetsByType("evaluationRun", projectId), getAssetsByType("modelArtifact", projectId));
  const targets = new Map<string, Set<string>>();
  for (const r of results) {
    if (!r.target) continue;
    if (!targets.has(r.target)) targets.set(r.target, new Set());
    targets.get(r.target)!.add(r.model);
  }
  return [...targets.values()].some((names) => names.size >= 2);
}

export type CompareModelsPageResult = "added" | "reset" | "exists" | "nothing-to-compare";

/** Adds the Compare models page to the project's dashboard. An existing page is left alone (the person's changes are theirs) unless `reset` asks for
 *  it to be built again. */
export function ensureCompareModelsPage(projectId: string, options: { reset?: boolean } = {}): CompareModelsPageResult {
  const tables = buildModelTables(getAssetsByType("evaluationRun", projectId), getAssetsByType("modelArtifact", projectId));
  if (tables.results.length === 0) return "nothing-to-compare";
  const current = currentDashboardDocument(projectId);
  const doc: DashboardDocument = current ?? { pages: [], activePageId: "", globalFilters: [], bookmarks: [], parameters: [], calculatedFields: [], fieldTypeOverrides: {} };
  const existing = doc.pages.some((p) => p.id === COMPARE_MODELS_PAGE_ID);
  if (existing && !options.reset) return "exists";

  const explanations = getAssetsByType("explanation", projectId);
  const impact = featureImpactTable(explanations, getAssetsByType("modelArtifact", projectId));
  const { page, calculatedFields } = buildCompareModelsPage(compareInputFrom(tables.results, impact.records.length > 0));
  const others = doc.pages.filter((p) => p.id !== COMPARE_MODELS_PAGE_ID);
  const withoutOurs = doc.calculatedFields.filter((c) => c.id !== OVERFIT_GAP_FIELD_ID);
  const next: DashboardDocument = {
    ...doc,
    pages: existing ? doc.pages.map((p) => (p.id === COMPARE_MODELS_PAGE_ID ? page : p)) : [...others, page],
    activePageId: doc.activePageId && doc.pages.some((p) => p.id === doc.activePageId) ? doc.activePageId : page.id,
    calculatedFields: [...withoutOurs, ...calculatedFields],
  };
  // Tell the dashboard first (it keeps its own newest edits and takes only the page; the measure the page needs is added after), and then save what it now holds: the store
  // keeps the dashboard's newest state as a draft and saves that in place of anything else, so a save before this left the OLD page in the project and the new one only in the draft.
  let reconciled = acceptExternalDashboard(projectId, next, current);
  if (!reconciled.calculatedFields.some((c) => c.id === OVERFIT_GAP_FIELD_ID)) {
    reconciled = acceptExternalDashboard(projectId, { ...reconciled, calculatedFields: [...reconciled.calculatedFields, ...calculatedFields] }, reconciled);
  }
  saveDashboardDocument(reconciled, projectId);
  markCreated(projectId);
  return existing ? "reset" : "added";
}

/** Called after models are scored: adds the page the first time two models have something to compare, and never again once it has been added
 *  (so a person who deleted it is not given it back). */
export function maybeAddCompareModelsPage(projectId: string): CompareModelsPageResult {
  if (wasCreated(projectId) || !hasModelsToCompare(projectId)) return "nothing-to-compare";
  return ensureCompareModelsPage(projectId);
}
