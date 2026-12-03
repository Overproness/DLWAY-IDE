// "Column distribution": the small chart under a column's name, which shows at a glance what the column holds. A column of numbers is drawn as a histogram (the shape of the
// values); a column of text, dates or true/false as bars for its most common values. Worked out from the rows in view, and only for as many as keep the grid quick.

import type { CellValue, ColumnType } from "../../ml/preprocessing/types";
import { isBlank, toPlainNumber } from "../../formula/values";

export interface DistributionBar {
  /** What the bar stands for: a value, or the range of a bin. */
  label: string;
  count: number;
}

export interface ColumnDistribution {
  kind: "histogram" | "values";
  bars: DistributionBar[];
  /** How many different values the column has (of the rows looked at), for the tooltip. */
  distinct: number;
  /** Rows looked at that hold something. */
  filled: number;
}

const HISTOGRAM_BINS = 10;
const VALUE_BARS = 8;
const MAX_ROWS = 20_000;

const plain = (n: number): string => String(Number(n.toPrecision(6)));

export function columnDistribution(values: readonly CellValue[], type?: ColumnType): ColumnDistribution | null {
  const looked = values.length > MAX_ROWS ? values.slice(0, MAX_ROWS) : values;
  const filled = looked.filter((v) => !isBlank(v));
  if (filled.length === 0) return null;
  const distinct = new Set(filled.map((v) => String(v))).size;

  const numeric = type === "float64" || type === "int64";
  if (numeric) {
    const numbers = filled.map((v) => toPlainNumber(v)).filter((n): n is number => n !== null);
    if (numbers.length > 0) {
      const min = Math.min(...numbers);
      const max = Math.max(...numbers);
      // A column with few different numbers is better drawn as one bar for each than cut into bins.
      if (distinct > HISTOGRAM_BINS && max > min) {
        const width = (max - min) / HISTOGRAM_BINS;
        const counts = new Array<number>(HISTOGRAM_BINS).fill(0);
        for (const n of numbers) counts[Math.min(HISTOGRAM_BINS - 1, Math.floor((n - min) / width))]++;
        return { kind: "histogram", distinct, filled: filled.length, bars: counts.map((count, i) => ({ label: `${plain(min + i * width)} to ${plain(min + (i + 1) * width)}`, count })) };
      }
    }
  }

  const counts = new Map<string, number>();
  for (const v of filled) counts.set(String(v), (counts.get(String(v)) ?? 0) + 1);
  const bars = [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
    .slice(0, VALUE_BARS)
    .map(([label, count]) => ({ label, count }));
  return { kind: "values", distinct, filled: filled.length, bars };
}
