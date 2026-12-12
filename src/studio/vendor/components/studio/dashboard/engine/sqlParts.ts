// The pieces of a dashboard's SQL: how a cell of each kind of column is read (empty or not, the number it holds, true or false), a widget's
// calculations (Sum, Average, Median, ...) and its filters, each written so the database gives what the dashboard's JavaScript gives on the same
// rows (components/studio/dashboard/aggFns.ts, filterEngine.ts and lib/formula/values.ts are the rules). Where the two cannot be made to agree for
// every value a column of that kind can hold, the piece is refused with the reason, and the widget is drawn the JavaScript way (or, on a table
// too big to hold in the page, says why it cannot be drawn).
//
// What differs and is accepted, as in lib/formula/sql.ts: sums, averages, products, standard deviations and variances of decimals add the rows in
// the database's own order, so the last digit can differ (whole numbers are exact).
import { quoteIdent, quoteLiteral } from "@/lib/dataHub/engine/sql";
import { blankText, boolWord, numberText } from "@/lib/formula/sql";
import type { AggFn, FilterCondition } from "../types";
import { relativeRange } from "../filterEngine";

/**
 * What a column of the dashboard's view of a table holds (engineTable.ts makes the view):
 *  - integer: whole numbers (a cell is a JavaScript number, or its decimal text when it is too large to be exact);
 *  - number: FLOAT or DOUBLE (a fixed-point DECIMAL is read as a DOUBLE), which can hold NaN and the infinities;
 *  - boolean: true / false;
 *  - text: text;
 *  - dateText: a DATE or TIMESTAMP column, read as its ISO text ("2024-03-05", "2024-03-05 10:00:00"), so a filter on days can read it.
 */
export type CellKind = "integer" | "number" | "boolean" | "text" | "dateText";

export class Refusal extends Error {}
export const refuse = (why: string): never => {
  throw new Refusal(why);
};

/** The kind of a DuckDB type as DESCRIBE writes it, after the view's casts; null for one the view does not keep. */
export function kindOfType(type: string): CellKind | null {
  const t = type.trim().toUpperCase();
  if (/^(TINYINT|SMALLINT|INTEGER|INT|BIGINT|HUGEINT|UTINYINT|USMALLINT|UINTEGER|UBIGINT|UHUGEINT)$/.test(t)) return "integer";
  if (/^(FLOAT|REAL|DOUBLE)$/.test(t)) return "number";
  if (t === "BOOLEAN") return "boolean";
  if (t === "VARCHAR") return "text";
  return null;
}

/** What the view does with a column of this source type: keep it, read it as a DOUBLE, or read it as text (dates, lists, anything else). */
export function viewCastOf(type: string): { cast: "keep" | "double" | "text"; kind: CellKind } {
  const t = type.trim().toUpperCase();
  const kept = kindOfType(t);
  if (kept) return { cast: "keep", kind: kept };
  if (/^DECIMAL/.test(t) || t === "NUMERIC") return { cast: "double", kind: "number" };
  if (/^(DATE|TIMESTAMP)/.test(t)) return { cast: "text", kind: "dateText" };
  return { cast: "text", kind: "text" };
}

const DBL = (v: number): string => (Number.isNaN(v) ? "CAST('nan' AS DOUBLE)" : v === Infinity ? "CAST('inf' AS DOUBLE)" : v === -Infinity ? "CAST('-inf' AS DOUBLE)" : `CAST(${quoteLiteral(String(v))} AS DOUBLE)`);

/** The cells of a column, as the dashboard reads them. `col` is the column's SQL (a quoted name, or `1` for "Number of rows"). */
export class Cell {
  constructor(
    readonly col: string,
    readonly kind: CellKind,
    /** An integer column that holds a date as the page does: a number of milliseconds since 1970 (engineTable.ts, `dates`). It reads as any integer does, and its days are those dayNumber() finds in the number. */
    readonly date = false,
  ) {}

