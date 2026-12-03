// dashboard/qa/run.ts
// Works a query out over the rows of a dataset — with the same row filters, aggregations and Top N as a visual of the dashboard — and writes it as SQL, so a person can see what an answer used.
import { aggregateCells, ROWS_FIELD_ID } from "../aggFns";
import { dayNumber } from "../chartGenerators/shared/dates";
import { applyRowFilters, relativeRange } from "../filterEngine";
import type { AggFn, FilterCondition } from "../types";
import type { QaField, QaQuery, QaResult, QaRow, QaSchema } from "./types";

const AGGREGATE_OPS = new Set<FilterCondition["op"]>(["gt", "gte", "lt", "lte"]);

const fieldOf = (schema: QaSchema, id: string): QaField | undefined => schema.fields.find((f) => f.id === id);
const isDateField = (f: QaField | undefined): boolean => f?.kind === "date";

/** A group's name as it is written in an answer: a date column holding milliseconds is written as a day. */
export function labelOfKey(field: QaField | undefined, raw: unknown): string {
  if (raw === null || raw === undefined || raw === "") return "(blank)";
  if (isDateField(field)) {
    const day = dayNumber(raw);
    if (day !== null) return new Date(day * 864e5).toISOString().slice(0, 10);
  }
  return String(raw);
}

/** Is this condition applied to what each group adds up to (a measure that is shown, compared with a number) rather than to the rows? */
export function isAggregateFilter(query: QaQuery, c: FilterCondition): boolean {
  return c.fieldType === "measure" && AGGREGATE_OPS.has(c.op) && query.groupBy.length > 0 && query.measures.some((m) => m.field === c.field && m.agg !== "count" && m.agg !== "distinct");
}

function measureValue(rows: readonly Record<string, unknown>[], field: string, agg: AggFn): number {
  if (field === "*" || field === ROWS_FIELD_ID) return rows.length;
  return aggregateCells(rows.map((r) => r[field]), agg);
}

export function runOnRecords(query: QaQuery, schema: QaSchema, records: readonly Record<string, unknown>[], now: Date = new Date()): QaResult {
  const rowFilters = query.filters.filter((c) => c.op !== "top_n" && !isAggregateFilter(query, c));
  const aggregateFilters = query.filters.filter((c) => isAggregateFilter(query, c));
  const rows = applyRowFilters(records as Record<string, unknown>[], rowFilters, now);
  const groups = new Map<string, { keys: string[]; rows: Record<string, unknown>[] }>();
  const groupFields = query.groupBy.map((g) => fieldOf(schema, g));
  for (const row of rows) {
    const keys = query.groupBy.map((g, i) => labelOfKey(groupFields[i], row[g]));
    const k = keys.join("\u001f");
    const g = groups.get(k) ?? { keys, rows: [] };
    g.rows.push(row);
    groups.set(k, g);
  }
  if (query.groupBy.length === 0 && !groups.has("")) groups.set("", { keys: [], rows });
  let out: QaRow[] = [...groups.values()].map((g) => ({ keys: g.keys, values: query.measures.map((m) => measureValue(g.rows, m.field, m.agg)) }));
  // a group is kept if what it adds up to passes the condition on the measure
  for (const c of aggregateFilters) {
    const at = query.measures.findIndex((m) => m.field === c.field);
    const n = c.numValue ?? 0;
    out = out.filter((r) => (c.op === "gt" ? r.values[at] > n : c.op === "gte" ? r.values[at] >= n : c.op === "lt" ? r.values[at] < n : r.values[at] <= n));
  }
  // the groups of a time field are in time order
  if (groupFields.some((f) => isDateField(f) || f?.grain)) out.sort((a, b) => a.keys.join().localeCompare(b.keys.join()));
  if (query.topN) {
    const at = Math.max(0, query.measures.findIndex((m) => m.field === query.topN!.measure));
    const sign = query.topN.direction === "bottom" ? -1 : 1;
    out = [...out].sort((a, b) => sign * (b.values[at] - a.values[at])).slice(0, query.topN.n);
  }
  return { columns: [...query.groupBy.map((g) => fieldOf(schema, g)?.name ?? g), ...query.measures.map((m) => m.label)], rows: out, matched: rows.length };
}

// ── SQL ──────────────────────────────────────────────────────────────────────────────────────────

