// How a formula, a dashboard and a column summary read a cell. One set of rules so that a bar that sums a column and a formula that sums the
// same column cannot disagree: an empty cell is empty (never 0), numbers may be written as text ("1,200", " 3.5 "), and a true/false column
// counts as 1 and 0. Dependency-free apart from the shared true/false word list.
import { parseBooleanLike } from "@/lib/ml/preprocessing/booleanWords";

/** An empty cell: nothing, an empty or blank text, or a number that is not one (NaN). */
export function isBlank(v: unknown): boolean {
  return v === null || v === undefined || (typeof v === "string" && v.trim() === "") || (typeof v === "number" && Number.isNaN(v));
}

/** Text that is a number written the usual way: an optional sign, digits with an optional point and exponent ("1e5", ".5", "5."), or digits grouped by
 *  thousands commas ("1,200.50"). Hexadecimal ("0x10"), "Infinity" and underscores ("1_000") are not numbers here: JavaScript's Number() reads some of them
 *  and DuckDB others, and a formula must give the same answer in both. The SQL translation (lib/formula/sql.ts) uses this same pattern. */
export const NUMBER_TEXT = /^[-+]?(\d{1,3}(,\d{3})+(\.\d+)?|(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?)$/;

/** The number a cell holds: numbers, numeric text (a thousands comma is allowed) and true/false as 1 and 0. Null for an empty cell and for text
 *  that is not a number, so arithmetic on them gives an empty result rather than a made-up 0. */
export function toNumber(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (typeof v !== "string") return null;
  const text = v.trim();
  if (text === "") return null;
  if (!NUMBER_TEXT.test(text)) return null;
  const n = Number(text.replace(/,/g, ""));
  return Number.isFinite(n) ? n : null;
}

/** The number a cell holds when it is a number or written as one, and does not count a true/false word: what arithmetic and comparisons use. */
export function toPlainNumber(v: unknown): number | null {
  return typeof v === "boolean" ? null : toNumber(v);
}

/** The numbers among some cells, for Sum, Average and the like. A Yes/No (true/false) cell is 1 or 0, so summing a flag counts the Yes. Empty
 *  cells and text that is not a number are left out. */
export function numbersIn(cells: readonly unknown[]): number[] {
  const out: number[] = [];
  for (const cell of cells) {
    if (isBlank(cell)) continue;
    const n = toNumber(cell);
    if (n !== null) {
      out.push(n);
      continue;
    }
    const word = parseBooleanLike(cell);
    if (word !== null) out.push(word ? 1 : 0);
  }
  return out;
}

/** Whether a cell counts as true: true/false and the usual Yes/No words are read as they say, a number is true unless 0, any other text is true
 *  when it is not empty. An empty cell is false. */
export function toBoolean(v: unknown): boolean {
  if (typeof v === "boolean") return v;
  if (typeof v === "number") return v !== 0 && !Number.isNaN(v);
  if (isBlank(v)) return false;
  const word = parseBooleanLike(v);
  return word === null ? true : word;
}

export type ColumnAggregate = "sum" | "avg" | "count" | "distinct" | "min" | "max" | "median" | "product" | "countNumbers" | "stdev" | "stdevp" | "var" | "varp" | "countYes" | "percentYes" | "countNo";

/** One number from some cells of a column. Empty cells never count as 0: they are left out of every function, and Count counts the cells that
 *  have a value (of any kind: text, a date, a true/false). A group with nothing to work on gives 0. */
export function aggregateCells(cells: readonly unknown[], agg: ColumnAggregate): number {
  // A true/false column: how many cells are true (Yes), how many are false (No), and the share of the ones that are either that are true, as a number of percent.
  if (agg === "countYes" || agg === "countNo" || agg === "percentYes") {
    let yes = 0;
    let no = 0;
    for (const cell of cells) {
      const parsed = parseBooleanLike(cell);
      if (parsed === true) yes++;
      else if (parsed === false) no++;
    }
    if (agg === "countYes") return yes;
    if (agg === "countNo") return no;
    return yes + no === 0 ? 0 : (yes / (yes + no)) * 100;
  }
  if (agg === "count") {
    let n = 0;
    for (const cell of cells) if (!isBlank(cell)) n++;
    return n;
  }
  if (agg === "distinct") {
    const seen = new Set<string>();
    for (const cell of cells) if (!isBlank(cell)) seen.add(String(cell));
    return seen.size;
  }
  // Count Numbers: the cells that are numbers, or written as one (a true/false word or text is not).
  if (agg === "countNumbers") {
    let n = 0;
    for (const cell of cells) if (toPlainNumber(cell) !== null) n++;
    return n;
  }
  const values = numbersIn(cells);
  if (values.length === 0) return 0;
  switch (agg) {
    case "product":
      return values.reduce((p, v) => p * v, 1);
    case "stdev":
    case "stdevp":
    case "var":
    case "varp": {
      // The sample (n − 1) and the whole population (n); a sample of one has no spread to estimate, so it gives 0 like a group with nothing in it.
      const sample = agg === "stdev" || agg === "var";
      if (sample && values.length < 2) return 0;
      const mean = values.reduce((s, v) => s + v, 0) / values.length;
      const variance = values.reduce((s, v) => s + (v - mean) * (v - mean), 0) / (sample ? values.length - 1 : values.length);
      return agg === "stdev" || agg === "stdevp" ? Math.sqrt(variance) : variance;
    }
    case "avg":
      return values.reduce((s, v) => s + v, 0) / values.length;
    case "min":
      return values.reduce((m, v) => (v < m ? v : m), Infinity);
    case "max":
      return values.reduce((m, v) => (v > m ? v : m), -Infinity);
    case "median": {
      const sorted = [...values].sort((a, b) => a - b);
      const mid = Math.floor(sorted.length / 2);
      return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
    }
    default:
      return values.reduce((s, v) => s + v, 0);
  }
}
