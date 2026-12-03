// The numbers behind a dashboard's charts, as a pipeline's dashboard refresh computed them: for every
// widget that reads the refreshed dataset, the table the chart is drawn from (grouped and aggregated, or
// the sampled rows for charts that draw one mark per row). The computation is the dashboard's own
// (components/studio/dashboard/chartData.ts), so what is stored is what the dashboard would draw from the
// same data. Stored content-addressed beside the revision pins (`assetSnapshots`), so two refreshes that
// produce the same numbers share one blob, and the report snapshot only has to carry the hash.
//
// What is stored is the TABLE behind each chart, not its picture: charts that compute their own
// statistics when drawn (box plots, violins) are left out, and a histogram keeps its rows, not its bins.

import { computeWidgetChartData, effectiveConditionsFor } from "@/components/studio/dashboard/chartData";
import type { DashboardDocument } from "@/lib/dashboard-store";
import type { DataSource, SharedDataset } from "@/lib/dataHub/types";
import type { DashboardWidget } from "@/components/studio/dashboard/types";
import { putAssetSnapshot, snapshotConfig, getAssetSnapshot } from "../assets/snapshotStore";

/** Rows kept per widget; a chart with more keeps this many and says so. */
export const MAX_RESULT_ROWS = 1000;
/** Widgets kept per refresh. */
export const MAX_RESULT_WIDGETS = 200;

/** Chart types that work out their own statistics when drawn, so their table isn't what is drawn. */
const SELF_COMPUTED_CHART_TYPES = new Set(["boxplot", "violin"]);
const RESULTS_KIND = "dashboardChartResults";

export type ResultCell = number | string | null;
export type ResultRow = { name: string } & Record<string, ResultCell>;

export interface WidgetResult {
  widgetId: string;
  pageId: string;
  pageName: string;
  chartType: string;
  /** The chart's own title, or a description of what it shows. */
  label: string;
  measureKeys: string[];
  /** Rows the chart had; `rows` holds the first MAX_RESULT_ROWS of them. */
  rowCount: number;
  rows: ResultRow[];
  truncated: boolean;
  /** Set for a chart whose totals were asked of the database rather than worked out from rows held here. */
  origin?: "database";
}

export interface SkippedWidget {
  widgetId: string;
  pageName: string;
  chartType: string;
  label: string;
  reason: string;
}

export interface DashboardChartResults {
  widgets: WidgetResult[];
  skipped: SkippedWidget[];
  /** Set when the dashboard had more widgets than MAX_RESULT_WIDGETS. */
  widgetsOverLimit?: number;
}

export type ResultsDocument = Pick<DashboardDocument, "pages" | "globalFilters" | "parameters" | "calculatedFields">;

/** Chart types that work out their own statistics when drawn: there is no table behind them to keep. */
export function isSelfComputedChart(chartType: string): boolean {
  return SELF_COMPUTED_CHART_TYPES.has(chartType);
}

/** The first rows of a chart's data as stored: numbers and text, nothing else. */
export function toResultRows(chartData: readonly Record<string, unknown>[]): ResultRow[] {
  return chartData.slice(0, MAX_RESULT_ROWS).map((row) => {
    const out: Record<string, ResultCell> = {};
    for (const [key, value] of Object.entries(row)) out[key] = cell(value);
    return out as ResultRow;
  });
}

/** NaN and infinities have no JSON form; they are stored as null so what is stored equals what is read back. */
function cell(value: unknown): ResultCell {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string") return value;
  return value === null || value === undefined ? null : String(value);
}

export function describeWidget(widget: DashboardWidget): string {
  const title = widget.marks?.title?.trim();
  if (title) return title;
  const measures = [...widget.shelves.rows, ...widget.shelves.columns].filter((f) => f.type === "measure").map((f) => (f.agg === "none" ? `${f.name} (not summarized)` : `${f.agg ?? "sum"} of ${f.name}`));
  const dimensions = widget.shelves.columns.filter((f) => f.type === "dimension").map((f) => f.name);
  const what = measures.length > 0 ? measures.join(", ") : widget.chartType;
  return dimensions.length > 0 ? `${what} by ${dimensions.join(" › ")}` : what;
}

/**
 * Works out the table behind every chart that reads `datasetId`, on every page of the dashboard, from
 * `dataset` — the rows the chart would be drawn from. Slicers are filters, not charts, and are not listed.
 */
