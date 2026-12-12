// Steps that reshape a table, as SQL: Pivoting, in its plain form (one row label, one value column, one summary, no totals). It gives the same table as the step in memory
// (lib/ml/preprocessing/transforms/structural/pivot.ts); live proof in __tests__/live/pivotFold.live.test.ts.
//
// The step learns its headers from the table (the values of the pivot column, as text, in JavaScript's own order) and then works from what it learned, so the fold asks the engine for
// the distinct values, lets the step's own fit() order them, and writes one column for each into the query. It stays in memory (as every folder does) for what SQL would not say the same:
// several row labels, other layouts, a second value column, totals, a blank column of its own, or a row label, header or value column of a kind whose text or sum would differ (decimals,
// text that reads as numbers where a sum is asked for, NaN and infinities), more than 200 headers, and a table with a column called like one the fold uses.

import { quoteIdent, quoteLiteral } from "../engine/sql";
import { getTransform } from "../../ml/preprocessing/registry";
import type { DataFrame } from "../../ml/preprocessing/types";
import { describe, numbered, text, type Folder, type Params } from "./foldWrangle";

const MAX_HEADERS = 200;
const WHOLE = /^(TINYINT|SMALLINT|INTEGER|INT|BIGINT|UTINYINT|USMALLINT|UINTEGER)$/;
/** What JavaScript's trim() takes off the ends of a text, so a cell of nothing else is empty to the step. */
const JS_BLANK = String.raw`^[ \t\n\v\f\r\x{00a0}\x{1680}\x{2000}-\x{200a}\x{2028}\x{2029}\x{202f}\x{205f}\x{3000}\x{feff}]*$`;