  static of(name: string, kind: CellKind, date = false): Cell {
    return new Cell(quoteIdent(name), kind, date);
  }

  /** "Number of rows": 1 on every row. */
  static ones(): Cell {
    return new Cell("CAST(1 AS INTEGER)", "integer");
  }

  private get text(): boolean {
    return this.kind === "text" || this.kind === "dateText";
  }

  /** isBlank: nothing, blank text, NaN. */
  blank(): string {
    if (this.text) return blankText(this.col);
    if (this.kind === "number") return `(${this.col} IS NULL OR isnan(${this.col}))`;
    return `(${this.col} IS NULL)`;
  }

  /** The empty cell of a line told to show gaps (chartData.ts isEmptyCell): nothing, "", NaN (blank text is not empty there). */
  empty(): string {
    if (this.text) return `(${this.col} IS NULL OR ${this.col} = '')`;
    if (this.kind === "number") return `(${this.col} IS NULL OR isnan(${this.col}))`;
    return `(${this.col} IS NULL)`;
  }

  /** The number numbersIn takes from a cell (lib/formula/values.ts): a finite number, numeric text, true/false or a Yes/No word as 1 and 0; NULL when the cell gives none. */
  number(): string {
    switch (this.kind) {
      case "integer":
        return `CAST(${this.col} AS DOUBLE)`;
      case "number":
        return `(CASE WHEN isfinite(CAST(${this.col} AS DOUBLE)) THEN CAST(${this.col} AS DOUBLE) END)`;
      case "boolean":
        return `(CASE WHEN ${this.col} THEN CAST(1 AS DOUBLE) WHEN NOT ${this.col} THEN CAST(0 AS DOUBLE) END)`;
      default:
        return `COALESCE(${numberText(this.col)}, (CASE ${boolWord(this.col)} WHEN true THEN CAST(1 AS DOUBLE) WHEN false THEN CAST(0 AS DOUBLE) END))`;
    }
  }

  /** Whether toPlainNumber reads a number in the cell (Count of numbers): a true/false is not one. */
  plainNumber(): string {
    switch (this.kind) {
      case "integer":
        return `(${this.col} IS NOT NULL)`;
      case "number":
        return `COALESCE(isfinite(CAST(${this.col} AS DOUBLE)), false)`;
      case "boolean":
        return "false";
      default:
        return `(${numberText(this.col)} IS NOT NULL)`;
    }
  }

  /** parseBooleanLike: true, false or NULL. */
  truth(): string {
    switch (this.kind) {
      case "boolean":
        return this.col;
      case "integer":
      case "number":
        return `(CASE WHEN ${this.col} = 1 THEN true WHEN ${this.col} = 0 THEN false END)`;
      default:
        return boolWord(this.col);
    }
  }

  /** The value rows are grouped by for `String(cell ?? "")`: text with nothing as "", a number with -0 as 0 (NaN is one group). The caller writes the name with nameOf. */
  key(): string {
    if (this.text) return `COALESCE(${this.col}, '')`;
    if (this.kind === "number") return `(CAST(${this.col} AS DOUBLE) + CAST(0 AS DOUBLE))`;
    return this.col;
  }

  /** The value Count (distinct) tells apart: String(cell) of a cell that is not blank. */
  distinctKey(): string {
    if (this.text) return `(CASE WHEN NOT ${blankText(this.col)} THEN ${this.col} END)`;
    if (this.kind === "number") return `(CASE WHEN NOT isnan(CAST(${this.col} AS DOUBLE)) THEN CAST(${this.col} AS DOUBLE) + CAST(0 AS DOUBLE) END)`;
    return this.col;
  }
}

/** The name a group key the database gave is called by: String(cell ?? ""). */
export const nameOf = (value: unknown): string => (value === null || value === undefined ? "" : String(value));

