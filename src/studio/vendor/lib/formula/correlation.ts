// Pearson correlation between columns of a table held as records, for the dashboard's correlation heatmap. Reads cells the way every other
// summary does (lib/formula/values.ts): an empty cell is left out, numbers written as text count, and true/false (Yes/No) is 1 and 0. Each pair
// uses the rows where BOTH cells have a value. Dependency-free apart from those shared rules.
import { parseBooleanLike } from "@/lib/ml/preprocessing/booleanWords";
import { isBlank, toNumber } from "./values";

/** The number a cell holds for correlation: a number, numeric text, or a true/false word as 1 / 0. Null for an empty cell or any other text. */
export function correlationValue(cell: unknown): number | null {
  if (isBlank(cell)) return null;
  const n = toNumber(cell);
  if (n !== null) return n;
  const word = parseBooleanLike(cell);
  return word === null ? null : word ? 1 : 0;
}

export interface CorrelationMatrix {
  /** The fields correlated, in the order asked for. */
  fields: string[];
  /** r[i][j]: Pearson's r between field i and field j, from -1 to 1. Null when it cannot be worked out (fewer than 3 shared rows, or a field that
   *  never changes). The diagonal is 1 for a field that varies. */
  r: (number | null)[][];
  /** How many rows each pair shared. */
  n: number[][];
}

/** The fields that can be correlated at all: at least three numeric cells, and not all the same. Others come back in `skipped` with the reason. */
export function usableFields(records: readonly Record<string, unknown>[], fields: readonly string[]): { usable: string[]; skipped: { field: string; reason: "not-numeric" | "constant" }[] } {
  const usable: string[] = [];
  const skipped: { field: string; reason: "not-numeric" | "constant" }[] = [];
  for (const field of fields) {
    const seen = new Set<number>();
    let count = 0;
    for (const row of records) {
      const v = correlationValue(row[field]);
      if (v === null) continue;
      count++;
      seen.add(v);
    }
    if (count < 3) skipped.push({ field, reason: "not-numeric" });
    else if (seen.size < 2) skipped.push({ field, reason: "constant" });
    else usable.push(field);
  }
  return { usable, skipped };
}

export function correlationMatrix(records: readonly Record<string, unknown>[], fields: readonly string[]): CorrelationMatrix {
  const columns = fields.map((field) => records.map((row) => correlationValue(row[field])));
  const size = fields.length;
  const r: (number | null)[][] = Array.from({ length: size }, () => new Array<number | null>(size).fill(null));
  const n: number[][] = Array.from({ length: size }, () => new Array<number>(size).fill(0));
  for (let i = 0; i < size; i++) {
    for (let j = i; j < size; j++) {
      // Two passes: the means first, then the spread about them. Summing squares of the raw values loses every digit for numbers far from
      // zero (a million-row id, a timestamp), where the variance is a tiny difference of two huge sums.
      let count = 0;
      let sa = 0;
      let sb = 0;
      for (let k = 0; k < records.length; k++) {
        const a = columns[i][k];
        const b = columns[j][k];
        if (a === null || b === null) continue;
        count++;
        sa += a;
        sb += b;
      }
      n[i][j] = n[j][i] = count;
      if (count < 3) continue;
      const meanA = sa / count;
      const meanB = sb / count;
      let covariance = 0;
      let varianceA = 0;
      let varianceB = 0;
      for (let k = 0; k < records.length; k++) {
        const a = columns[i][k];
        const b = columns[j][k];
        if (a === null || b === null) continue;
        covariance += (a - meanA) * (b - meanB);
        varianceA += (a - meanA) ** 2;
        varianceB += (b - meanB) ** 2;
      }
      const denominator = Math.sqrt(varianceA * varianceB);
      if (!(denominator > 0) || !Number.isFinite(denominator)) continue;
      const value = Math.max(-1, Math.min(1, covariance / denominator));
      r[i][j] = r[j][i] = value;
    }
  }
  return { fields: [...fields], r, n };
}