const foldPivot: Folder = async (step, fromSql, engine, given) => {
  const p = step.params as Params;
  const d = await describe(engine, fromSql);
  if (d.names.some((n) => n === "_rn" || n.startsWith("__"))) return null;
  const [index, header, value] = [p.indexColumn, p.pivotColumn, p.valueColumn];
  if (typeof index !== "string" || typeof header !== "string" || typeof value !== "string" || new Set([index, header, value]).size !== 3) return null;
  if (![index, header, value].every((n) => d.names.includes(n))) return null;
  const empty = (v: unknown) => v === undefined || v === null || (Array.isArray(v) && v.length === 0);
  if (!empty(p.extraIndexColumns) || !empty(p.extraValueColumns)) return null;
  if (!(p.grandTotals === undefined || p.grandTotals === "none") || p.includeBlank === true) return null;
  if (p.layout !== undefined && p.layout !== "flat") return null;
  const agg = p.aggFn;
  if (typeof agg !== "string" || !["first", "sum", "mean", "count", "min", "max"].includes(agg)) return null;
  if (p.fillValue !== undefined && typeof p.fillValue !== "string") return null;
  // the kinds of column whose text, order and sums are the same in SQL as in memory
  const textOrWhole = (n: string) => d.types[n] === "VARCHAR" || WHOLE.test(d.types[n] ?? "");
  if (!textOrWhole(index) || !textOrWhole(header)) return null;
  const kind = d.kinds[value];
  const numeric = kind?.kind === "number" || kind?.kind === "integer";
  if (["sum", "mean", "min", "max"].includes(agg) ? !numeric : !(numeric || kind?.kind === "text" || kind?.kind === "boolean")) return null;
  const v = quoteIdent(value);
  if (kind?.kind === "number" && kind.floating) {
    const odd = await engine.query(`SELECT count(*) FROM (${fromSql}) WHERE ${v} IS NOT NULL AND NOT isfinite(${v})`);
    if (Number(odd.rows[0]?.[0] ?? 0) > 0) return null;
  }
  const asText = (n: string) => (d.types[n] === "VARCHAR" ? quoteIdent(n) : `CAST(${quoteIdent(n)} AS VARCHAR)`);
  // the headers the step learns: the distinct values of the header column, ordered by its own fit()
  const t = getTransform("pivot");
  if (!t) return null;
  let state: Record<string, unknown>;
  if (given !== undefined) state = given;
  else {
    const found = await engine.query(`SELECT DISTINCT ${asText(header)} FROM (${fromSql}) WHERE ${quoteIdent(header)} IS NOT NULL LIMIT ${MAX_HEADERS + 1}`);
    if (found.rows.length > MAX_HEADERS) return null;
    const frame: DataFrame = { rowCount: found.rows.length, columns: [{ name: header, type: "string", values: found.rows.map((r) => String(r[0])) }] };
    try {
      state = t.fit(frame, step.params as never) as Record<string, unknown>;
    } catch {
      return null;
    }
  }
  const categories = state.categories;
  if (!Array.isArray(categories) || categories.length > MAX_HEADERS || categories.some((c) => typeof c !== "string")) return null;
  if (state.indexColumn !== index || state.pivotColumn !== header || state.valueColumn !== value || state.aggFn !== agg) return null;
  const names = (categories as string[]).map((c) => `${header}_${c}`);
  if (new Set([...names, index]).size !== names.length + 1) return null;
  // what an empty place gets: nothing, a number, or a word
  const fillText = text(state.fillValue).trim();
  const fillCell: number | string | null = fillText === "" ? null : Number.isFinite(Number(fillText)) ? Number(fillText) : fillText;
  const numbers = numeric || agg === "count";
  if (typeof fillCell === "string" && kind?.kind !== "text") return null;
  if (typeof fillCell === "number" && !numbers) return null;
  const fill = fillCell === null ? null : typeof fillCell === "number" ? `CAST(${quoteLiteral(String(fillCell))} AS DOUBLE)` : quoteLiteral(fillCell);
  const blank = (c: string) => `(${c} IS NULL OR regexp_matches(${c}, ${quoteLiteral(JS_BLANK)}))`;
  const present = kind?.kind === "text" ? `NOT ${blank(v)}` : `${v} IS NOT NULL`;
  const number = `CAST(${v} AS DOUBLE)`;
  const cell = (cat: string): string => {
    const here = `__cat = ${quoteLiteral(cat)}`;
    if (agg === "count") return `(CASE WHEN count(*) FILTER (WHERE ${here}) = 0 THEN ${fill ?? "NULL"} ELSE count(*) FILTER (WHERE ${here} AND ${present}) END)`;
    const made =
      agg === "first" ? `first(${v} ORDER BY _rn) FILTER (WHERE ${here} AND ${present})`
      : agg === "sum" ? `sum(${number}) FILTER (WHERE ${here})`
      : agg === "mean" ? `avg(${number}) FILTER (WHERE ${here})`
      : agg === "min" ? `min(${number}) FILTER (WHERE ${here})`
      : `max(${number}) FILTER (WHERE ${here})`;
    return fill === null ? made : `COALESCE(${made}, ${fill})`;
  };
  const select = [`first(${quoteIdent(index)} ORDER BY _rn) AS ${quoteIdent(index)}`, ...(categories as string[]).map((c, i) => `${cell(c)} AS ${quoteIdent(names[i])}`)];
  const inner = `SELECT *, COALESCE(${asText(index)}, '') AS __key, COALESCE(${asText(header)}, '') AS __cat FROM (${numbered(fromSql)})`;
  const total = await engine.query(`SELECT count(*), count(DISTINCT COALESCE(${asText(index)}, '')) FROM (${fromSql})`);
  const rows = Number(total.rows[0]?.[0] ?? 0);
  const leaves = Number(total.rows[0]?.[1] ?? 0);
  return {
    sql: `SELECT ${select.join(", ")} FROM (${inner}) GROUP BY __key ORDER BY min(_rn)`,
    state,
    notes: [`Pivoted ${rows} rows → ${leaves} rows, ${categories.length} categories`],
  };
};

export const RESHAPE_FOLDERS: Record<string, Folder> = {
  pivot: foldPivot,
};