/** One number from the cells of a group, as aggregateCells gives it (an empty group gives 0). "Don't summarize" is the group's first number, in the order `order` (the SQL
 *  of the column that numbers the rows) gives; without one it is refused. */
export function aggregateSql(agg: AggFn, cell: Cell, order?: string): string {
  const n = cell.number();
  const count = `COUNT(${n})`;
  switch (agg) {
    case "sum":
      return `COALESCE(SUM(${n}), CAST(0 AS DOUBLE))`;
    case "avg":
      return `COALESCE(AVG(${n}), CAST(0 AS DOUBLE))`;
    case "min":
      return `COALESCE(MIN(${n}), CAST(0 AS DOUBLE))`;
    case "max":
      return `COALESCE(MAX(${n}), CAST(0 AS DOUBLE))`;
    case "median":
      // JavaScript: the middle of the sorted numbers, or the two middle ones added and halved. quantile_disc picks the number at place ceil(count * q) - 1 of the sorted ones, so
      // 0.5 is the lower middle and a hair above 0.5 is the upper one (for an odd count both are the middle, and (m + m) / 2 is m; the hair, 1e-11, is far under 1 / (2 * count)
      // for any count a table can have). Asked as a list the two are picked from ONE sort, where a second quantile of the numbers turned round sorted them again.
      return `(CASE WHEN ${count} = 0 THEN CAST(0 AS DOUBLE) ELSE (quantile_disc(${n}, [0.5, 0.50000000001])[1] + quantile_disc(${n}, [0.5, 0.50000000001])[2]) / 2 END)`;
    case "product":
      return `(CASE WHEN ${count} = 0 THEN CAST(0 AS DOUBLE) ELSE product(${n}) END)`;
    case "stdev":
      return `(CASE WHEN ${count} < 2 THEN CAST(0 AS DOUBLE) ELSE stddev_samp(${n}) END)`;
    case "var":
      return `(CASE WHEN ${count} < 2 THEN CAST(0 AS DOUBLE) ELSE var_samp(${n}) END)`;
    case "stdevp":
      return `(CASE WHEN ${count} = 0 THEN CAST(0 AS DOUBLE) ELSE stddev_pop(${n}) END)`;
    case "varp":
      return `(CASE WHEN ${count} = 0 THEN CAST(0 AS DOUBLE) ELSE var_pop(${n}) END)`;
    case "count":
      return `COUNT(CASE WHEN NOT ${cell.blank()} THEN 1 END)`;
    case "distinct":
      return `COUNT(DISTINCT ${cell.distinctKey()})`;
    case "countNumbers":
      return `COUNT(CASE WHEN ${cell.plainNumber()} THEN 1 END)`;
    case "countYes":
      return `COUNT(CASE WHEN ${cell.truth()} THEN 1 END)`;
    case "countNo":
      return `COUNT(CASE WHEN NOT ${cell.truth()} THEN 1 END)`;
    case "percentYes": {
      const yes = `COUNT(CASE WHEN ${cell.truth()} THEN 1 END)`;
      const both = `COUNT(${cell.truth()})`;
      return `(CASE WHEN ${both} = 0 THEN CAST(0 AS DOUBLE) ELSE (CAST(${yes} AS DOUBLE) / ${both}) * 100 END)`;
    }
    case "none":
      return order ? `COALESCE(first(${n} ORDER BY ${order}) FILTER (WHERE ${n} IS NOT NULL), CAST(0 AS DOUBLE))` : refuse("a value that is not summarized");
  }
  return refuse(`the calculation ${String(agg)}`);
}

// ---- filters ---------------------------------------------------------------------------------------------------------------------------------

/** Text with an ASCII needle lower-cased as JavaScript's toLowerCase() does for every match that matters to that needle: the one letter whose lower case
 *  starts with an ASCII letter in both but differs after it is İ (U+0130), "i̇" in JavaScript and "i" in the database. */
const lowerLikeJs = (s: string): string => `lower(replace(${s}, 'İ', 'i̇'))`;

