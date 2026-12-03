// dashboard/widgetQuery.ts
// The question a visual asks of its table, written as SQL: the fields on its shelves grouped, the measures added up the way they are set, the filters that reach it as a WHERE. It is what the performance analyzer shows
// beside a visual's times, so it can be copied and run elsewhere; the browser works the same numbers out itself, so a filter that SQL can't say on its own (a relative date, a top N) is noted in a comment instead.
import { ROWS_FIELD_ID } from "./aggFns";
import { parseGroupedFieldId } from "./fieldGrouping";
import type { AggFn, DashboardWidget, Field, FilterCondition } from "./types";

const ident = (name: string): string => `"${name.replace(/"/g, '""')}"`;
const literal = (v: string | number): string => (typeof v === "number" ? String(v) : `'${v.replace(/'/g, "''")}'`);

const AGG: Partial<Record<AggFn, (c: string) => string>> = {
  sum: (c) => `SUM(${c})`,
  avg: (c) => `AVG(${c})`,
  count: (c) => `COUNT(${c})`,
  distinct: (c) => `COUNT(DISTINCT ${c})`,
  min: (c) => `MIN(${c})`,
  max: (c) => `MAX(${c})`,
  median: (c) => `median(${c})`,
  product: (c) => `product(${c})`,
  countNumbers: (c) => `COUNT(TRY_CAST(${c} AS DOUBLE))`,
  stdev: (c) => `stddev_samp(${c})`,
  stdevp: (c) => `stddev_pop(${c})`,
  var: (c) => `var_samp(${c})`,
  varp: (c) => `var_pop(${c})`,
};

function predicate(c: FilterCondition): string | null {
  const column = ident(parseGroupedFieldId(c.field)?.field ?? c.field);
  const values = c.values ?? [];
  switch (c.op) {
    case "in":
      return values.length > 0 ? `${column} IN (${values.map(literal).join(", ")})` : "FALSE";
    case "not_in":
      return values.length > 0 ? `${column} NOT IN (${values.map(literal).join(", ")})` : null;
    case "contains":
      return values.length > 0 ? `(${values.map((v) => `${column} ILIKE ${literal(`%${v}%`)}`).join(" OR ")})` : null;
    case "starts_with":
      return values.length > 0 ? `(${values.map((v) => `${column} ILIKE ${literal(`${v}%`)}`).join(" OR ")})` : null;
    case "ends_with":
      return values.length > 0 ? `(${values.map((v) => `${column} ILIKE ${literal(`%${v}`)}`).join(" OR ")})` : null;
    case "is_blank":
      return `(${column} IS NULL OR CAST(${column} AS VARCHAR) = '')`;
    case "not_blank":
      return `(${column} IS NOT NULL AND CAST(${column} AS VARCHAR) <> '')`;
    case "gt":
      return c.numValue === undefined ? null : `${column} > ${c.numValue}`;
    case "gte":
      return c.numValue === undefined ? null : `${column} >= ${c.numValue}`;
    case "lt":
      return c.numValue === undefined ? null : `${column} < ${c.numValue}`;
    case "lte":
      return c.numValue === undefined ? null : `${column} <= ${c.numValue}`;
    case "between":
      return c.numValue === undefined || c.numValue2 === undefined ? null : `${column} BETWEEN ${c.numValue} AND ${c.numValue2}`;
    default:
      return null;
  }
}

/** The SQL of a visual over a table, with the filters that reach it. Fields that are worked out in the browser (calculated fields) are named in a comment. */
export function widgetSql(widget: Pick<DashboardWidget, "chartType" | "shelves" | "marks">, table: string, conditions: readonly FilterCondition[] = []): string {
  const dims: Field[] = [...widget.shelves.columns.filter((f) => f.type === "dimension"), ...widget.shelves.color, ...widget.shelves.detail].filter((f, i, all) => all.findIndex((x) => x.id === f.id) === i);
  const measures: Field[] = [...widget.shelves.rows, ...widget.shelves.columns].filter((f) => f.type === "measure");
  const notes: string[] = [];
  const dimSql = dims.map((f) => {
    if (f.calc) {
      notes.push(`-- ${f.name} is a calculated field, worked out in the browser`);
      return `NULL AS ${ident(f.name)}`;
    }
    return `${ident(parseGroupedFieldId(f.id)?.field ?? f.id)} AS ${ident(f.name)}`;
  });
  const measureSql = measures.map((f) => {
    if (f.id === ROWS_FIELD_ID) return `COUNT(*) AS ${ident(f.name)}`;
    if (f.calc) {
      notes.push(`-- ${f.name} is a calculated field, worked out in the browser`);
      return `NULL AS ${ident(f.name)}`;
    }
    // "Don't summarize": the column as it is, one row for each value it takes in a group, so it is grouped by below
    if (f.agg === "none") return `${ident(f.id)} AS ${ident(f.name)}`;
    const make = AGG[f.agg ?? "sum"];
    return make ? `${make(ident(f.id))} AS ${ident(f.name)}` : `SUM(${ident(f.id)}) AS ${ident(f.name)}`;
  });
  const wheres: string[] = [];
  for (const c of conditions) {
    const p = predicate(c);
    if (p) wheres.push(p);
    else notes.push(`-- the filter on ${c.field} (${c.op}) is applied in the browser`);
  }
  const select = [...dimSql, ...measureSql];
  const lines = [`-- ${widget.marks.title?.trim() || widget.chartType}`, ...notes, `SELECT ${select.length > 0 ? select.join(", ") : "*"}`, `FROM ${ident(table)}`];
  if (wheres.length > 0) lines.push(`WHERE ${wheres.join("\n  AND ")}`);
  const rawAt = measures.flatMap((f, i) => (f.agg === "none" && f.id !== ROWS_FIELD_ID && !f.calc ? [dims.length + i + 1] : []));
  if (dims.length > 0 && measures.length > 0) lines.push(`GROUP BY ${[...dims.map((_, i) => i + 1), ...rawAt].join(", ")}`);
  if (dims.length > 0) lines.push("ORDER BY 1");
  return lines.join("\n");
}
