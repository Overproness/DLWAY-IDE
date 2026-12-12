// The numbers a dashboard widget draws, worked out from its dataset: the grouped, aggregated, filtered chart data (or the sampled raw
// rows, for the chart types that draw one mark per row). Moved here from Dashboard.tsx so the same computation can be run outside the
// view — a pipeline's dashboard refresh stores the results it produces — with no change to what the dashboard itself shows.

import type { DataSource, SharedDataset } from "@/lib/dataHub/types";
import type { AggregateResult } from "./aggregateCursor";
import type { AggFn, CalculatedField, DashboardPage, DashboardParameter, DashboardWidget, Field, FilterCondition, ShelfRole, ShelfState } from "./types";
import { augmentRecordsWithCalculatedFields, compileMeasures, evaluateMeasure, parseExpression } from "./calculatedFields";
import { correlationMatrix, usableFields } from "@/lib/formula/correlation";
import { toNumber } from "@/lib/formula/values";
import { aggregateCells, cellOf, ROWS_FIELD_ID, valueKeysOf, valueTitle } from "./aggFns";
import { SIZE_CHART_TYPES } from "./shelfConfig";
import { crossFilterEffect, crossFilterValues } from "./interactions";
import { dayNumber } from "./chartGenerators/shared/dates";
import { parameterConstant } from "./parameters";
import { fillMeasureTokens, measureTokens } from "./titleText";
import { isRowOpen, rowKey } from "./matrixRows";
import { applyRowFilters, applyTopNFilters, conditionsForWidget, resolveTopNParameters } from "./filterEngine";
import { groupedWidget, orderGrouped, parseGroupedFieldId, withGroupedColumns } from "./fieldGrouping";
import { withCalculatedItems } from "./calculatedItems";
import { engineCategoryNames, engineChartRows, type DashboardEngineView, type EngineTable } from "./engine/engineChart";

// Chart types whose natural unit is a raw row (a point, a value, a distribution)
// rather than a value summed per dimension member. These can render with just
// measures dropped — no Columns dimension required — using a sample of the
// widget's raw records instead of a grouped aggregate.
// (boxplot is deliberately excluded — a box plot's whole point is quartiles
// *per group*, so it always needs a real Columns dimension to group by.)
const ROW_LEVEL_CHART_TYPES = new Set([
  "scatter",
  "scatter-plot",
  "histogram",
  "packed-bubble",
  "azure-maps",
  "scatter-matrix",
  "parallel-coordinates",
  "contour",
  "surface",
  "density-map",
  "flow-map",
  "layered-map",
]);
// card/kpi/gauge have no Columns well at all (shelfConfig.ts) — a single
// aggregate value/target, summed (or averaged/etc. per measure) across every
// row regardless of grouping. Handled separately from ROW_LEVEL_CHART_TYPES
// below since that path samples to ROW_LEVEL_SAMPLE_SIZE raw rows, which
// would silently truncate a KPI/gauge total on a dataset bigger than the cap.
const NO_DIMENSION_CHART_TYPES = new Set(["card", "kpi", "gauge"]);
export const ROW_LEVEL_SAMPLE_SIZE = 5000;

/** Charts that read the dataset's own columns by a value's key (a box plot's quartiles, a histogram's bins, a scatter's points), so a value's key in their data
 *  must stay the column's id, even when the same column is on the chart twice. */
const COLUMN_KEYED_CHART_TYPES = new Set(["boxplot", "violin", "gantt", "histogram", "scatter", "scatter-plot", "packed-bubble", "azure-maps", "scatter-matrix", "parallel-coordinates", "contour", "surface", "density-map", "flow-map", "layered-map"]);

/** Charts drawn as a list of rows: a name that comes up twice is two rows of the list, not two points that clash. */
export const ROW_LISTING_CHART_TYPES = new Set(["table", "matrix", "highlight-table"]);

/** The values of a chart, in the order they are drawn: what is on Rows, then what is on Columns. */
export function valueFieldsOf(shelves: Pick<ShelfState, "rows" | "columns">): Field[] {
  return [...shelves.rows.filter((f) => f.type === "measure"), ...shelves.columns.filter((f) => f.type === "measure")];
}

/** The columns a streamed or database-backed source is asked to total for a chart: each column once, whatever number of values the chart makes of it. */
export function streamedMeasureIds(shelves: Pick<ShelfState, "rows" | "columns">): string[] {
  return [...new Set(valueFieldsOf(shelves).map((f) => f.id))];
}

/** The key each value of the chart has in its data (and in `measureKeys`): its column's id, unless the chart has the same column more than once, when each copy is
 *  named by its calculation (see valueKeysOf). */
export function valueKeysFor(chartType: string, fields: readonly Field[]): string[] {
  return COLUMN_KEYED_CHART_TYPES.has(chartType) ? fields.map((f) => f.id) : valueKeysOf(fields);
}

/** What each value is called where the chart names it, by its key in the data. A table, matrix or highlight table names the calculation too ("Average of MonthlyCharges"),
 *  as its columns are all it has to read; elsewhere a value is its field's name, unless the same field is on the chart twice. */
export function valueLabelsFor(widget: Pick<DashboardWidget, "chartType" | "shelves">): Record<string, string> {
  const fields = valueFieldsOf(widget.shelves);
  const keys = valueKeysFor(widget.chartType, fields);
  const withCalculation = ROW_LISTING_CHART_TYPES.has(widget.chartType);
  const labels: Record<string, string> = {};
  fields.forEach((field, i) => {
    labels[keys[i]] = withCalculation || keys[i] !== field.id ? valueTitle(field) : field.name;
  });
  return labels;
}

/** How many values of the Color field become series when it is pivoted; ten unless the chart is made to show more (a flow diagram has many targets). */
export const COLOR_PIVOT_LIMITS: Record<string, number> = { sankey: 40, chord: 40, sunburst: 20, marimekko: 10, bump: 12 };

/** The parameters as values a formula can name: a number parameter is its number, a list parameter its text. */
export function parameterConstants(parameters: readonly DashboardParameter[]): Record<string, number | string> {
  const out: Record<string, number | string> = {};
  for (const p of parameters) if (p.name.trim()) out[p.name] = parameterConstant(p);
  return out;
}

/** The one value a count plot draws: how many rows each category has. */
export const COUNT_PLOT_MEASURE = "Count";
const COUNT_PLOT_MAX_CATEGORIES = 200;
const COUNT_PLOT_MAX_SPLITS = 10;

const countLabel = (value: unknown): string => {
  const text = value === null || value === undefined ? "" : String(value).trim();
  return text === "" ? "(missing)" : text;
};

/** Rows per category, largest first. With a `splitKey`, each category gets one count per value of
 *  that second field (the ten most common values, like the Color shelf elsewhere), so the bars
 *  can be drawn side by side. */
