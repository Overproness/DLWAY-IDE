// What a column holds, in numbers, for the screens that configure a step: how many cells are empty, how the values are spread (minimum, quartiles, median, mean, maximum), the most
// common values. A person choosing what to fill an empty cell with, or which values to call outliers, needs to see these before choosing; they used to be visible only on Data Hub's
// Columns tab, not in PrepFlow where the choice is made.
//
// Computed from the DataFrame's own cells, the same ones the steps read: an empty cell is a missing value (null), as in every transform. A text cell that holds only spaces is NOT
// empty to a transform (it is a value), so it is counted apart (`blank`) rather than hidden, which is how a number column that was read as text because of one " " shows up.

import type { Column, ColumnType, DataFrame } from "./types";

const NUMBER_TYPES = new Set<ColumnType>(["float64", "int64"]);

export const isNumberType = (type: ColumnType): boolean => NUMBER_TYPES.has(type);

export interface HistogramBin {
  from: number;
  to: number;
  count: number;
}

export interface NumericStats {
  /** How many cells hold a number. */
  n: number;
  min: number;
  q1: number;
  median: number;
  q3: number;
  max: number;
  mean: number;
  /** The population standard deviation (divide by n); the sample one is `std * sqrt(n / (n - 1))`. */
  std: number;
  histogram: HistogramBin[];
}

export interface ColumnStats {
  name: string;
  type: ColumnType;
  rows: number;
  /** Cells with no value (null). */
  empty: number;
  /** Text cells that hold nothing but spaces. */
  blank: number;
  /** How many different values the filled cells hold. */
  distinct: number;
  numeric?: NumericStats;
  /** The value that occurs most often (the first of them when several tie, which is the one "Most common" fills with). */
  mode?: { value: string | number | boolean; count: number };
  /** The most frequent values, most frequent first. */
  top: { value: string; count: number }[];
}

const HISTOGRAM_BINS = 10;
const TOP_VALUES = 5;

function isEmptyCell(v: unknown): boolean {
  return v === null || v === undefined || (typeof v === "number" && Number.isNaN(v));
}

/** A quantile with linear interpolation between the two nearest values (what pandas and SQL's quantile_cont give). `sorted` must be ascending and not empty. */
export function quantileOf(sorted: ArrayLike<number>, q: number): number {
  if (sorted.length === 1) return sorted[0];
  const position = (sorted.length - 1) * q;
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower);
}

function numericStats(values: number[]): NumericStats | undefined {
  if (values.length === 0) return undefined;
  const sorted = Float64Array.from(values).sort();
  const min = sorted[0];
  const max = sorted[sorted.length - 1];
  let sum = 0;
  for (const v of sorted) sum += v;
  const mean = sum / sorted.length;
  let squares = 0;
  for (const v of sorted) squares += (v - mean) * (v - mean);
  const std = Math.sqrt(squares / sorted.length);

  const histogram: HistogramBin[] = [];
  if (min === max) {
    histogram.push({ from: min, to: max, count: sorted.length });
  } else {
    const width = (max - min) / HISTOGRAM_BINS;
    const counts = new Array<number>(HISTOGRAM_BINS).fill(0);
    for (const v of sorted) counts[Math.min(HISTOGRAM_BINS - 1, Math.floor((v - min) / width))]++;
    for (let i = 0; i < HISTOGRAM_BINS; i++) histogram.push({ from: min + i * width, to: i === HISTOGRAM_BINS - 1 ? max : min + (i + 1) * width, count: counts[i] });
  }
  return { n: sorted.length, min, q1: quantileOf(sorted, 0.25), median: quantileOf(sorted, 0.5), q3: quantileOf(sorted, 0.75), max, mean, std, histogram };
}

/** The numbers for one column. O(n log n) for a number column (the cells are sorted for the quartiles). */
export function columnStats(column: Column): ColumnStats {
  const counts = new Map<string | number | boolean, number>();
  const numbers: number[] = [];
  let empty = 0;
  let blank = 0;
  const numberColumn = isNumberType(column.type);
  for (const v of column.values) {
    if (isEmptyCell(v)) {
      empty++;
      continue;
    }
    if (typeof v === "string" && v.trim() === "") blank++;
    if (numberColumn && typeof v === "number" && Number.isFinite(v)) numbers.push(v);
    counts.set(v as string | number | boolean, (counts.get(v as string | number | boolean) ?? 0) + 1);
  }
  let mode: ColumnStats["mode"];
  for (const [value, count] of counts) if (!mode || count > mode.count) mode = { value, count };
  const top = [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, TOP_VALUES)
    .map(([value, count]) => ({ value: String(value), count }));
  return { name: column.name, type: column.type, rows: column.values.length, empty, blank, distinct: counts.size, numeric: numberColumn ? numericStats(numbers) : undefined, mode, top };
}

/** How many empty cells and how many text cells holding only spaces a column has: cheap (one pass), for a list of every column. */
export function emptyCounts(column: Column): { empty: number; blank: number } {
  let empty = 0;
  let blank = 0;
  for (const v of column.values) {
    if (isEmptyCell(v)) empty++;
    else if (typeof v === "string" && v.trim() === "") blank++;
  }
  return { empty, blank };
}

const cache = new WeakMap<Column, ColumnStats>();

/** `columnStats`, remembered per column object: a node's input is not rebuilt between renders, and the panel and the forms ask about the same columns. */
export function columnStatsCached(column: Column): ColumnStats {
  let stats = cache.get(column);
  if (!stats) {
    stats = columnStats(column);
    cache.set(column, stats);
  }
  return stats;
}

export function dataFrameEmptyTotals(df: DataFrame): { cells: number; columns: number } {
  let cells = 0;
  let columns = 0;
  for (const column of df.columns) {
    const { empty } = emptyCounts(column);
    if (empty > 0) columns++;
    cells += empty;
  }
  return { cells, columns };
}

/** A statistic as it reads best: the most digits that matter (two decimals), thousands separated, no trailing zeros. A number that is whole is shown whole. */
export function formatStat(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "-";
  const size = Math.abs(value);
  if (size >= 1e12) return value.toExponential(3);
  // A value that two decimals would round to nothing keeps its three significant digits, so 0.0004 is not shown as 0.
  if (size !== 0 && size < 0.01) return String(Number(value.toPrecision(3)));
  return value.toLocaleString("en-US", { maximumFractionDigits: 2 });
}