const ident = (name: string): string => (/^[a-z_][a-z0-9_]*$/.test(name) ? name : `"${name.replace(/"/g, '""')}"`);
const literal = (v: string | number): string => (typeof v === "number" ? String(v) : `'${String(v).replace(/'/g, "''")}'`);
const SQL_AGG: Record<AggFn, (c: string) => string> = {
  sum: (c) => `SUM(${c})`, avg: (c) => `AVG(${c})`, count: (c) => `COUNT(${c})`, distinct: (c) => `COUNT(DISTINCT ${c})`, min: (c) => `MIN(${c})`, max: (c) => `MAX(${c})`, median: (c) => `MEDIAN(${c})`,
  product: (c) => `PRODUCT(${c})`, countNumbers: (c) => `COUNT(TRY_CAST(${c} AS DOUBLE))`, stdev: (c) => `STDDEV_SAMP(${c})`, stdevp: (c) => `STDDEV_POP(${c})`, var: (c) => `VAR_SAMP(${c})`, varp: (c) => `VAR_POP(${c})`,
  countYes: (c) => `COUNT(${c}) FILTER (WHERE ${c})`, percentYes: (c) => `AVG(CASE WHEN ${c} THEN 1.0 ELSE 0 END)`, countNo: (c) => `COUNT(${c}) FILTER (WHERE NOT ${c})`,
  // "Don't summarize": the column as it is
  none: (c) => c,
};
const dayLiteral = (day: number): string => `DATE '${new Date(day * 864e5).toISOString().slice(0, 10)}'`;

function sqlCondition(c: FilterCondition, schema: QaSchema, now: Date): string {
  const col = ident(c.field);
  const date = isDateField(fieldOf(schema, c.field));
  const day = date ? (fieldOf(schema, c.field)?.dateAs === "ms" ? `CAST(epoch_ms(${col}) AS DATE)` : `CAST(${col} AS DATE)`) : col;
  switch (c.op) {
    case "in": return `${col} IN (${(c.values ?? []).map(literal).join(", ")})`;
    case "not_in": return `${col} NOT IN (${(c.values ?? []).map(literal).join(", ")})`;
    case "gt": return `${col} > ${c.numValue ?? 0}`;
    case "gte": return `${col} >= ${c.numValue ?? 0}`;
    case "lt": return `${col} < ${c.numValue ?? 0}`;
    case "lte": return `${col} <= ${c.numValue ?? 0}`;
    case "between": return `${col} BETWEEN ${c.numValue ?? 0} AND ${c.numValue2 ?? c.numValue ?? 0}`;
    case "date_range": return `${day} BETWEEN ${dayLiteral(c.numValue ?? 0)} AND ${dayLiteral(c.numValue2 ?? c.numValue ?? 0)}`;
    case "relative_date": {
      const [from, to] = relativeRange(c.relative!, now);
      return `${day} BETWEEN ${dayLiteral(from)} AND ${dayLiteral(to)}`;
    }
    default: return `${col} IS NOT NULL`;
  }
}

/** The query as SQL (DuckDB's), the way a person would write it. A Top N is an ORDER BY and a LIMIT. */
export function toSql(query: QaQuery, schema: QaSchema, now: Date = new Date()): string {
  const group = query.groupBy.map((g) => ident(g));
  const aggregate = (m: QaQuery["measures"][number]) => (m.field === "*" || m.field === ROWS_FIELD_ID ? "COUNT(*)" : SQL_AGG[m.agg](ident(m.field)));
  const select = [...group, ...query.measures.map((m) => `${aggregate(m)} AS ${ident(m.label)}`)];
  const rowConditions = query.filters.filter((c) => c.op !== "top_n" && !isAggregateFilter(query, c)).map((c) => sqlCondition(c, schema, now));
  const having = query.filters.filter((c) => isAggregateFilter(query, c)).map((c) => {
    const m = query.measures.find((x) => x.field === c.field)!;
    return `${aggregate(m)} ${{ gt: ">", gte: ">=", lt: "<", lte: "<=" }[c.op as "gt"]} ${c.numValue ?? 0}`;
  });
  const lines = [`SELECT ${select.join(", ")}`, `FROM ${ident(schema.tableName)}`];
  if (rowConditions.length > 0) lines.push(`WHERE ${rowConditions.join("\n  AND ")}`);
  if (group.length > 0) lines.push(`GROUP BY ${group.join(", ")}`);
  if (having.length > 0) lines.push(`HAVING ${having.join(" AND ")}`);
  if (query.topN) {
    const m = query.measures.find((x) => x.field === query.topN!.measure) ?? query.measures[0];
    lines.push(`ORDER BY ${ident(m.label)} ${query.topN.direction === "bottom" ? "ASC" : "DESC"}`, `LIMIT ${query.topN.n}`);
  } else if (group.length > 0) {
    const f = fieldOf(schema, query.groupBy[0]);
    if (isDateField(f) || f?.grain) lines.push(`ORDER BY ${group[0]}`);
  }
  return lines.join("\n");
}