/** The text String(cell ?? "") gives, for a kind whose text the database writes as JavaScript does (not a decimal number). */
function stringOf(cell: Cell): string {
  switch (cell.kind) {
    case "text":
    case "dateText":
      return `COALESCE(${cell.col}, '')`;
    case "integer":
      return `COALESCE(CAST(${cell.col} AS VARCHAR), '')`;
    case "boolean":
      return `(CASE WHEN ${cell.col} THEN 'true' WHEN NOT ${cell.col} THEN 'false' ELSE '' END)`;
    default:
      return refuse("text read from a decimal number (the database and JavaScript write decimals differently)");
  }
}

/** String(value) === String(cell): one value of an "is one of" list, as a test on the cell (never NULL). */
function equalsText(cell: Cell, value: string): string {
  // String(null) is "null": a list that holds that word picks the empty cells too
  const orNull = value === "null" ? ` OR ${cell.col} IS NULL` : "";
  switch (cell.kind) {
    case "text":
    case "dateText":
      return `(COALESCE(${cell.col} = ${quoteLiteral(value)}, false)${orNull})`;
    case "integer":
      return `(COALESCE(CAST(${cell.col} AS VARCHAR) = ${quoteLiteral(value)}, false)${orNull})`;
    case "boolean":
      return value === "true" ? `COALESCE(${cell.col}, false)` : value === "false" ? `COALESCE(NOT ${cell.col}, false)` : value === "null" ? `(${cell.col} IS NULL)` : "false";
    case "number": {
      if (value === "NaN") return `COALESCE(isnan(${cell.col}), false)`;
      const n = Number(value);
      // only the one way JavaScript writes a number can equal String(cell)
      const matches = value !== "" && String(n) === value ? `COALESCE(CAST(${cell.col} AS DOUBLE) = ${DBL(n)}, false)` : "false";
      return `(${matches}${orNull})`;
    }
  }
}

/** Number(cell), for a comparison with a number: NULL is 0, NaN never compares. Text is refused (Number() reads "", hex and "Infinity" its own way). */
function numberForCompare(cell: Cell): { value: string; ok: string } {
  switch (cell.kind) {
    case "integer":
      return { value: `COALESCE(CAST(${cell.col} AS DOUBLE), CAST(0 AS DOUBLE))`, ok: "true" };
    case "number":
      return { value: `COALESCE(CAST(${cell.col} AS DOUBLE), CAST(0 AS DOUBLE))`, ok: `NOT isnan(COALESCE(CAST(${cell.col} AS DOUBLE), CAST(0 AS DOUBLE)))` };
    case "boolean":
      return { value: `(CASE WHEN ${cell.col} THEN CAST(1 AS DOUBLE) ELSE CAST(0 AS DOUBLE) END)`, ok: "true" };
    default:
      return refuse("a comparison with a number on a text column");
  }
}

/** The day number dayNumber() reads from the ISO text of a date (chartGenerators/shared/dates.ts): Date.UTC's own way with the year, month and day, so a year below 100 is
 *  read as 1900 and more, as JavaScript does. */
function dayOf(cell: Cell): string {
  if (cell.date) {
    // dayNumber() reads the text of a number of 9 to 14 digits (engineTable.ts keeps no other in a column it takes as dates) as milliseconds from 1e11 up and as seconds below it;
    // the text of a number with a fraction is no day at all.
    const v = `CAST(${cell.col} AS DOUBLE)`;
    return `(CASE WHEN ${v} = floor(${v}) THEN CAST(floor((CASE WHEN abs(${v}) >= 1e11 THEN ${v} ELSE ${v} * 1000 END) / 86400000.0) AS BIGINT) END)`;
  }
  if (cell.kind !== "dateText") return refuse("a filter on days on a column that is not a date");
  const part = (i: number) => `CAST(regexp_extract(${cell.col}, '^(\\d{4})-(\\d{1,2})-(\\d{1,2})', ${i}) AS INTEGER)`;
  const year = `(CASE WHEN ${part(1)} < 100 THEN ${part(1)} + 1900 ELSE ${part(1)} END)`;
  const date = `(make_date(${year}, 1, 1) + INTERVAL (${part(2)} - 1) MONTH + INTERVAL (${part(3)} - 1) DAY)`;
  return `(CASE WHEN regexp_matches(${cell.col}, '^\\d{4}-\\d{1,2}-\\d{1,2}') THEN date_diff('day', DATE '1970-01-01', CAST(${date} AS DATE)) END)`;
}

