// What a chart asks of a source that is NOT held in the browser — a table kept in a database, or a file streamed from a cursor: the one dimension to group by and the
// columns to total. The Dashboard sends these questions as the page draws (components/studio/Dashboard.tsx); a pipeline's dashboard refresh sends the very same ones to
// keep the table behind each chart (lib/pipelines/report/databaseResults.ts). One rule, so what is kept is what the dashboard would have drawn.

import type { DataSource } from "@/lib/dataHub/types";
import { ROWS_FIELD_ID } from "./aggFns";
import { compileMeasures } from "./calculatedFields";
import { streamedMeasureIds } from "./chartData";
import type { AggregationRequest } from "./queryBatching";
import type { CalculatedField, DashboardWidget } from "./types";

/** A table kept in a database, asked for its totals by the server. */
export function isDatabaseSource(source: DataSource | undefined): boolean {
  return !!source && source.access === "inline" && !!source.queryBacked && !!source.connectionId && !!source.tableRef;
}

/** The key an answer is kept under: the chart, what it groups by and what it totals. chartData.ts reads the same key back. */
export function streamedCacheKey(widgetId: string, groupBy: string, measures: readonly string[]): string {
  return `${widgetId}:${groupBy}:${measures.join(",")}`;
}

/**
 * The question a chart puts to a streamed or database-backed source, or null when it puts none (no source of that kind, no dimension or no value to total, or a value
 * the source cannot total: a formula measure needs every row of each bar, and the server's sum has no "Number of rows").
 */
export function streamedRequestFor(widget: DashboardWidget, source: DataSource | undefined, calculatedFields: readonly CalculatedField[]): (AggregationRequest & { isDb: boolean }) | null {
  const isDb = isDatabaseSource(source);
  const isCursor = source?.access === "cursor";
  if (!source || (!isDb && !isCursor)) return null;

  const groupBy = widget.shelves.columns.find((f) => f.type === "dimension")?.id;
  const measures = streamedMeasureIds(widget.shelves);
  if (!groupBy || measures.length === 0) return null;
  const formulaMeasures = compileMeasures(calculatedFields.filter((cf) => cf.datasetId === widget.datasetId)).byId;
  if (measures.some((id) => formulaMeasures.has(id))) return null;
  if (isDb && measures.includes(ROWS_FIELD_ID)) return null;
  return { key: streamedCacheKey(widget.id, groupBy, measures), sourceId: source.id, groupBy, measures, isDb };
}
