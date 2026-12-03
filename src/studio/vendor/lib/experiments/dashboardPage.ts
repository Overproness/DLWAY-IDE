// The "Experiments" dashboard page (M5 §4.6): one figure for each experiment with the 95% interval of its runs, that figure against the setting that varies most, the curves, and the runs
// themselves, drawn from the live tables (liveTables.ts). The error bars are the dashboard's own, worked out from the runs behind each bar, so a bar for one run has none. An existing page is left
// as the person changed it unless they ask for it to be built again.

import { DEFAULT_MARKS, createDashboardPage, createShelfState, type DashboardPage, type DashboardWidget, type Field, type FilterCondition, type MarksConfig } from "@/components/studio/dashboard/types";
import { acceptExternalDashboard, currentDashboardDocument, saveDashboardDocument, type DashboardDocument } from "@/lib/dashboard-store";
import type { RunRow } from "./index";
import { LIVE_EXPERIMENT_CURVES_ID, LIVE_EXPERIMENT_RUNS_ID, experimentCurvesTable, experimentRunsTable } from "./liveTables";
import { varyingParams } from "./query";
import { availableColumns } from "./table";

export const EXPERIMENTS_PAGE_ID = "experiments";

const dimension = (id: string): Field => ({ id, name: id, type: "dimension" });
const measure = (id: string, agg: Field["agg"] = "avg"): Field => ({ id, name: id, type: "measure", agg });

export function buildExperimentsPage(rows: readonly RunRow[]): DashboardPage {
  const metrics = availableColumns(rows).metrics;
  // The held-out figures say more than the training ones.
  const metric = ["testAccuracy", "test.accuracy", "testR2", "testRmse", "valAccuracy", "valLoss", "accuracy", "loss"].find((m) => metrics.includes(m)) ?? metrics[0];
  const runs = experimentRunsTable(rows);
  const curves = experimentCurvesTable(rows);
  const curveMetric = ["valAccuracy", "valLoss", "accuracy", "loss"].find((m) => curves.records.some((r) => r.metric === m));
  const param = varyingParams(rows).find((key) => !/^(seed|runSeed)$/.test(key) && rows.some((row) => typeof row.params[key] === "number"));

  const widgets: DashboardWidget[] = [];
  const conditions: FilterCondition[] = [];
  const W = 620;
  const H = 340;
  const gap = 20;
  let cell = 0;
  const add = (id: string, chartType: DashboardWidget["chartType"], datasetId: string, shelves: Partial<DashboardWidget["shelves"]>, marks: Partial<MarksConfig>, only?: { field: string; value: string }) => {
    widgets.push({ id, datasetId, chartType, shelves: { ...createShelfState(), ...shelves }, marks: { ...DEFAULT_MARKS, ...marks }, x: (cell % 2) * (W + gap), y: Math.floor(cell / 2) * (H + gap), width: W, height: H });
    cell++;
    if (only) conditions.push({ id: `${id}-filter`, field: only.field, fieldType: "dimension", op: "in", values: [only.value], scope: "visual", widgetId: id });
  };

  if (metric) {
    add("experiments-by-name", "column", LIVE_EXPERIMENT_RUNS_ID, { columns: [dimension("experiment")], rows: [measure(metric)] }, { title: `${metric} by experiment: the mean of its runs, with the 95% interval`, showLabels: true, errorBars: { kind: "ci", confidence: 0.95 } });
    if (param) {
      const column = runs.headers.includes(param) ? param : `setting ${param}`;
      add("experiments-by-setting", "scatter", LIVE_EXPERIMENT_RUNS_ID, { rows: [measure(column)], columns: [measure(metric)], color: [dimension("experiment")], detail: [dimension("run")] }, { title: `${metric} against ${param}`, showLegend: true, xAxisTitle: param, yAxisTitle: metric });
    }
  }
  if (curveMetric) {
    add("experiments-curves", "line", LIVE_EXPERIMENT_CURVES_ID, { columns: [dimension("epoch")], rows: [measure("value")], color: [dimension("experiment")] }, { title: `${curveMetric} by epoch`, showLegend: true }, { field: "metric", value: curveMetric });
  }
  add("experiments-table", "table", LIVE_EXPERIMENT_RUNS_ID, { columns: [dimension("experiment"), dimension("run"), dimension("data")], rows: metrics.slice(0, 4).map((key) => measure(key)) }, { title: "Runs" });

  return { ...createDashboardPage("Experiments"), id: EXPERIMENTS_PAGE_ID, widgets, filterConditions: conditions, canvas: { width: 1280, height: Math.ceil(cell / 2) * (H + gap) } };
}

export type ExperimentsPageResult = "added" | "reset" | "exists" | "nothing";

/** Adds the page to the project's dashboard; an existing one is left alone unless `reset`. */
export function ensureExperimentsPage(projectId: string, rows: readonly RunRow[], options: { reset?: boolean } = {}): ExperimentsPageResult {
  if (rows.length === 0) return "nothing";
  const current = currentDashboardDocument(projectId);
  const doc: DashboardDocument = current ?? { pages: [], activePageId: "", globalFilters: [], bookmarks: [], parameters: [], calculatedFields: [], fieldTypeOverrides: {} };
  const existing = doc.pages.some((p) => p.id === EXPERIMENTS_PAGE_ID);
  const page = buildExperimentsPage(rows);
  const pages = existing ? (options.reset ? doc.pages.map((p) => (p.id === EXPERIMENTS_PAGE_ID ? page : p)) : doc.pages) : [...doc.pages, page];
  const next: DashboardDocument = { ...doc, pages, activePageId: EXPERIMENTS_PAGE_ID };
  // The dashboard is told first and what it then holds is saved (see compareModelsPage.ts for why).
  saveDashboardDocument(acceptExternalDashboard(projectId, next, current), projectId);
  return existing ? (options.reset ? "reset" : "exists") : "added";
}