export function countByCategory(
  records: Record<string, unknown>[],
  categoryKey: string,
  splitKey?: string,
): { chartData: { name: string; [key: string]: number | string }[]; measureKeys: string[] } {
  const totals = new Map<string, number>();
  const splitTotals = new Map<string, number>();
  const cells = new Map<string, Map<string, number>>();
  for (const row of records) {
    const category = countLabel(row[categoryKey]);
    totals.set(category, (totals.get(category) ?? 0) + 1);
    if (!splitKey) continue;
    const split = countLabel(row[splitKey]);
    splitTotals.set(split, (splitTotals.get(split) ?? 0) + 1);
    const perSplit = cells.get(category) ?? new Map<string, number>();
    perSplit.set(split, (perSplit.get(split) ?? 0) + 1);
    cells.set(category, perSplit);
  }
  const categories = [...totals.entries()].sort((a, b) => b[1] - a[1]).slice(0, COUNT_PLOT_MAX_CATEGORIES);
  if (!splitKey) {
    return { chartData: categories.map(([name, count]) => ({ name, [COUNT_PLOT_MEASURE]: count })), measureKeys: [COUNT_PLOT_MEASURE] };
  }
  const splits = [...splitTotals.entries()].sort((a, b) => b[1] - a[1]).slice(0, COUNT_PLOT_MAX_SPLITS).map(([name]) => name);
  return {
    chartData: categories.map(([name]) => ({ name, ...Object.fromEntries(splits.map((split) => [split, cells.get(name)?.get(split) ?? 0])) })),
    measureKeys: splits,
  };
}

// Resolves any shelf field bound to a list-kind parameter (Field.paramId) to that parameter's
// current value before data is read — a "Measure" parameter listing Sales/Profit/Quantity lets
// the user swap which column drives a chart without re-dragging fields. Applied once, at the
// single entry point every aggregation branch in computeWidgetChartData reads shelves from, so
// none of those branches need their own parameter-awareness.
export function resolveWidgetShelvesForParams(widget: DashboardWidget, parameters: DashboardParameter[]): DashboardWidget {
  const hasParamField = (Object.keys(widget.shelves) as ShelfRole[]).some((role) =>
    widget.shelves[role].some((f) => f.paramId),
  );
  if (!hasParamField) return widget;
  const resolveField = (f: Field): Field => {
    if (!f.paramId) return f;
    const param = parameters.find((p) => p.id === f.paramId);
    if (!param || param.kind !== "list") return f;
    const value = String(param.currentValue);
    return { ...f, id: value, name: value, calc: false };
  };
  const resolveList = (fields: Field[]) => fields.map(resolveField);
  return {
    ...widget,
    shelves: {
      columns: resolveList(widget.shelves.columns),
      rows: resolveList(widget.shelves.rows),
      color: resolveList(widget.shelves.color),
      size: resolveList(widget.shelves.size),
      shape: resolveList(widget.shelves.shape),
      detail: resolveList(widget.shelves.detail),
      tooltip: resolveList(widget.shelves.tooltip),
      playAxis: resolveList(widget.shelves.playAxis),
    },
  };
}


/** What the page being drawn contributes to a widget's conditions. */
export interface ConditionsContext {
  page: Pick<DashboardPage, "filterConditions" | "crossFilter"> & Partial<Pick<DashboardPage, "interactionMode">>;
  globalFilters: FilterCondition[];
  /** The widgets of the page: any slicer among them filters the others. */
  widgets: DashboardWidget[];
  datasetCache: Record<string, Pick<SharedDataset, "headers">>;
}

// Every condition that should apply to a given widget's data: its own visual
// filters + this page's filters + all-pages filters + the page's active
// cross-filter (unless this widget is the one that produced it) + any
// slicer widgets on the page (a slicer filters everything except itself).
// Cross-filter/slicer conditions are dropped for widgets whose dataset
// doesn't even have that field — otherwise an unrelated widget on the same
// page would render empty (every row fails an "is one of" match against a
// column it doesn't have) instead of simply being unaffected.
export function effectiveConditionsFor(widget: DashboardWidget, ctx: ConditionsContext): FilterCondition[] {
  const { page: activePage, globalFilters, widgets, datasetCache } = ctx;
  // a field grouped in a visual (a year, a group made by hand) is picked as the field itself with its grouping, so every visual narrows to the rows of the group
  const ungroup = (c: FilterCondition): FilterCondition => {
    const grouped = parseGroupedFieldId(c.field);
    return grouped ? { ...c, field: grouped.field, grouping: grouped.grouping } : c;
  };
  // a tile pinned from another page is drawn as that page draws it: nothing of this page's filters, slicers or picked marks reaches it
  if (widget.pinnedFrom) {
    const headers = widget.datasetId ? datasetCache[widget.datasetId]?.headers : undefined;
    // what the source's slicers and picked marks put on it applies only if this table has the field, as on the source
    const own = (widget.pinnedConditions ?? []).filter((c) => !c.id.startsWith("__") || !headers || headers.includes(c.field));
    return [...conditionsForWidget(widget.id, [], globalFilters, widget.datasetId).map(ungroup), ...own];
  }
  const base = conditionsForWidget(widget.id, activePage.filterConditions, globalFilters, widget.datasetId).map(ungroup);
  const widgetHeaders = widget.datasetId ? datasetCache[widget.datasetId]?.headers : undefined;
  const hasField = (field: string) => !widgetHeaders || widgetHeaders.includes(field);

  const extra: FilterCondition[] = [];
  // what the picked marks do to this visual: filter it (every mark picked with Ctrl too), only highlight in it, or nothing — the visual's own setting for that source, else the page's
  const cf = activePage.crossFilter;
  const picked = cf ? parseGroupedFieldId(cf.field) : null;
  if (cf && crossFilterEffect(widget, cf, activePage.interactionMode) === "filter" && hasField(picked?.field ?? cf.field)) {
    extra.push({ id: "__cross_filter__", field: picked?.field ?? cf.field, fieldType: "dimension", op: "in", values: cf.empty ? [] : crossFilterValues(cf), scope: "page", ...(picked ? { grouping: picked.grouping } : {}) });
  }
  for (const w of widgets) {
    if (w.chartType !== "slicer" || w.id === widget.id || widget.slicerExclusions?.includes(w.id)) continue;
    // a hierarchy slicer is bound to the innermost of its fields: its picks are the values of that one
    const boundField = w.marks.slicerStyle === "hierarchy" ? w.shelves.columns[w.shelves.columns.length - 1] : w.shelves.columns[0];
    const field = boundField?.id;
    if (field && hasField(field)) {
      // a timeline slicer keeps a range of days, a relative-date slicer a window counted from today
      if (w.marks.slicerStyle === "timeline" && w.sliceRange) {
        extra.push({ id: `__slicer_${w.id}_dates__`, field, fieldType: "dimension", op: "date_range", numValue: w.sliceRange[0], numValue2: w.sliceRange[1], scope: "page" });
        continue;
      }
      if (w.marks.slicerStyle === "relative" && w.sliceRelative) {
        extra.push({ id: `__slicer_${w.id}_relative__`, field, fieldType: "dimension", op: "relative_date", relative: w.sliceRelative, scope: "page" });
        continue;
      }
    }
    if (!field || !w.sliceSelection || w.sliceSelection.length === 0 || !hasField(field)) continue;
    if (boundField.type === "measure" && w.sliceSelection.length === 2) {
      const [lo, hi] = w.sliceSelection as number[];
      extra.push({ id: `__slicer_${w.id}_gte__`, field, fieldType: "measure", op: "gte", numValue: lo, scope: "page" });
      extra.push({ id: `__slicer_${w.id}_lte__`, field, fieldType: "measure", op: "lte", numValue: hi, scope: "page" });
    } else {
      extra.push({ id: `__slicer_${w.id}__`, field, fieldType: "dimension", op: "in", values: w.sliceSelection, scope: "page" });
    }
  }
  return [...base, ...extra];
}

