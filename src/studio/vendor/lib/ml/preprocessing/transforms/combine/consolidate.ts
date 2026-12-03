// Consolidate: several tables laid out the same way added up into one — the same cell of each table (by position), or the same row label (by category), with a sum, average, count, minimum,
// maximum, product, standard deviation or variance. The first table gives the layout (its first column holds the labels when consolidating by category).

import type { CellValue, Column, DataFrame, Transform, TransformResult } from "../../types";
import { registerTransform } from "../../registry";

type Params = Record<string, unknown>;
type State = Record<string, never>;

const text = (v: unknown, fallback = ""): string => (typeof v === "string" ? v : v === undefined || v === null ? fallback : String(v));
const num = (v: CellValue | undefined): number | null => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : null);

export type ConsolidateFunction = "sum" | "average" | "count" | "min" | "max" | "product" | "stdev" | "var";

/** The function of the numbers; null when there are none (an empty cell stays empty). */
export function consolidateValues(values: readonly number[], fn: ConsolidateFunction): number | null {
  if (values.length === 0) return fn === "count" ? 0 : null;
  const sum = values.reduce((a, b) => a + b, 0);
  const mean = sum / values.length;
  const variance = values.length > 1 ? values.reduce((a, b) => a + (b - mean) ** 2, 0) / (values.length - 1) : null;
  switch (fn) {
    case "sum": return sum;
    case "average": return mean;
    case "count": return values.length;
    case "min": return Math.min(...values);
    case "max": return Math.max(...values);
    case "product": return values.reduce((a, b) => a * b, 1);
    case "stdev": return variance === null ? null : Math.sqrt(variance);
    case "var": return variance;
  }
}

export const consolidate: Transform<Params, State> = {
  id: "consolidate",
  name: "Consolidate tables",
  category: "combine",
  priority: 9,
  description: "Add up tables laid out the same way into one: the same cell of each table (by position), or the same row label (by category), with a sum, average, count, minimum, maximum, product, standard deviation or variance.",
  workerRequired: false,
  trainingOnly: false,
  multiInput: true,
  paramsSchema: {
    properties: {
      by: {
        type: "select",
        label: "Match",
        enum: ["position", "category"],
        options: [{ value: "position", label: "By position", hint: "The same row and column of each table" }, { value: "category", label: "By category", hint: "Rows with the same label in the first column" }],
        default: "category",
      },
      fn: {
        type: "select",
        label: "Function",
        enum: ["sum", "average", "count", "min", "max", "product", "stdev", "var"],
        options: [
          { value: "sum", label: "Sum" }, { value: "average", label: "Average" }, { value: "count", label: "Count" }, { value: "min", label: "Minimum" },
          { value: "max", label: "Maximum" }, { value: "product", label: "Product" }, { value: "stdev", label: "Standard deviation" }, { value: "var", label: "Variance" },
        ],
        default: "sum",
      },
      byHeader: { type: "boolean", label: "Match the columns by their headers (not by position)", default: true },
      sourceColumnName: { type: "string", label: "Add a column that counts how many tables each row came from (its name; empty for none)", default: "", allowNewColumn: true },
    },
    required: ["by"],
  },
  fit(): State { return {}; },
  transform(df: DataFrame): TransformResult { return { df, diagnostics: ["skipped, multiInput transform, use fitMulti/transformMulti"] }; },
  fitTransform(df: DataFrame, params: Params) { return { result: this.transform(df, params, {}), state: {} }; },
  fitMulti(): State { return {}; },
  transformMulti(inputs: DataFrame[], params: Params): TransformResult {
    const fn = (text(params.fn, "sum") as ConsolidateFunction);
    const by = text(params.by, "category");
    const [first, ...others] = inputs;
    if (!first) return { df: { columns: [], rowCount: 0 }, diagnostics: ["Nothing to consolidate."] };
    // for each table, which of its columns is the one of the first table's column c
    const sourceOf = (frame: DataFrame, c: number): Column | undefined => (params.byHeader === false ? frame.columns[c] : frame.columns.find((x) => x.name === first.columns[c].name) ?? frame.columns[c]);
    const frames = [first, ...others];
    const label = (frame: DataFrame, r: number): string => String(frame.columns[0]?.values[r] ?? "");
    const rowsOut: { label: string; at: { frame: DataFrame; row: number }[] }[] = [];
    if (by === "position") {
      const rows = Math.max(...frames.map((f) => f.rowCount));
      for (let r = 0; r < rows; r++) rowsOut.push({ label: r < first.rowCount ? label(first, r) : "", at: frames.filter((f) => r < f.rowCount).map((frame) => ({ frame, row: r })) });
    } else {
      const index = new Map<string, number>();
      for (const frame of frames) {
        for (let r = 0; r < frame.rowCount; r++) {
          const key = label(frame, r).trim().toLowerCase();
          if (!index.has(key)) { index.set(key, rowsOut.length); rowsOut.push({ label: label(frame, r), at: [] }); }
          rowsOut[index.get(key)!].at.push({ frame, row: r });
        }
      }
    }
    const columns: Column[] = first.columns.map((col, c) => {
      if (c === 0) return { name: col.name, type: col.type, values: rowsOut.map((r) => r.label) };
      return {
        name: col.name,
        type: "float64",
        values: rowsOut.map((r) => {
          const nums: number[] = [];
          for (const { frame, row } of r.at) {
            const n = num(sourceOf(frame, c)?.values[row]);
            if (n !== null) nums.push(n);
          }
          return consolidateValues(nums, fn);
        }),
      };
    });
    const extra = text(params.sourceColumnName).trim();
    if (extra) columns.push({ name: extra, type: "int64", values: rowsOut.map((r) => new Set(r.at.map((a) => a.frame)).size) });
    return { df: { columns, rowCount: rowsOut.length }, diagnostics: [`Consolidated ${frames.length} tables by ${by} with ${fn} → ${rowsOut.length} rows`] };
  },
  fitTransformMulti(inputs: DataFrame[], params: Params) { return { result: this.transformMulti!(inputs, params, {}), state: {} }; },
  describeFit() { return "consolidate"; },
};

registerTransform(consolidate);
