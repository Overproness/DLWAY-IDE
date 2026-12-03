// The different values in one column, with how often each occurs, for the header menu's checklist. Read from the WHOLE table when the steps so
// far run as SQL (a 10,000-row preview would leave rare values out of the list), and from the preview's rows when they don't, saying which.

import { getDistinctValuesForColumn } from "../../ml/preprocessing/columnValues";
import type { DataFrame } from "../../ml/preprocessing/types";
import { quoteIdent, quoteLiteral } from "../engine/sql";
import type { EngineHandle } from "../engine/types";

export interface DistinctValue {
  value: string;
  count: number;
}

export interface DistinctValues {
  /** The most common values, in order of appearance in the list a person sees: smallest to largest for numbers, A to Z for text. */
  values: DistinctValue[];
  /** Blank cells (empty or missing) in the whole column. */
  blanks: number;
  rows: number;
  /** How many different non-blank values there are in all, which may be more than `values` holds. */
  totalDistinct: number;
  /** The list was cut at the limit: the most common values are here, the rest can be found by searching. */
  limitHit: boolean;
  /** "table" when counted over every row; "preview" when counted over the preview's rows only. */
  source: "table" | "preview";
}

export const DISTINCT_LIMIT = 1000;

/** The order a person expects in a list of values: numbers by size, text A to Z ignoring case. */
export function sortForDisplay(values: DistinctValue[]): DistinctValue[] {
  const allNumbers = values.length > 0 && values.every((v) => v.value.trim() !== "" && Number.isFinite(Number(v.value)));
  return [...values].sort((a, b) => (allNumbers ? Number(a.value) - Number(b.value) : a.value.localeCompare(b.value, undefined, { sensitivity: "base", numeric: true })));
}

/** A number written the way the JavaScript side writes it (1, not 1.0), so a picked value means the same in both. */
export function normaliseNumber(text: string): string {
  const n = Number(text);
  return text.trim() !== "" && Number.isFinite(n) ? String(n) : text;
}

export async function loadDistinctValues(input: {
  engine: EngineHandle;
  /** A SELECT giving the table as it is at this point of the recipe, or null when the steps so far can't run as SQL. */
  selectSql: string | null;
  /** The preview's rows, used when there is no SQL. */
  df: DataFrame;
  column: string;
  search: string;
  /** The column holds numbers, so a value like 1.0 is written 1. */
  numeric: boolean;
  limit?: number;
}): Promise<DistinctValues> {
  const limit = input.limit ?? DISTINCT_LIMIT;
  const search = input.search.trim();

  if (input.selectSql) {
    const ident = quoteIdent(input.column);
    const text = `CAST(${ident} AS VARCHAR)`;
    const present = `${ident} IS NOT NULL AND ${text} <> ''`;
    // strpos on lowercased text, not LIKE: nothing in what the person typed (%, _) needs escaping.
    const match = search ? ` AND strpos(lower(${text}), lower(${quoteLiteral(search)})) > 0` : "";
    const from = `FROM (${input.selectSql}) AS _t`;
    const list = await input.engine.query(`SELECT ${text} AS v, count(*) AS c ${from} WHERE ${present}${match} GROUP BY 1 ORDER BY c DESC, v LIMIT ${limit + 1}`);
    const totals = await input.engine.query(
      `SELECT count(*) AS n, count(*) FILTER (WHERE NOT (${present})) AS blanks, count(DISTINCT ${ident}) FILTER (WHERE ${present}) AS d ${from}`,
    );
    const limitHit = list.rows.length > limit;
    const values = list.rows.slice(0, limit).map((r) => ({ value: input.numeric ? normaliseNumber(String(r[0])) : String(r[0]), count: Number(r[1]) }));
    return {
      values: sortForDisplay(values),
      blanks: Number(totals.rows[0]?.[1] ?? 0),
      rows: Number(totals.rows[0]?.[0] ?? 0),
      totalDistinct: Number(totals.rows[0]?.[2] ?? values.length),
      limitHit,
      source: "table",
    };
  }

  const result = getDistinctValuesForColumn(input.df, input.column, { search, limit });
  return {
    values: sortForDisplay(result.entries),
    blanks: result.nullCount,
    rows: input.df.rowCount,
    totalDistinct: result.totalDistinct,
    limitHit: result.limitHit,
    source: "preview",
  };
}