/** Everything the computation reads that isn't the widget itself. */
export interface WidgetChartContext {
  parameters: DashboardParameter[];
  /** The registry sources, for each dataset's access kind (in-browser rows, a cursor, or a database table). */
  sources: DataSource[];
  datasetCache: Record<string, SharedDataset>;
  /** Server-side or streamed aggregates, by widget, for the sources that aren't held in the browser. */
  aggregateCache: Record<string, AggregateResult>;
  calculatedFields: CalculatedField[];
  conditionsFor: (widget: DashboardWidget) => FilterCondition[];
  /** The moment a relative date (the last 3 months, year to date) is counted from; now when not given. */
  now?: Date;
  /** The data engine's copies of the tables too big to hold in the page (dashboard/engine/engineTable.ts): their widgets are worked out there. */
  engine?: DashboardEngineView;
}

export interface WidgetChartResult {
  chartData: { name: string; [key: string]: number | string }[];
  measureKeys: string[];
  hasConfig: boolean;
  /** Why nothing is drawn, when the reason is more specific than "drop fields here". */
  notice?: string;
  /** The data is a matrix of how strongly the fields move together, not a value per category; `note` says what was left out. */
  matrix?: { kind: "correlation"; note?: string };
  /** Calculated items of a field that could not be worked out, with why (components/studio/dashboard/calculatedItems.ts). */
  itemProblems?: string[];
  /** The titles of the visual with the numbers they quote ({=SUM([sales])}) filled in. */
  quotedText?: { title?: string; xAxisTitle?: string; yAxisTitle?: string };
  /** A matrix's Total row, worked out over all of the rows of each column (null: nothing sensible to show). `additive` is whether the values can also be added across a row. */
  totals?: { values: Record<string, number | null>; additive: boolean };
  /** The data engine is still working part of it out: what is here is not the whole answer yet, and must not be kept as one. */
  pending?: boolean;
}

/** The engine's copy of a widget's table, for a table whose rows are not in the page; null when the engine does not hold it (the rows are in the page, or it is an older
 *  kind of source). */
function engineTableOf(datasetId: string | null | undefined, ctx: Pick<WidgetChartContext, "engine" | "sources">): EngineTable | { pending: true } | { refused: string } | null {
  const access = datasetId ? ctx.sources.find((s) => s.id === datasetId)?.access : undefined;
  if (!ctx.engine || !datasetId || (access !== "cursor" && access !== "inline")) return null;
  const table = ctx.engine.tableFor(datasetId);
  if (table === null) return null;
  // A dataset whose rows are in the page (an inline one the desktop's engine was given too) is drawn from them when the engine cannot read it.
  if (access === "inline" && table !== undefined && "refused" in table) return null;
  return table === undefined ? { pending: true } : table;
}

const AGGREGATE_FILTER_OPS = new Set<FilterCondition["op"]>(["gt", "gte", "lt", "lte"]);

/**
 * The rows behind a chart. A filter set in the Filters well on a measure that is on the chart (Sales above 1,000) is a filter on what each bar shows — the bar's total — as in Tableau and Power BI, so it is
 * applied to the aggregated rows, after the totals are worked out; every other filter is applied to the rows of the data before they are totalled. (A range slicer on a measure picks rows, so it stays
 * a row filter.)
 */
export function computeWidgetChartData(rawWidget: DashboardWidget, context: WidgetChartContext): WidgetChartResult {
  const grouped = groupedWidget(rawWidget);
  if (grouped.derived.length === 0) return withCalculatedItems(computeUngrouped(rawWidget, context), rawWidget);
  // A grouped field is read under its grouped name: the rows are given that column before anything is counted. A table too large to hold here has no rows to group.
  const source = context.sources.find((s) => s.id === rawWidget.datasetId);
  const table = rawWidget.datasetId ? context.datasetCache[rawWidget.datasetId] : undefined;
  if (!table || source?.access === "cursor" || (source?.access === "inline" && source.queryBacked)) {
    return { chartData: [], measureKeys: [], hasConfig: false, notice: "Grouping a field needs every row in the browser. This dataset is too large to hold here, so its fields cannot be grouped yet." };
  }
  const withColumns = { ...table, headers: [...table.headers, ...grouped.derived.map((d) => d.id)], records: withGroupedColumns(table.records, grouped.derived) } as SharedDataset;
  // The columns the grouping adds exist only in these rows, so the page works the chart out (the data engine's table has no such columns).
  const result = computeUngrouped(grouped.widget, { ...context, engine: undefined, datasetCache: { ...context.datasetCache, [rawWidget.datasetId!]: withColumns } });
  // the first field of the Columns well decides the order of the categories; a hierarchy keeps the order its levels came in
  const first = grouped.widget.shelves.columns.find((f) => f.type === "dimension");
  const grouping = first ? grouped.derived.find((d) => d.id === first.id)?.grouping : undefined;
  if (!grouping || result.chartData.some((r) => "__depth" in r)) return withCalculatedItems(result, grouped.widget);
  return withCalculatedItems({ ...result, chartData: orderGrouped(result.chartData, grouping) }, grouped.widget);
}

function computeUngrouped(rawWidget: DashboardWidget, context: WidgetChartContext): WidgetChartResult {
  const result = computeWithTopNFirst(rawWidget, context);
  const filled = rawWidget.marks.showEmptyCategories ? withEmptyCategories(result, rawWidget, context) : result;
  const shown = rawWidget.chartType === "matrix" ? withExpandedRows(filled, rawWidget, context) : filled;
  return withQuotedTitles(shown, rawWidget, context);
}

/** A visual drawn in the small window of another visual\x27s tooltip: its own rows, narrowed to the mark pointed at (the mark\x27s value of the field the other visual groups by). */
export function tooltipChartData(target: DashboardWidget, mark: { field: string; value: string | number }, ctx: WidgetChartContext): WidgetChartResult {
  const narrow: FilterCondition = { id: "__tooltip__", field: mark.field, fieldType: "dimension", op: "in", values: [String(mark.value)], scope: "visual", widgetId: target.id };
  return computeWidgetChartData(target, { ...ctx, conditionsFor: (w) => [...ctx.conditionsFor(w), narrow] });
}

/**
 * A matrix with 2+ dimensions on Columns: the rows of the level it shows, each marked with where it sits, and under every row that is open the rows of the level below it (filtered to that row, so the
 * numbers are the row's own). A row is opened one by one (an asymmetric drill-down: only Furniture opened) or all at once ("all" opens every row down to the last level).
 */
