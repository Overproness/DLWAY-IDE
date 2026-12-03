// The table behind every dashboard chart that reads a TABLE KEPT IN A DATABASE, as a pipeline's refresh keeps it.
//
// Such a dataset is not in the browser: the dashboard asks the database server for each chart's totals (one question per table and grouping, with every column any chart needs;
// dashboard/queryBatching.ts) and draws the answer. A pipeline cannot hand rows to a dataset it does not own, so what it can do is ask the same questions, at the moment the
// run ends, and keep the answers — the numbers the dashboard would have shown then. The questions are worked out by the dashboard's own rule (dashboard/streamedRequests.ts) and
// the tables by the dashboard's own computation (dashboard/chartData.ts), so a stored table is what the chart would have drawn.
//
// What it cannot do is stated, not hidden: filters and slicers do not reach a database-backed chart (the dashboard's own limit), a chart that needs every row of each bar (a formula
// measure, a value that is not summarized, a correlation matrix) is listed as skipped with the reason, and a database that does not answer skips the charts it was asked about
// without undoing anything else.

import type { TableRef } from "@/lib/database/types";
import { restoreDatabaseBinding } from "@/lib/dataHub/model/databaseBinding";
import { useDatasetStore } from "@/lib/dataHub/store/datasetStore";
import type { DataSource } from "@/lib/dataHub/types";
import { computeWidgetChartData, effectiveConditionsFor } from "@/components/studio/dashboard/chartData";
import { aggregateDatabaseDataset } from "@/components/studio/dashboard/aggregate";
import type { AggregateResult } from "@/components/studio/dashboard/aggregateCursor";
import { batchAggregations, sliceBatchResult } from "@/components/studio/dashboard/queryBatching";
import { isDatabaseSource, streamedRequestFor } from "@/components/studio/dashboard/streamedRequests";
import type { DashboardWidget } from "@/components/studio/dashboard/types";
import { ensureDatasetStoreLoaded } from "../assets/ensureDatasetStoreLoaded";
import { describeWidget, isSelfComputedChart, MAX_RESULT_WIDGETS, toResultRows, type DashboardChartResults, type ResultsDocument } from "./chartResults";

/** One question to the server: this table, grouped by this column, these columns totalled. */
export type DatabaseAggregate = (connectionId: string, tableRef: TableRef, groupBy: string, measures: string[]) => Promise<AggregateResult>;