export function computeResultsForDataset(doc: ResultsDocument, datasetId: string, dataset: SharedDataset, sources: DataSource[] = []): DashboardChartResults {
  const results: DashboardChartResults = { widgets: [], skipped: [] };
  const datasetCache = { [datasetId]: dataset };
  for (const page of doc.pages) {
    for (const widget of page.widgets) {
      if (widget.datasetId !== datasetId || widget.chartType === "slicer") continue;
      const label = describeWidget(widget);
      const skip = (reason: string) => results.skipped.push({ widgetId: widget.id, pageName: page.name, chartType: widget.chartType, label, reason });
      if (SELF_COMPUTED_CHART_TYPES.has(widget.chartType)) {
        skip("This chart works out its own statistics when it is drawn, so there is no table to keep.");
        continue;
      }
      if (results.widgets.length >= MAX_RESULT_WIDGETS) {
        results.widgetsOverLimit = (results.widgetsOverLimit ?? 0) + 1;
        continue;
      }
      const computed = computeWidgetChartData(widget, {
        parameters: doc.parameters,
        sources,
        datasetCache,
        aggregateCache: {},
        calculatedFields: doc.calculatedFields,
        conditionsFor: (w) => effectiveConditionsFor(w, { page, globalFilters: doc.globalFilters, widgets: page.widgets, datasetCache }),
      });
      if (!computed.hasConfig) {
        skip("Nothing to compute yet: the chart has no measure, or none that its type can draw.");
        continue;
      }
      const rows = computed.chartData.slice(0, MAX_RESULT_ROWS).map((row) => {
        const out: Record<string, ResultCell> = {};
        for (const [key, value] of Object.entries(row)) out[key] = cell(value);
        return out as ResultRow;
      });
      results.widgets.push({
        widgetId: widget.id,
        pageId: page.id,
        pageName: page.name,
        chartType: widget.chartType,
        label,
        measureKeys: computed.measureKeys,
        rowCount: computed.chartData.length,
        rows,
        truncated: computed.chartData.length > rows.length,
      });
    }
  }
  return results;
}

export function summarizeResults(results: DashboardChartResults): { widgets: number; skipped: number; rows: number; truncated: number } {
  return {
    widgets: results.widgets.length,
    skipped: results.skipped.length + (results.widgetsOverLimit ?? 0),
    rows: results.widgets.reduce((sum, w) => sum + w.rows.length, 0),
    truncated: results.widgets.filter((w) => w.truncated).length,
  };
}

// ── storage ──────────────────────────────────────────────────────────────────────────────────────

/** Keeps the results (idempotent: the same numbers are the same entry) and returns the hash that finds them again. */
export async function storeChartResults(projectId: string, dashboardAssetId: string, results: DashboardChartResults): Promise<string> {
  const snapshot = await snapshotConfig({ projectId, originalAssetId: dashboardAssetId, originalAssetVersion: 1, serialized: { kind: RESULTS_KIND, ...results }, schemaVersion: 1, adapterVersion: 1 });
  await putAssetSnapshot(snapshot);
  return snapshot.contentHash;
}

export async function loadChartResults(projectId: string, hash: string): Promise<DashboardChartResults | null> {
  const row = await getAssetSnapshot(projectId, hash);
  const value = row?.serialized as ({ kind?: string } & Partial<DashboardChartResults>) | undefined;
  if (!value || value.kind !== RESULTS_KIND || !Array.isArray(value.widgets)) return null;
  return { widgets: value.widgets, skipped: Array.isArray(value.skipped) ? value.skipped : [], widgetsOverLimit: value.widgetsOverLimit };
}

// ── comparing what was stored with what is computed now ──────────────────────────────────────────

export type ComparisonStatus = "same" | "differs" | "not-compared";

export interface WidgetComparison {
  widgetId: string;
  label: string;
  pageName: string;
  status: ComparisonStatus;
  detail: string;
}

const near = (a: ResultCell, b: ResultCell) => {
  if (typeof a === "number" && typeof b === "number") return Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));
  return a === b;
};

/** Stored versus now, widget by widget. A widget that isn't in `live` (removed, or its data isn't loaded) is "not-compared". */
export function compareResults(stored: DashboardChartResults, live: DashboardChartResults): WidgetComparison[] {
  const liveById = new Map(live.widgets.map((w) => [w.widgetId, w]));
  return stored.widgets.map((was): WidgetComparison => {
    const base = { widgetId: was.widgetId, label: was.label, pageName: was.pageName };
    const now = liveById.get(was.widgetId);
    if (!now) return { ...base, status: "not-compared", detail: "No longer on the dashboard, or its data isn't loaded here." };
    if (now.rowCount !== was.rowCount) return { ...base, status: "differs", detail: `${was.rowCount.toLocaleString()} → ${now.rowCount.toLocaleString()} rows` };
    if (now.measureKeys.join("\u0000") !== was.measureKeys.join("\u0000")) return { ...base, status: "differs", detail: "The measures drawn changed." };
    let different = 0;
    was.rows.forEach((row, i) => {
      const other = now.rows[i];
      const keys = new Set([...Object.keys(row), ...Object.keys(other ?? {})]);
      if (!other || [...keys].some((key) => !near(row[key] ?? null, other[key] ?? null))) different++;
    });
    if (different > 0) return { ...base, status: "differs", detail: `${different.toLocaleString()} of ${was.rows.length.toLocaleString()} rows differ` };
    return { ...base, status: "same", detail: `${was.rowCount.toLocaleString()} row${was.rowCount === 1 ? "" : "s"} identical` };
  });
}