export function withExpandedRows(result: WidgetChartResult, widget: DashboardWidget, ctx: WidgetChartContext): WidgetChartResult {
  const dims = widget.shelves.columns.filter((f) => f.type === "dimension").length;
  const start = widget.drillPath ?? [];
  if (dims < 2 || !result.hasConfig || start.length >= dims - 1) return result;
  const level = (ancestors: string[], rows: WidgetChartResult["chartData"], depth: number): WidgetChartResult["chartData"] => {
    const out: WidgetChartResult["chartData"] = [];
    const hasBelow = start.length + ancestors.length + 1 < dims;
    for (const row of rows) {
      const key = rowKey(ancestors, String(row.name));
      const open = hasBelow && isRowOpen(widget.expandedRows, key);
      out.push({ ...row, __depth: depth, __key: key, ...(hasBelow ? { __expandable: 1, __open: open ? 1 : 0 } : {}) });
      if (open) {
        const below = computeWithTopNFirst({ ...widget, drillPath: [...start, ...ancestors, String(row.name)], expandedRows: undefined }, ctx);
        if (below.pending) pending = true;
        out.push(...level([...ancestors, String(row.name)], below.chartData, depth + 1));
      }
    }
    return out;
  };
  let pending = result.pending;
  const chartData = level([], result.chartData, 0);
  return { ...result, chartData, ...(pending ? { pending } : {}) };
}

/** The titles of a visual that quote a number from its data ({=SUM([sales])}), worked out over the rows the visual shows. Only for rows held in the browser. */
export function withQuotedTitles(result: WidgetChartResult, widget: DashboardWidget, ctx: WidgetChartContext): WidgetChartResult {
  const { title, xAxisTitle, yAxisTitle } = widget.marks;
  if (![title, xAxisTitle, yAxisTitle].some((t) => measureTokens(t).length > 0)) return result;
  const table = widget.datasetId ? ctx.datasetCache[widget.datasetId] : undefined;
  if (!table) return result;
  const constants = parameterConstants(ctx.parameters);
  const calcs = ctx.calculatedFields.filter((cf) => cf.datasetId === widget.datasetId);
  const all = augmentRecordsWithCalculatedFields(table.records, calcs, constants);
  const rows = applyRowFilters(all, ctx.conditionsFor(widget), ctx.now);
  const named = compileMeasures(calcs, constants).byName;
  const evaluate = (formula: string): number | string | null => {
    try {
      return evaluateMeasure(parseExpression(formula), rows, named, () => all);
    } catch {
      return null;
    }
  };
  return { ...result, quotedText: { title: fillMeasureTokens(title, evaluate), xAxisTitle: fillMeasureTokens(xAxisTitle, evaluate), yAxisTitle: fillMeasureTokens(yAxisTitle, evaluate) } };
}

/** The categories of the field on Columns that the whole table has but the filtered rows do not, added as rows of zeros and put in the order the table keeps (by date when they are dates). */
export function withEmptyCategories(result: WidgetChartResult, widget: DashboardWidget, ctx: WidgetChartContext): WidgetChartResult {
  const field = widget.shelves.columns.filter((f) => f.type === "dimension")[Math.min((widget.drillPath ?? []).length, Math.max(widget.shelves.columns.filter((f) => f.type === "dimension").length - 1, 0))];
  const table = widget.datasetId ? ctx.datasetCache[widget.datasetId] : undefined;
  const inEngine = engineTableOf(widget.datasetId, ctx);
  if (!field || (!table && !inEngine) || result.chartData.length === 0 || widget.shelves.color.length > 0) return result;
  let names: string[] = [];
  if (inEngine) {
    // a table whose rows are not in the page: the engine lists the names of the whole table (a calculated field, or more names than a chart shows, gets none added)
    if ("pending" in inEngine) return { ...result, pending: true };
    if ("refused" in inEngine || ctx.calculatedFields.some((cf) => cf.datasetId === widget.datasetId && cf.id === field.id)) return result;
    const listed = engineCategoryNames(inEngine, field.id, ctx.engine!.rows);
    if (listed === undefined) return { ...result, pending: true };
    if (listed === null) return result;
    names = listed;
  } else if (table) {
    const constants = parameterConstants(ctx.parameters);
    const records = augmentRecordsWithCalculatedFields(table.records, ctx.calculatedFields.filter((cf) => cf.datasetId === widget.datasetId), constants);
    const seen = new Set<string>();
    for (const row of records) {
      const name = String(row[field.id] ?? "");
      if (!seen.has(name)) { seen.add(name); names.push(name); }
    }
  }
  const have = new Set(result.chartData.map((r) => String(r.name)));
  const missing = names.filter((n) => !have.has(n));
  if (missing.length === 0) return result;
  const days = names.map((n) => dayNumber(n));
  const byDate = days.every((d) => d !== null);
  const rank = new Map(names.map((n, i) => [n, byDate ? (days[i] as number) : i]));
  const zero = Object.fromEntries(result.measureKeys.map((k) => [k, 0]));
  const rows = [...result.chartData, ...missing.map((name) => ({ name, ...zero }))];
  // the rows keep the order they had; only a table of dates is put in date order, so a sort the person chose is not undone
  const ordered = byDate ? rows.sort((a, b) => (rank.get(String(a.name)) ?? 0) - (rank.get(String(b.name)) ?? 0)) : rows;
  return { ...result, chartData: ordered };
}

function computeWithTopNFirst(rawWidget: DashboardWidget, context: WidgetChartContext): WidgetChartResult {
  const all = resolveTopNParameters(context.conditionsFor(rawWidget), context.parameters);
  const ranksFirst = all.filter((c) => c.op === "top_n" && c.topNFirst && !!c.topN);
  if (ranksFirst.length === 0) return computeWithMeasureFilters(rawWidget, context);
  // A Top N that ranks first (Tableau's order of operations: context filters, then Top N, then the other filters): the ranking is made over the rows only the context
  // filters narrow, and the view then keeps those categories among the rows every filter leaves. A category the ranking kept that the filters then empty is simply gone.
  const contextOnly = all.filter((c) => c.op !== "top_n" && c.context);
  const ranked = computeWithMeasureFilters(rawWidget, { ...context, conditionsFor: () => [...contextOnly, ...ranksFirst] });
  const keep = new Set(ranked.chartData.map((r) => String(r.name)));
  const others = ranksFirst.find((c) => c.topNOther)?.topNOther;
  if (others) keep.delete(others);
  const result = computeWithMeasureFilters(rawWidget, { ...context, conditionsFor: () => all.filter((c) => !ranksFirst.includes(c)) });
  if (ranked.pending) return { ...result, chartData: [], pending: true };
  const kept = result.chartData.filter((r) => keep.has(String(r.name)));
  if (others) {
    const rest = result.chartData.filter((r) => !keep.has(String(r.name)));
    if (rest.length > 0) {
      const row: WidgetChartResult["chartData"][number] = { name: others };
      for (const key of result.measureKeys) row[key] = rest.reduce((sum, r) => sum + (Number(r[key]) || 0), 0);
      kept.push(row);
    }
  }
  return { ...result, chartData: kept };
}

