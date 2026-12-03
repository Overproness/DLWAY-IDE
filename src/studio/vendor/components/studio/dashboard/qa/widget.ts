// dashboard/qa/widget.ts
// A query as the visual that answers it: the chart type that suits the question (a number for a total, a line over time, columns for a comparison, bars for a ranking), its fields, its title
// and the conditions that belong to it.
import { ROWS_FIELD, ROWS_FIELD_ID } from "../aggFns";
import { createShelfState, DEFAULT_MARKS, type DashboardWidget, type Field, type FilterCondition } from "../types";
import type { QaField, QaQuery, QaSchema } from "./types";

export interface QaVisual {
  widgets: DashboardWidget[];
  /** The conditions the visuals need, scoped to each of them. */
  conditions: FilterCondition[];
}

const asField = (schema: QaSchema, id: string, agg?: Field["agg"]): Field => {
  if (id === "*" || id === ROWS_FIELD_ID) return ROWS_FIELD;
  const f: QaField | undefined = schema.fields.find((x) => x.id === id);
  return { id, name: f?.name ?? id, type: f?.kind === "measure" ? "measure" : "dimension", ...(agg ? { agg } : {}) };
};

/** The chart type that answers the query. */
export function chartTypeFor(query: QaQuery, schema: QaSchema): string {
  if (query.groupBy.length === 0) return "card";
  const first = schema.fields.find((f) => f.id === query.groupBy[0]);
  if (query.groupBy.length > 1) return "stacked-column";
  if (first?.kind === "date" || first?.grain) return "line";
  if (query.topN) return "bar";
  return "column";
}

const sentence = (q: string): string => {
  const t = q.trim().replace(/[?.!]+$/, "");
  return t.charAt(0).toUpperCase() + t.slice(1);
};

/** The visuals that answer a query: one for it, or a number for each of its measures when it has no groups. */
export function queryToVisual(query: QaQuery, schema: QaSchema, options: { datasetId: string; makeId: () => string; at?: { x: number; y: number }; size?: { width: number; height: number } }): QaVisual {
  const type = chartTypeFor(query, schema);
  const at = options.at ?? { x: 20, y: 20 };
  const size = options.size ?? { width: type === "card" ? 240 : 480, height: type === "card" ? 140 : 320 };
  const widgets: DashboardWidget[] = [];
  const conditions: FilterCondition[] = [];
  const build = (measures: QaQuery["measures"], title: string, index: number): void => {
    const id = options.makeId();
    const shelves = createShelfState();
    shelves.columns = query.groupBy.slice(0, type === "stacked-column" ? 1 : 3).map((g) => asField(schema, g));
    if (type === "stacked-column") shelves.color = [asField(schema, query.groupBy[1])];
    shelves.rows = measures.map((m) => asField(schema, m.field, m.agg));
    widgets.push({
      id, datasetId: options.datasetId, chartType: type as DashboardWidget["chartType"], shelves,
      marks: { ...DEFAULT_MARKS, title, showLabels: type !== "line" && type !== "card" },
      x: at.x + (index % 2) * (size.width + 16), y: at.y + Math.floor(index / 2) * (size.height + 16), ...size,
    } as DashboardWidget);
    for (const c of query.filters) conditions.push({ ...c, id: options.makeId(), scope: "visual", widgetId: id });
  };
  if (type === "card" && query.measures.length > 1) query.measures.forEach((m, i) => build([m], m.label, i));
  else build(query.measures, sentence(query.question), 0);
  return { widgets, conditions };
}