/** A filter condition as a test on each row (never NULL), or refused. `cellOf` names the kind of each column of the view; `now` is the day relative dates count from. */
export function conditionSql(c: FilterCondition, cellOf: (field: string) => Cell | null, now: Date): string {
  if (c.op === "top_n") return "true"; // worked out on the aggregated rows
  if (c.grouping) return refuse("a filter on a grouped field");
  const cell = cellOf(c.field);
  if (!cell) return refuse(`a filter on ${c.field}, which is not a column of the table`);
  switch (c.op) {
    case "in":
    case "not_in": {
      const tests = (c.values ?? []).map((v) => equalsText(cell, String(v)));
      const any = tests.length > 0 ? `(${tests.join(" OR ")})` : "false";
      return c.op === "in" ? any : `(NOT ${any})`;
    }
    case "contains":
    case "starts_with":
    case "ends_with": {
      const needle = String(c.values?.[0] ?? "").toLowerCase();
      if (needle.length === 0) return "true";
      if (!/^[\x00-\x7f]*$/.test(needle)) return refuse("a text search for letters past ASCII (the database lower-cases some of them differently)");
      const hay = lowerLikeJs(stringOf(cell));
      const fn = c.op === "contains" ? "contains" : c.op === "starts_with" ? "starts_with" : "suffix";
      return `${fn}(${hay}, ${quoteLiteral(needle)})`;
    }
    case "is_blank":
      return cell.blank();
    case "not_blank":
      return `(NOT ${cell.blank()})`;
    case "gt":
    case "gte":
    case "lt":
    case "lte": {
      const { value, ok } = numberForCompare(cell);
      const limit = c.numValue ?? 0;
      if (Number.isNaN(limit)) return "false";
      const op = c.op === "gt" ? ">" : c.op === "gte" ? ">=" : c.op === "lt" ? "<" : "<=";
      return `(${ok} AND ${value} ${op} ${DBL(limit)})`;
    }
    case "between": {
      const lo = Math.min(c.numValue ?? 0, c.numValue2 ?? c.numValue ?? 0);
      const hi = Math.max(c.numValue ?? 0, c.numValue2 ?? c.numValue ?? 0);
      if (Number.isNaN(lo) || Number.isNaN(hi)) return "false";
      const { value, ok } = numberForCompare(cell);
      return `(NOT ${cell.blank()} AND ${ok} AND ${value} >= ${DBL(lo)} AND ${value} <= ${DBL(hi)})`;
    }
    case "date_range": {
      const lo = Math.min(c.numValue ?? 0, c.numValue2 ?? c.numValue ?? 0);
      const hi = Math.max(c.numValue ?? 0, c.numValue2 ?? c.numValue ?? 0);
      return `COALESCE(${dayOf(cell)} BETWEEN ${lo} AND ${hi}, false)`;
    }
    case "relative_date": {
      if (!c.relative) return "true";
      const [from, to] = relativeRange(c.relative, now);
      return `COALESCE(${dayOf(cell)} BETWEEN ${from} AND ${to}, false)`;
    }
    case "compare_field":
      return refuse("a comparison of two fields");
    case "wildcard":
      return refuse("a wildcard pattern (JavaScript's and the database's patterns read letters differently)");
    default:
      return "true";
  }
}