function computeWithMeasureFilters(rawWidget: DashboardWidget, context: WidgetChartContext): WidgetChartResult {
  const ctx: WidgetChartContext = { ...context, conditionsFor: (w) => resolveTopNParameters(context.conditionsFor(w), context.parameters) };
  const widget = resolveWidgetShelvesForParams(rawWidget, ctx.parameters);
  const valueFields = valueFieldsOf(widget.shelves);
  const valueKeys = valueKeysFor(widget.chartType, valueFields);
  const shown = new Set(valueFields.map((f) => f.id));
  // A filter names a column; the chart's data names each value by its key, which differs only for a column that is on the chart more than once (the filter then reads its first copy).
  const keyOf = (column: string): string => valueKeys[valueFields.findIndex((f) => f.id === column)] ?? column;
  const aggregate = ctx.conditionsFor(rawWidget).filter((c) => c.fieldType === "measure" && AGGREGATE_FILTER_OPS.has(c.op) && shown.has(c.field) && !c.id.startsWith("__slicer_"));
  if (aggregate.length === 0) return computeChartRows(rawWidget, ctx);
  const result = computeChartRows(rawWidget, { ...ctx, conditionsFor: (w) => ctx.conditionsFor(w).filter((c) => !aggregate.includes(c)) });
  const passes = (row: WidgetChartResult["chartData"][number], c: FilterCondition): boolean => {
    const v = Number(row[keyOf(c.field)]);
    const limit = c.numValue ?? 0;
    return c.op === "gt" ? v > limit : c.op === "gte" ? v >= limit : c.op === "lt" ? v < limit : v <= limit;
  };
  return { ...result, chartData: result.chartData.filter((row) => aggregate.every((c) => row[keyOf(c.field)] === undefined || passes(row, c))) };
}

