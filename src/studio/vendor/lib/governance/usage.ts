// lib/governance/usage.ts
// Where a column is used, and what a visual is made of — the lineage that goes beyond datasets: from a visual or a measure back to the columns it reads (through the calculated fields and the
// measures it uses, to any depth), and from a column forward to the measures and visuals that use it and the people who own them. Worked out from the dashboard, the measures kept on the datasets
// and, when there is one, the semantic model's DAX measures.
import { expressionFieldNames } from "@/lib/formula/engine";
import { calculatedFieldColumnId } from "@/lib/formula/engine";
import type { CalculatedField, DashboardPage, DashboardWidget, Field, FilterCondition } from "@/components/studio/dashboard/types";

export interface ColumnRef {
  dataset: string;
  column: string;
}

export interface NamedMeasure {
  /** The id a visual's field carries for it. */
  id: string;
  name: string;
  /** In the formula language of the dashboard, or DAX for a model measure. */
  expression: string;
  language: "formula" | "dax";
  /** The dataset it is scoped to (a dashboard calculated field or a dataset measure). */
  dataset?: string;
}

export interface UsageInput {
  pages: readonly DashboardPage[];
  /** Calculated fields of the dashboard and measures kept on datasets, as calculated fields. */
  calculatedFields: readonly CalculatedField[];
  datasets: readonly { id: string; name: string; headers: readonly string[]; owner?: string }[];
  /** DAX measures of a semantic model, by name. */
  modelMeasures?: readonly { name: string; expression: string }[];
  dashboardOwner?: string;
}

const key = (r: ColumnRef): string => `${r.dataset}\u0000${r.column}`;

/** The columns of a DAX expression: `Table[Column]` or `'Table'[Column]`; and the measures it names with `[Measure]` alone. */
export function daxReferences(expression: string): { columns: { table: string; column: string }[]; measures: string[] } {
  const columns: { table: string; column: string }[] = [];
  const measures: string[] = [];
  for (const m of expression.matchAll(/(?:'((?:[^']|'')+)'|([A-Za-z_][\w]*))?\[([^\]]+)\]/g)) {
    const table = m[1] ?? m[2];
    if (table) columns.push({ table: table.replace(/''/g, "'"), column: m[3] });
    else measures.push(m[3]);
  }
  return { columns, measures };
}

/** The columns a formula reads, with the calculated fields and measures it uses followed down to the columns (a loop of measures ends). */
export function formulaColumns(expression: string, dataset: string, input: UsageInput, seen: Set<string> = new Set()): { columns: ColumnRef[]; through: string[] } {
  const columns = new Map<string, ColumnRef>();
  const through: string[] = [];
  const headers = new Set(input.datasets.find((d) => d.id === dataset)?.headers ?? []);
  for (const name of expressionFieldNames(expression)) {
    const field = input.calculatedFields.find((c) => c.datasetId === dataset && (c.name === name || calculatedFieldColumnId(c.id) === name));
    if (field) {
      if (seen.has(field.id)) continue;
      seen.add(field.id);
      through.push(field.name);
      const inner = formulaColumns(field.expression, dataset, input, seen);
      for (const c of inner.columns) columns.set(key(c), c);
      through.push(...inner.through);
    } else if (headers.has(name) || headers.size === 0) columns.set(key({ dataset, column: name }), { dataset, column: name });
  }
  return { columns: [...columns.values()], through };
}

/** The columns a DAX measure reads, following the measures it names. */
export function daxMeasureColumns(name: string, input: UsageInput, seen: Set<string> = new Set()): ColumnRef[] {
  const measure = input.modelMeasures?.find((m) => m.name === name);
  if (!measure || seen.has(name)) return [];
  seen.add(name);
  const refs = daxReferences(measure.expression);
  const out = new Map<string, ColumnRef>();
  for (const c of refs.columns) out.set(key({ dataset: c.table, column: c.column }), { dataset: c.table, column: c.column });
  for (const m of refs.measures) for (const c of daxMeasureColumns(m, input, seen)) out.set(key(c), c);
  return [...out.values()];
}

const fieldsOf = (w: DashboardWidget): Field[] => Object.values(w.shelves).flat() as Field[];

/** What a visual is made of: the columns it reads, directly (a field on a shelf, a filter) or through a calculated field or measure. */
export function visualColumns(widget: DashboardWidget, page: DashboardPage, input: UsageInput): { columns: ColumnRef[]; measures: string[] } {
  const dataset = widget.datasetId;
  if (!dataset) return { columns: [], measures: [] };
  const columns = new Map<string, ColumnRef>();
  const measures: string[] = [];
  const headers = new Set(input.datasets.find((d) => d.id === dataset)?.headers ?? []);
  for (const f of fieldsOf(widget)) {
    const base = f.id.split("::group::")[0];
    const calc = input.calculatedFields.find((c) => calculatedFieldColumnId(c.id) === base || c.id === base);
    if (calc) {
      measures.push(calc.name);
      const inner = formulaColumns(calc.expression, dataset, input, new Set([calc.id]));
      for (const c of inner.columns) columns.set(key(c), c);
      measures.push(...inner.through);
    } else if (base !== "__rows__" && (headers.has(base) || headers.size === 0)) columns.set(key({ dataset, column: base }), { dataset, column: base });
  }
  // the filters that apply to it: its own, the page's
  const conditions: FilterCondition[] = [...page.filterConditions.filter((c) => c.scope === "page" || c.widgetId === widget.id || c.widgetIds?.includes(widget.id))];
  for (const c of conditions) if (headers.has(c.field)) columns.set(key({ dataset, column: c.field }), { dataset, column: c.field });
  return { columns: [...columns.values()], measures: [...new Set(measures)] };
}

export interface ColumnUsage {
  column: ColumnRef;
  visuals: { page: string; widget: string; title: string; chartType: string }[];
  /** Calculated fields and measures that read it, directly or through another. */
  measures: string[];
  /** Who owns the table and the dashboard that use it. */
  owners: string[];
}

/** Where a column is used: the visuals that draw it, the measures built on it, the owners to ask before changing it. */
export function usageOfColumn(column: ColumnRef, input: UsageInput): ColumnUsage {
  const visuals: ColumnUsage["visuals"] = [];
  for (const page of input.pages) {
    for (const w of page.widgets) {
      if (visualColumns(w, page, input).columns.some((c) => key(c) === key(column))) visuals.push({ page: page.name, widget: w.id, title: w.marks.title?.trim() || w.chartType, chartType: w.chartType });
    }
  }
  const measures = input.calculatedFields.filter((c) => c.datasetId === column.dataset && formulaColumns(c.expression, column.dataset, input, new Set([c.id])).columns.some((x) => key(x) === key(column))).map((c) => c.name);
  const modelMeasures = (input.modelMeasures ?? []).filter((m) => daxMeasureColumns(m.name, input).some((c) => key(c) === key(column))).map((m) => m.name);
  const owners = [...new Set([input.datasets.find((d) => d.id === column.dataset)?.owner, visuals.length > 0 ? input.dashboardOwner : undefined].filter((o): o is string => !!o))];
  return { column, visuals, measures: [...new Set([...measures, ...modelMeasures])], owners };
}

/** Every column of the datasets with where it is used, those used nowhere last. */
export function columnUsages(input: UsageInput): ColumnUsage[] {
  const all: ColumnUsage[] = [];
  for (const d of input.datasets) for (const header of d.headers) all.push(usageOfColumn({ dataset: d.id, column: header }, input));
  return all.sort((a, b) => b.visuals.length + b.measures.length - (a.visuals.length + a.measures.length));
}