/** The server's answer to a question, asked as the signed-in person (the same call the dashboard makes). */
export function databaseAggregateFor(getToken: () => Promise<string | null>): DatabaseAggregate {
  const databaseApi = async <T>(url: string, init?: RequestInit): Promise<T> => {
    const token = await getToken();
    if (!token) throw new Error("Sign in is required.");
    const res = await fetch(url, { ...init, headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}`, ...(init?.headers ?? {}) } });
    const body = await res.json().catch(() => null);
    if (!res.ok) throw new Error((body as { error?: string } | null)?.error || `Request failed with ${res.status}`);
    return body as T;
  };
  return (connectionId, tableRef, groupBy, measures) => aggregateDatabaseDataset(connectionId, tableRef, groupBy, measures, databaseApi);
}

/** The datasets some widget of the dashboard reads, once each, in the order they are first met. */
export function datasetIdsRead(doc: ResultsDocument): string[] {
  const ids: string[] = [];
  for (const page of doc.pages) for (const widget of page.widgets) if (widget.datasetId && !ids.includes(widget.datasetId)) ids.push(widget.datasetId);
  return ids;
}

export interface DatabaseSources {
  sources: DataSource[];
  /** Datasets the dashboard reads that are kept in a database but could not be reached as one (named, with why). */
  problems: { datasetId: string; name: string; reason: string }[];
}

/**
 * The dashboard's datasets that are tables in a database (imported "live"), each as the source the dashboard builds for it — the saved connection and table, and a read key for this
 * session when one can be had. A table imported before the exact table was saved is named with the reason, never guessed from its display name.
 */
export async function liveDatabaseSources(projectId: string, doc: ResultsDocument, getToken?: () => Promise<string | null>): Promise<DatabaseSources> {
  await ensureDatasetStoreLoaded(projectId);
  const state = useDatasetStore.getState();
  const found: DatabaseSources = { sources: [], problems: [] };
  for (const datasetId of datasetIdsRead(doc)) {
    const dataset = state.datasets[datasetId];
    const version = dataset ? state.versions[dataset.currentVersionId] : undefined;
    const ref = version?.databaseRef;
    if (!dataset || !version || !ref || ref.mode === "snapshot") continue;
    const binding = await restoreDatabaseBinding(ref, datasetId, getToken);
    const source: DataSource = { id: datasetId, name: dataset.name, access: "inline", headers: [], rows: [], records: [], addedAt: dataset.createdAt, versionId: version.id, ...binding };
    if (!isDatabaseSource(source)) {
      found.problems.push({ datasetId, name: dataset.name, reason: "It was imported before its exact table was saved, so its charts cannot be asked of the database. Import it again to keep their results." });
      continue;
    }
    found.sources.push(source);
  }
  return found;
}

/** The widgets of every page that read `datasetId` and are charts (a slicer is a filter, not a chart). */
function widgetsReading(doc: ResultsDocument, datasetId: string): { page: ResultsDocument["pages"][number]; widget: DashboardWidget }[] {
  const out: { page: ResultsDocument["pages"][number]; widget: DashboardWidget }[] = [];
  for (const page of doc.pages) for (const widget of page.widgets) if (widget.datasetId === datasetId && widget.chartType !== "slicer") out.push({ page, widget });
  return out;
}

/**
 * Asks the database for the totals every chart of `source` needs, then works out the table behind each chart exactly as the dashboard does. A question the database does not answer
 * leaves the charts that depended on it listed as skipped, with the message it gave.
 */
export async function computeDatabaseResults(doc: ResultsDocument, source: DataSource, aggregate: DatabaseAggregate, options: { signal?: AbortSignal } = {}): Promise<DashboardChartResults> {
  const results: DashboardChartResults = { widgets: [], skipped: [] };
  const listed = widgetsReading(doc, source.id);

  // One question per table and grouping, with every column any of its charts needs.
  const wanted = listed.flatMap(({ widget }) => {
    const request = streamedRequestFor(widget, source, doc.calculatedFields);
    return request && !isSelfComputedChart(widget.chartType) ? [request] : [];
  });
  const answers: Record<string, AggregateResult> = {};
  const failed = new Map<string, string>();
  for (const batch of batchAggregations(wanted)) {
    options.signal?.throwIfAborted();
    try {
      const answer = await aggregate(source.connectionId!, source.tableRef!, batch.groupBy, batch.measures);
      for (const key of batch.keys) answers[key] = sliceBatchResult(answer, wanted.find((w) => w.key === key)!.measures);
    } catch (err) {
      if (options.signal?.aborted) throw err;
      const message = err instanceof Error ? err.message : String(err);
      for (const key of batch.keys) failed.set(key, message);
    }
  }

  const keyOf = new Map(listed.map(({ widget }) => [widget.id, streamedRequestFor(widget, source, doc.calculatedFields)?.key] as const));
  for (const { page, widget } of listed) {
    const label = describeWidget(widget);
    const skip = (reason: string) => results.skipped.push({ widgetId: widget.id, pageName: page.name, chartType: widget.chartType, label, reason });
    if (isSelfComputedChart(widget.chartType)) {
      skip("This chart works out its own statistics when it is drawn, so there is no table to keep.");
      continue;
    }
    const key = keyOf.get(widget.id);
    if (key && failed.has(key)) {
      skip(`The database did not answer: ${failed.get(key)}`);
      continue;
    }
    if (results.widgets.length >= MAX_RESULT_WIDGETS) {
      results.widgetsOverLimit = (results.widgetsOverLimit ?? 0) + 1;
      continue;
    }
    const computed = computeWidgetChartData(widget, {
      parameters: doc.parameters,
      sources: [source],
      datasetCache: {},
      aggregateCache: answers,
      calculatedFields: doc.calculatedFields,
      conditionsFor: (w) => effectiveConditionsFor(w, { page, globalFilters: doc.globalFilters, widgets: page.widgets, datasetCache: {} }),
    });
    if (!computed.hasConfig) {
      skip(computed.notice ?? "Nothing to compute: the chart has no dimension and measure the database can total.");
      continue;
    }
    const rows = toResultRows(computed.chartData);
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
      origin: "database",
    });
  }
  return results;
}

/** Puts the results of other datasets after the first's, as one list the snapshot stores. */
export function mergeResults(into: DashboardChartResults, more: DashboardChartResults): DashboardChartResults {
  const over = (into.widgetsOverLimit ?? 0) + (more.widgetsOverLimit ?? 0);
  return { widgets: [...into.widgets, ...more.widgets], skipped: [...into.skipped, ...more.skipped], ...(over > 0 ? { widgetsOverLimit: over } : {}) };
}