function computeChartRows(rawWidget: DashboardWidget, ctx: WidgetChartContext): WidgetChartResult {
  const { parameters, sources, datasetCache, aggregateCache, calculatedFields } = ctx;
  const effectiveConditionsFor = ctx.conditionsFor;
  const filterRows = (records: Record<string, unknown>[], conditions: FilterCondition[]) => applyRowFilters(records, conditions, ctx.now);
  const widget = resolveWidgetShelvesForParams(rawWidget, parameters);
  const source = sources.find(
    (s) => s.id === widget.datasetId,
  );
  // Drill-down (treemap/matrix): when Columns holds 2+ dimension fields, they form an
  // outer->inner hierarchy. drillPath (already-selected values at each shallower level)
  // picks which level is actively grouped-by, and constrains rows to that branch — distinct
  // from drill-through, which is a separate whole-page navigation (see DrillthroughContext).
  const hierarchyDims = widget.shelves.columns.filter((f) => f.type === "dimension");
  const drillPath = widget.drillPath ?? [];
  const activeLevel = Math.min(drillPath.length, Math.max(hierarchyDims.length - 1, 0));
  const groupByField = hierarchyDims[activeLevel]?.id;
  const measureFieldObjs = valueFieldsOf(widget.shelves);
  // What the dataset calls each value, and what this chart's data calls it: the same, unless a column is on the chart more than once (an average and a median of
  // MonthlyCharges), when each copy has a name of its own so the two do not share a column of the data.
  const measureColumns = measureFieldObjs.map((f) => f.id);
  const measureFields = valueKeysFor(widget.chartType, measureFieldObjs);
  const fieldByKey = new Map<string, Field>();
  measureFields.forEach((key, i) => {
    if (!fieldByKey.has(key)) fieldByKey.set(key, measureFieldObjs[i]);
  });
  const columnOf = (key: string): string => fieldByKey.get(key)?.id ?? key;
  const aggFor = (key: string): AggFn => fieldByKey.get(key)?.agg ?? "sum";
  // A measure (a formula over whole columns, like a churn rate) is worked out on the rows of each bar, slice or card, never once for the
  // whole table and then summed. So for a measure each group keeps its ROWS, and valueOf runs the formula on them; for a plain column it
  // keeps the cells and aggregates them with the field's Sum / Average / Count.
  // a parameter is a value a formula can name: SUM([sales]) * (1 - [Discount rate])
  const constants = parameterConstants(parameters);
  const compileWith = (fields: CalculatedField[]) => compileMeasures(fields, constants);
  const augmentWith = (records: Record<string, unknown>[], fields: CalculatedField[]) => augmentRecordsWithCalculatedFields(records, fields, constants);
  const measures = compileWith(calculatedFields.filter((cf) => cf.datasetId === widget.datasetId));
  // Every row of the table before any filter, worked out only if a measure asks for it (ALL() inside CALCULATE).
  let everyRow: Record<string, unknown>[] | null = null;
  const allRows = (): Record<string, unknown>[] => {
    const table = widget.datasetId ? datasetCache[widget.datasetId] : null;
    return (everyRow ??= table ? augmentWith(table.records, calculatedFields.filter((cf) => cf.datasetId === widget.datasetId)) : []);
  };
  const cellFor = (row: Record<string, unknown>, key: string): unknown => (measures.byId.has(columnOf(key)) ? row : cellOf(row, columnOf(key)));
  // The chart the bars belong to, for { EXCLUDE … } and { INCLUDE … } in a measure to take their level of detail from: the columns it is split by, and every row it draws.
  let chartView: { dims: string[]; rows: () => Record<string, unknown>[] } | undefined;
  const valueOf = (cells: readonly unknown[], key: string, agg: AggFn): number => {
    const measure = measures.byId.get(columnOf(key));
    if (measure) return evaluateMeasure(measure.ast, cells as Record<string, unknown>[], measures.byName, allRows, chartView) ?? 0;
    return aggregateCells(cells, agg);
  };
  // "Don't summarize": values that are drawn as they are, one per row of the data, instead of one number per bar. A measure (a formula) has no such thing, so it is never raw.
  const rawKeys = measureFields.filter((key) => aggFor(key) === "none" && !measures.byId.has(columnOf(key)));
  const rawNames = rawKeys.map((key) => fieldByKey.get(key)?.name ?? key).join(", ");
  // Whether a value can be added to the others and across a category's rows to make a total: a sum or a count of a column. An average, a median or a rate cannot.
  const isAdditive = (key: string): boolean => !measures.byId.has(columnOf(key)) && (aggFor(key) === "sum" || aggFor(key) === "count");

  // A table too big to hold in the page is worked out by the data engine (dashboard/engine/engineChart.ts), the same way: the rows that pass the filters, grouped and
  // added up there, only what the chart draws brought back.
  const inEngine = engineTableOf(widget.datasetId, ctx);
  // null: an inline dataset (its rows are in the page) the engine does not work this chart out for yet, so the page's own arithmetic draws it.
  const viaEngine = (part: "countPlot" | "chart"): WidgetChartResult | null => {
    if (!inEngine) throw new Error("no engine table");
    if ("pending" in inEngine) return { chartData: [], measureKeys: measureFields, hasConfig: false, pending: true };
    const tooLarge = "This dataset is too large to hold in the browser, and the data engine";
    if ("refused" in inEngine) return { chartData: [], measureKeys: measureFields, hasConfig: false, notice: `${tooLarge} cannot work this chart out: ${inEngine.refused}.` };
    const drill = drillPath.slice(0, activeLevel).map((value, i): FilterCondition => ({ id: `__drilldown_${i}__`, field: hierarchyDims[i].id, fieldType: "dimension", op: "in", values: [value], scope: "visual" }));
    const outcome = engineChartRows(
      {
        widget,
        table: inEngine,
        conditions: [...effectiveConditionsFor(widget), ...drill],
        widgetConditions: effectiveConditionsFor(widget),
        groupByField,
        measureFields,
        valueFields: measureFieldObjs.map((f) => ({ id: f.id, name: f.name })),
        columnOf,
        aggFor,
        rawKeys,
        isAdditive,
        calculated: calculatedFields.filter((cf) => cf.datasetId === widget.datasetId),
        constants,
        isFormulaMeasure: (id) => measures.byId.has(id),
        noDimension: NO_DIMENSION_CHART_TYPES.has(widget.chartType),
        rowLevel: ROW_LEVEL_CHART_TYPES.has(widget.chartType),
        sizeChart: SIZE_CHART_TYPES.has(widget.chartType),
        listing: ROW_LISTING_CHART_TYPES.has(widget.chartType),
        colorLimit: COLOR_PIVOT_LIMITS[widget.chartType] ?? 10,
        sampleSize: ROW_LEVEL_SAMPLE_SIZE,
        now: ctx.now ?? new Date(),
        rows: ctx.engine!.rows,
      },
      part,
    );
    if (outcome.ok) return outcome.result;
    if (source?.access === "inline") return null;
    return { chartData: [], measureKeys: measureFields, hasConfig: false, notice: `${tooLarge} does not work this chart out yet: ${outcome.reason}.` };
  };

  // A count plot needs no measure: it counts the rows in each category of the Columns dimension.
  if (widget.chartType === "count-plot") {
    if (inEngine) {
      const drawn = viaEngine("countPlot");
      if (drawn) return drawn;
    }
    const dataset = widget.datasetId ? datasetCache[widget.datasetId] : null;
    if (!groupByField || !dataset) return { chartData: [], measureKeys: [], hasConfig: false };
    const rows = filterRows(
      augmentWith(dataset.records, calculatedFields.filter((cf) => cf.datasetId === widget.datasetId)),
      [
        ...effectiveConditionsFor(widget),
        ...drillPath.slice(0, activeLevel).map((value, i): FilterCondition => ({ id: `__drilldown_${i}__`, field: hierarchyDims[i].id, fieldType: "dimension", op: "in", values: [value], scope: "visual" })),
      ],
    );
    const splitField = widget.shelves.color[0];
    const counted = countByCategory(rows, groupByField, splitField?.type === "dimension" ? splitField.id : undefined);
    return { ...counted, chartData: applyTopNFilters(counted.chartData, effectiveConditionsFor(widget)), hasConfig: true };
  }

  if (measureFields.length === 0) {
    return { chartData: [], measureKeys: measureFields, hasConfig: false };
  }
  // One number is what these show, and a value that is not summarized is many.
  if (rawKeys.length > 0 && NO_DIMENSION_CHART_TYPES.has(widget.chartType)) {
    return { chartData: [], measureKeys: measureFields, hasConfig: false, notice: `${rawNames} is not summarized, and a ${widget.chartType === "card" ? "card" : "chart like this"} shows one number. Pick a calculation for it (Sum, Average, Median, ...).` };
  }

  const drillConditions: FilterCondition[] = drillPath.slice(0, activeLevel).map((value, i) => ({
    id: `__drilldown_${i}__`,
    field: hierarchyDims[i].id,
    fieldType: "dimension",
    op: "in",
    values: [value],
    scope: "visual",
  }));
  const conditions = [...effectiveConditionsFor(widget), ...drillConditions];

  // A heatmap with two or more numbers in Values and nothing in Rows or Columns shows how strongly they move together (Pearson's r), as in Power
  // BI's and Tableau's correlation matrix. A formula measure is a summary, not a column, so it cannot be correlated.
  if (widget.chartType === "heatmap" && !groupByField && widget.shelves.color.length === 0 && measureFieldObjs.length >= 2) {
    const dataset = widget.datasetId ? datasetCache[widget.datasetId] : null;
    if (inEngine) {
      const drawn = viaEngine("chart");
      if (drawn) return drawn;
    }
    if (source?.access === "cursor" || (source?.access === "inline" && source.queryBacked)) {
      return { chartData: [], measureKeys: measureFields, hasConfig: false, notice: "A correlation matrix needs every row in the browser. This dataset is too large to hold here, so it is not available on it yet." };
    }
    if (!dataset) return { chartData: [], measureKeys: measureFields, hasConfig: false };
    const records = filterRows(augmentWith(dataset.records, calculatedFields.filter((cf) => cf.datasetId === widget.datasetId)), conditions);
    const nameOf = (id: string) => measureFieldObjs.find((f) => f.id === id)?.name ?? id;
    // Fields, not values: a field that is on the chart twice is one field to correlate.
    const columns = [...new Set(measureColumns)];
    const candidates = columns.filter((id) => id !== ROWS_FIELD_ID && !measures.byId.has(id));
    const { usable, skipped } = usableFields(records, candidates);
    const left: string[] = [
      ...columns.filter((id) => id === ROWS_FIELD_ID).map(() => "Number of rows is the same on every row"),
      ...columns.filter((id) => measures.byId.has(id)).map((id) => `${nameOf(id)} is a measure, which summarises rows`),
      ...skipped.map((s) => `${nameOf(s.field)} ${s.reason === "constant" ? "never changes" : "is not a number"}`),
    ];
    const note = left.length > 0 ? `Left out: ${left.join("; ")}.` : undefined;
    if (usable.length < 2) {
      return { chartData: [], measureKeys: measureFields, hasConfig: false, notice: `A correlation matrix needs at least two numeric fields that change.${note ? ` ${note}` : ""}` };
    }
    const result = correlationMatrix(records, usable);
    const chartData = usable.map((id, i) => ({
      name: nameOf(id),
      // A pair with too few shared rows has no r: NaN, which the heatmap draws as an empty cell, never as 0.
      ...Object.fromEntries(usable.map((other, j) => [other, result.r[i][j] ?? Number.NaN])),
    }));
    return { chartData, measureKeys: usable, hasConfig: true, matrix: { kind: "correlation", note } };
  }

  if (inEngine) {
    const drawn = viaEngine("chart");
    if (drawn) return drawn;
  }

  if (widget.marks.scientific) {
    const dataset = widget.datasetId ? datasetCache[widget.datasetId] : null;
    if (!dataset) return { chartData: [], measureKeys: measureFields, hasConfig: false };
    const records = augmentWith(dataset.records, calculatedFields.filter(cf => cf.datasetId === widget.datasetId));
    const rows = filterRows(records, conditions).map((row, index) => ({ name: String(row[groupByField ?? 'name'] ?? index), ...Object.fromEntries(measureColumns.filter(key => row[key] !== null && row[key] !== undefined && row[key] !== '').map(key => [key, typeof row[key] === 'number' ? row[key] : String(row[key])])) }));
    // Missing measures remain absent so D3 breaks the curve; scientific observations
    // are neither grouped nor sampled by the ordinary BI aggregation path.
    return { chartData: applyTopNFilters(rows, conditions), measureKeys: measureColumns, hasConfig: true };
  }

  // No dimension in Columns — card/kpi/gauge have no Columns well at all
  // (single aggregate value/target over the whole dataset); row-level
  // chart types (scatter, histogram, packed-bubble) render one mark per
  // raw record instead. Everything else still needs a dimension.
  if (!groupByField) {
    if (NO_DIMENSION_CHART_TYPES.has(widget.chartType)) {
      const ds = widget.datasetId ? datasetCache[widget.datasetId] : null;
      if (!ds) {
        return { chartData: [], measureKeys: measureFields, hasConfig: false };
      }
      const dsRecords = augmentWith(
        ds.records,
        calculatedFields.filter((cf) => cf.datasetId === widget.datasetId),
      );
      const filteredRecords = filterRows(dsRecords, conditions);
      chartView = { dims: [], rows: () => filteredRecords };
      const vals: Record<string, number> = {};
      measureFields.forEach((m) => {
        vals[m] = valueOf(
          filteredRecords.map((row) => cellFor(row, m)),
          m,
          aggFor(m),
        );
      });
      return { chartData: [{ name: "Total", ...vals }], measureKeys: measureFields, hasConfig: true };
    }
    if (!ROW_LEVEL_CHART_TYPES.has(widget.chartType)) {
      return { chartData: [], measureKeys: measureFields, hasConfig: false };
    }
    const ds = widget.datasetId ? datasetCache[widget.datasetId] : null;
    if (!ds) {
      return { chartData: [], measureKeys: measureFields, hasConfig: false };
    }
    const dsRecords = augmentWith(
      ds.records,
      calculatedFields.filter((cf) => cf.datasetId === widget.datasetId),
    );
    const filteredRecords = filterRows(dsRecords, conditions);
    const sizeField = widget.shelves.size[0];
    const colorField = widget.shelves.color[0];
    const shapeField = widget.shelves.shape[0];
    const detailField = widget.shelves.detail[0];
    const tooltipFields = widget.shelves.tooltip;
    const playAxisField = widget.shelves.playAxis[0];

    // Tableau/Power BI semantics: any *dimension* on Color/Shape/Detail
    // raises the mark's level of detail. Color=Continent with nothing
    // else present aggregates every measure down to one mark per
    // continent (not one per raw row) — only an empty Color/Shape/Detail
    // keeps the chart at true row-level, one mark per record. Play Axis
    // (e.g. Year) is included the same way so each animation frame gets
    // its own aggregated row, but it's tracked separately from the other
    // three below since it must NEVER end up composited into a mark's
    // identity/name — that would break frame-to-frame point continuity.
    const lodFieldsMap = new Map<string, Field>();
    [colorField, shapeField, detailField, playAxisField].forEach((f) => {
      if (f && f.type === "dimension") lodFieldsMap.set(f.id, f);
    });
    const lodFields = Array.from(lodFieldsMap.values());

    // A value that is not summarized is one mark per row, so the marks are not merged by Color or Detail either: each row keeps its own point, coloured by its field.
    if (SIZE_CHART_TYPES.has(widget.chartType) && lodFields.length > 0 && rawKeys.length === 0) {
      const groups = new Map<
        string,
        { keyParts: Record<string, string>; values: Record<string, unknown[]>; firstRow: Record<string, unknown> }
      >();
      for (const row of filteredRecords) {
        const keyParts: Record<string, string> = {};
        lodFields.forEach((f) => {
          keyParts[f.id] = String(row[f.id] ?? "");
        });
        const groupKey = lodFields.map((f) => keyParts[f.id]).join("␟");
        if (!groups.has(groupKey)) groups.set(groupKey, { keyParts, values: {}, firstRow: row });
        const g = groups.get(groupKey)!;
        measureFields.forEach((m) => {
          (g.values[m] ??= []).push(cellFor(row, m));
        });
        if (sizeField) (g.values[sizeField.id] ??= []).push(cellFor(row, sizeField.id));
        tooltipFields.forEach((f) => {
          if (f.type === "measure") (g.values[f.id] ??= []).push(cellFor(row, f.id));
        });
      }
      const chartData = Array.from(groups.values())
        .slice(0, ROW_LEVEL_SAMPLE_SIZE)
        .map((g) => {
          const vals: Record<string, number | string> = {};
          measureFields.forEach((m) => {
            vals[m] = valueOf(g.values[m] ?? [], m, aggFor(m));
          });
          if (sizeField) vals[sizeField.id] = valueOf(g.values[sizeField.id] ?? [], sizeField.id, sizeField.agg ?? "sum");
          lodFields.forEach((f) => {
            vals[f.id] = g.keyParts[f.id];
          });
          tooltipFields.forEach((f) => {
            vals[f.id] = f.type === "measure" ? valueOf(g.values[f.id] ?? [], f.id, f.agg ?? "sum") : String(g.firstRow[f.id] ?? "");
          });
          const name = detailField
            ? g.keyParts[detailField.id]
            : colorField && colorField.type === "dimension"
              ? g.keyParts[colorField.id]
              : lodFields.filter((f) => f.id !== playAxisField?.id).map((f) => g.keyParts[f.id]).join(" / ") ||
                g.keyParts[playAxisField?.id ?? ""];
          return { name, ...vals };
        });
      return { chartData, measureKeys: measureFields, hasConfig: true };
    }

    // No dimension anywhere on Color/Shape/Detail — true row-level, one
    // mark per raw record (uncommon: usually means the chart isn't
    // encoding any category yet).
    const extraFieldIds = Array.from(
      new Set(
        [sizeField?.id, colorField?.id, shapeField?.id, detailField?.id, ...tooltipFields.map((f) => f.id)].filter(
          Boolean,
        ) as string[],
      ),
    );
    const chartData = filteredRecords
      .slice(0, ROW_LEVEL_SAMPLE_SIZE)
      .map((row, i) => {
        const vals: Record<string, number | string> = {};
        measureFields.forEach((m) => {
          vals[m] = Number(row[m]) || 0;
        });
        extraFieldIds.forEach((f) => {
          if (f === sizeField?.id) {
            vals[f] = Number(row[f]) || 0;
            return;
          }
          const raw = row[f];
          vals[f] = typeof raw === "number" ? raw : String(raw ?? "");
        });
        const name = detailField ? String(row[detailField.id] ?? `Row ${i + 1}`) : `Row ${i + 1}`;
        return { name, ...vals };
      });
    return { chartData, measureKeys: measureFields, hasConfig: true };
  }

  const isDbSource =
    source?.access === "inline" &&
    source.queryBacked &&
    source.connectionId &&
    source.tableRef;

  // Cursor or database (query-backed) source — use aggregated result.
  // NOTE: filters/slicers/cross-filtering only apply to in-browser (inline)
  // datasets for now — the streaming aggregators below don't yet accept
  // filter predicates, so cursor/DB-backed visuals stay unfiltered.
  if (source?.access === "cursor" || isDbSource) {
    // A measure is worked out from the rows of each bar. A source that is streamed or kept in a database never holds those rows here, so a
    // measure cannot be worked out on it (yet). Say so instead of drawing a number that would be wrong.
    // The totals come from the source as one sum per column, so a column that is on the chart twice is there once.
    const streamedColumns = [...new Set(measureColumns)];
    const needsRows = streamedColumns.filter((id) => measures.byId.has(id)).map((id) => measures.byId.get(id)!.name);
    if (needsRows.length > 0) {
      return {
        chartData: [],
        measureKeys: streamedColumns,
        hasConfig: false,
        notice: `${needsRows.join(", ")} ${needsRows.length === 1 ? "is a measure, which needs" : "are measures, which need"} every row of each bar. This dataset is too large to hold in the browser, so they are not available on it yet.`,
      };
    }
    if (rawKeys.length > 0) {
      return { chartData: [], measureKeys: streamedColumns, hasConfig: false, notice: `${rawNames} is not summarized, which needs every row. This dataset is too large to hold in the browser, so pick a calculation for it (Sum, Average, ...).` };
    }
    const cacheKey = `${widget.id}:${groupByField}:${streamedColumns.join(",")}`;
    const result = aggregateCache[cacheKey];
    if (!result) {
      return {
        chartData: [],
        measureKeys: streamedColumns,
        hasConfig: false,
      }; // still aggregating
    }
    return {
      chartData: applyTopNFilters(result.chartData, conditions),
      measureKeys: streamedColumns,
      hasConfig: true,
    };
  }

  // Inline source (non‑query) — use pre-loaded datasetCache
  const dsRaw = widget.datasetId ? datasetCache[widget.datasetId] : null;
  if (!dsRaw) return { chartData: [], measureKeys: [], hasConfig: false };
  const dsRawRecords = augmentWith(
    dsRaw.records,
    calculatedFields.filter((cf) => cf.datasetId === widget.datasetId),
  );
  const ds = { ...dsRaw, records: filterRows(dsRawRecords, conditions) };
  chartView = { dims: [groupByField, ...(widget.shelves.color[0]?.type === "dimension" ? [widget.shelves.color[0].id] : [])], rows: () => ds.records };

  // A line told to show or skip gaps keeps a category with nothing to add up as missing (null) instead of as zero.
  const keepEmptyCells = widget.chartType === "line" && !!widget.marks.missingValues && widget.marks.missingValues !== "zero";
  const isEmptyCell = (c: unknown): boolean => c === null || c === undefined || c === "" || (typeof c === "number" && Number.isNaN(c));

  // Legend/Color shelf — pivot a second dimension into series, à la Tableau's
  // Color shelf. Only the first measure is used (matching how Tableau's own
  // color-encoded charts work: one measure, broken down by the color field).
  // Boxplot/violin are exempt: they compute their own per-category stats
  // straight from rawRecords (boxplot also uses Color as a secondary
  // grouping dimension) — pivoting here would corrupt `data`.
  const colorField =
    widget.chartType === "boxplot" || widget.chartType === "violin" ? undefined : widget.shelves.color[0]?.id;
  if (colorField) {
    const measureField = measureFields[0];
    const agg = aggFor(measureField);
    // Splitting a bar by Color gives one number per piece; a value that is not summarized has none to give.
    if (rawKeys.includes(measureField)) {
      return { chartData: [], measureKeys: measureFields, hasConfig: false, notice: `${fieldByKey.get(measureField)?.name ?? measureField} is not summarized, and splitting by Color needs one number for each piece. Pick a calculation for it (Sum, Average, ...) or take the Color field off.` };
    }
    const colorTotalValues = new Map<string, unknown[]>();
    const pivoted = new Map<string, Map<string, unknown[]>>();
    for (const row of ds.records) {
      const catKey = String(row[groupByField] ?? "");
      const colorKey = String(row[colorField] ?? "");
      const v = cellFor(row, measureField);
      if (!pivoted.has(catKey)) pivoted.set(catKey, new Map());
      const catRow = pivoted.get(catKey)!;
      if (!catRow.has(colorKey)) catRow.set(colorKey, []);
      catRow.get(colorKey)!.push(v);
      if (!colorTotalValues.has(colorKey)) colorTotalValues.set(colorKey, []);
      colorTotalValues.get(colorKey)!.push(v);
    }
    // Cap to the top N color values by total so a high-cardinality field
    // (e.g. a free-text column) doesn't explode into hundreds of series.
    const colorTotals = Array.from(colorTotalValues.entries())
      .map(([k, vals]) => [k, valueOf(vals, measureField, agg)] as const)
      .sort((a, b) => b[1] - a[1])
      .slice(0, COLOR_PIVOT_LIMITS[widget.chartType] ?? 10);
    const topColorKeys = colorTotals.map(([k]) => k);
    const chartData = Array.from(pivoted.entries()).map(([name, vals]) => {
      const row: Record<string, number> = {};
      topColorKeys.forEach((k) => {
        // a series with no rows at all for this category is missing (null), not zero, when the line is told to show or skip gaps
        row[k] = !vals.get(k) && keepEmptyCells ? (null as unknown as number) : valueOf(vals.get(k) ?? [], measureField, agg);
      });
      return { name, ...row };
    });
    // A matrix's Total row is each column worked out over all of its rows (the average of a column is not the sum of its bars' averages); Total across a row only adds up counts and sums.
    const totals = widget.chartType === "matrix" ? { values: Object.fromEntries(colorTotals), additive: isAdditive(measureField) } : undefined;
    return { chartData: applyTopNFilters(chartData, conditions), measureKeys: topColorKeys, hasConfig: true, totals };
  }

  // A value that is not summarized makes a row of its own for each value it takes in a category (as a Power BI table does), so its number is the value itself; every
  // other value in that row is worked out over the rows that share it.
  const grouped = new Map<string, { name: string; raw: Record<string, unknown>; values: Record<string, unknown[]> }>();
  // Only a matrix has a Total row to work out over every row.
  const everyCell: Record<string, unknown[]> | null = widget.chartType === "matrix" ? Object.fromEntries(measureFields.map((m) => [m, [] as unknown[]])) : null;
  for (const row of ds.records) {
    const name = String(row[groupByField] ?? "");
    const raw: Record<string, unknown> = {};
    for (const m of rawKeys) raw[m] = cellFor(row, m);
    const groupKey = rawKeys.length === 0 ? name : [name, ...rawKeys.map((m) => String(raw[m] ?? ""))].join("␟");
    let g = grouped.get(groupKey);
    if (!g) {
      g = { name, raw, values: Object.fromEntries(measureFields.map((m) => [m, [] as unknown[]])) };
      grouped.set(groupKey, g);
    }
    for (const m of measureFields) {
      const cell = cellFor(row, m);
      g.values[m].push(cell);
      everyCell?.[m].push(cell);
    }
  }

  let chartData: { name: string; [key: string]: number | string }[] = Array.from(grouped.values())
    // Like a scatter, a chart of raw values stops at a sample: a row per record would be more marks than a tile can show.
    .slice(0, rawKeys.length > 0 ? ROW_LEVEL_SAMPLE_SIZE : undefined)
    .map((g) => {
      const row: Record<string, number> = {};
      measureFields.forEach((m) => {
        if (rawKeys.includes(m)) {
          row[m] = toNumber(g.raw[m]) ?? 0;
          return;
        }
        const cells = g.values[m];
        row[m] = keepEmptyCells && !measures.byId.has(columnOf(m)) && cells.length > 0 && cells.every(isEmptyCell) ? (null as unknown as number) : valueOf(cells, m, aggFor(m));
      });
      return { name: g.name, ...row };
    });
  // A list of rows can repeat a name; a chart has one mark per name, so a repeated one says which value it is ("Female · 29.85").
  if (rawKeys.length > 0 && !ROW_LISTING_CHART_TYPES.has(widget.chartType)) {
    const seen = new Map<string, number>();
    for (const d of chartData) seen.set(d.name, (seen.get(d.name) ?? 0) + 1);
    chartData = chartData.map((d) => ((seen.get(d.name) ?? 0) > 1 ? { ...d, name: `${d.name} · ${rawKeys.map((m) => d[m]).join(", ")}` } : d));
  }

  const totals = everyCell
    ? { values: Object.fromEntries(measureFields.map((m) => [m, rawKeys.includes(m) ? null : valueOf(everyCell[m], m, aggFor(m))])), additive: measureFields.every(isAdditive) }
    : undefined;
  return { chartData: applyTopNFilters(chartData, conditions), measureKeys: measureFields, hasConfig: true, totals };
}
