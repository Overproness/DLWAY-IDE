// dashboard/aggFns.ts
// Per-measure aggregation functions (Power BI's Sum/Average/Count/Min/Max/
// Median picker on a Values-well field) — shared by the in-browser grouping
// logic in chartData.ts and the Shelf badge UI.
import { aggregateCells as aggregateColumnCells, numbersIn } from "@/lib/formula/values";
import type { AggFn, Field } from "./types";

export const AGG_LABELS: Record<AggFn, string> = {
  sum: "SUM",
  avg: "AVG",
  count: "COUNT",
  distinct: "DISTINCT",
  min: "MIN",
  max: "MAX",
  median: "MEDIAN",
  product: "PRODUCT",
  countNumbers: "COUNT NUM",
  stdev: "STDEV",
  stdevp: "STDEV.P",
  var: "VAR",
  varp: "VAR.P",
  countYes: "COUNT YES",
  percentYes: "% YES",
  countNo: "COUNT NO",
  none: "RAW",
};

/** The calculations a number field offers, "Don't summarize" last. */
export const AGG_OPTIONS: AggFn[] = ["sum", "avg", "count", "distinct", "min", "max", "median", "product", "countNumbers", "stdev", "stdevp", "var", "varp", "none"];

/** The calculations that give one number for one bar, slice or card: every one but "Don't summarize", which draws the field's values as they are. A chart
 *  that shows a single number (a card, a gauge) offers only these. */
export const SUMMARY_AGG_OPTIONS: AggFn[] = AGG_OPTIONS.filter((agg) => agg !== "none");

/** What a true/false field can be counted as: how many are Yes (the default), the share that are Yes, how many are No, and the two counts every field has. */
export const BOOLEAN_AGG_OPTIONS: AggFn[] = ["countYes", "percentYes", "countNo", "count", "distinct"];

/** The calculations a field offers on a Values well: the usual ones, or the true/false ones for a true/false field. */
export const aggOptionsFor = (field: Pick<Field, "booleanWords">): AggFn[] => (field.booleanWords ? BOOLEAN_AGG_OPTIONS : AGG_OPTIONS);

/** The calculation a field gets when it is dropped on a Values well: Count of Yes for a true/false field, else Count (a text or date field is counted). */
export const defaultAggFor = (field: Pick<Field, "booleanWords" | "agg">): AggFn => field.agg ?? (field.booleanWords ? "countYes" : "count");

/** What a person reads: "Count (distinct)" rather than DISTINCT. */
export const AGG_NAMES: Record<AggFn, string> = {
  sum: "Sum",
  avg: "Average",
  count: "Count",
  distinct: "Count (distinct)",
  min: "Minimum",
  max: "Maximum",
  median: "Median",
  product: "Product",
  countNumbers: "Count (numbers only)",
  stdev: "Standard deviation (sample)",
  stdevp: "Standard deviation (population)",
  var: "Variance (sample)",
  varp: "Variance (population)",
  countYes: "Count of Yes",
  percentYes: "% Yes",
  countNo: "Count of No",
  none: "Don't summarize",
};

/** The calculation as a person reads it for this field: "Count of Yes" becomes "Count of Y" or "Count of True" when that is how the data writes it. */
export function aggName(agg: AggFn, field?: Pick<Field, "booleanWords">): string {
  const [yes, no] = field?.booleanWords ?? ["Yes", "No"];
  if (agg === "countYes") return `Count of ${yes}`;
  if (agg === "percentYes") return `% ${yes}`;
  if (agg === "countNo") return `Count of ${no}`;
  return AGG_NAMES[agg];
}

/** The value every field list offers: how many rows are in each bar, slice or card. Not a column of the data; each row counts as 1. */
export const ROWS_FIELD_ID = "__rows__";
export const ROWS_FIELD: Field = { id: ROWS_FIELD_ID, name: "Number of rows", type: "measure", agg: "count" };

/** The cell a row holds for a field. The built-in "Number of rows" is 1 on every row. */
export function cellOf(row: Record<string, unknown>, fieldId: string): unknown {
  return fieldId === ROWS_FIELD_ID ? 1 : row[fieldId];
}

/** One number from some cells of a column: Sum, Average, Count and the rest, empty cells left out. The rules live in lib/formula/values.ts so a
 *  formula's SUM([x]) and a bar's Sum of x always agree. */
export function aggregateCells(cells: readonly unknown[], agg: AggFn): number {
  // "Don't summarize" has nothing to add up. Where one number is still wanted for a group of cells (a mark that stands for several rows), it is the
  // group's first value: the same number every row of a group that does not vary has.
  if (agg === "none") return numbersIn(cells)[0] ?? 0;
  return aggregateColumnCells(cells, agg);
}

/** Aggregates numbers already extracted. Kept for callers that hold plain numbers; a column's cells go through aggregateCells. */
export function aggregateValues(values: number[], agg: AggFn): number {
  return aggregateCells(values, agg);
}

// ── Value fields that sit on a chart more than once ───────────────────────────────────────────────────────────────────────────────────────────────────
// An average and a median of the same column are two values of one chart. The first copy keeps the column's own id, so every chart saved before copies
// existed reads as it did; a later copy carries a `uid`. The shelf tells copies apart by `shelfItemId`; the data keeps a column of its own for each, named by
// `valueKeysOf`.

/** What a pill on a shelf is: its column, plus the copy it is when the column is on the well more than once. */
export function shelfItemId(field: Pick<Field, "id" | "uid">): string {
  return field.uid ?? field.id;
}

/** A value as a person reads it: "Average of MonthlyCharges", "MonthlyCharges (raw)" for one that is not summarized, "Count of Yes (Churn)" for a flag. "Number of
 *  rows" and a formula measure are only their name: they have no calculation to name. */
export function valueTitle(field: Pick<Field, "id" | "name" | "agg" | "booleanWords" | "formulaMeasure">): string {
  if (field.id === ROWS_FIELD_ID || field.formulaMeasure) return field.name;
  const agg = field.agg ?? "sum";
  if (agg === "none") return `${field.name} (raw)`;
  return field.booleanWords ? `${aggName(agg, field)} (${field.name})` : `${aggName(agg)} of ${field.name}`;
}

/** The name each value has in a chart's data, in the order given. A column used once is named by its id, as it always was. A column used more than once is named
 *  by what each copy is ("Average of MonthlyCharges", "Median of MonthlyCharges"), so no two copies share a column of the data; copies that are the same
 *  calculation are told apart by a number. */
export function valueKeysOf(fields: readonly Pick<Field, "id" | "name" | "agg" | "booleanWords" | "formulaMeasure">[]): string[] {
  const uses = new Map<string, number>();
  for (const field of fields) uses.set(field.id, (uses.get(field.id) ?? 0) + 1);
  const taken = new Set(fields.filter((field) => uses.get(field.id) === 1).map((field) => field.id));
  return fields.map((field) => {
    if (uses.get(field.id) === 1) return field.id;
    const title = valueTitle(field);
    let key = title;
    for (let copy = 2; taken.has(key); copy++) key = `${title} (${copy})`;
    taken.add(key);
    return key;
  });
}

/** The calculation a second copy of a column starts with: the first of the usual ones not yet on the well for that column, so dropping a field again gives a
 *  different number to start from, and the person only has to pick the one they want. */
export function nextAggFor(used: readonly (AggFn | undefined)[]): AggFn {
  const taken = new Set(used.map((agg) => agg ?? "sum"));
  return (["sum", "avg", "median", "min", "max", "count", "distinct"] as AggFn[]).find((agg) => !taken.has(agg)) ?? "sum";
}

/** Whether a value can sit on a well more than once: a column with a calculation to pick. "Number of rows" and a formula measure have none, so a second
 *  copy would only repeat the first. */
export function canRepeatValue(field: Pick<Field, "id" | "type" | "formulaMeasure">): boolean {
  return field.type === "measure" && field.id !== ROWS_FIELD_ID && !field.formulaMeasure;
}
