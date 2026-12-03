import type { Transform, DataFrame, TransformResult } from "../../types";
import { registerTransform } from "../../registry";

interface Params { columns?: string[]; min?: number; max?: number; inclusive: boolean; }
interface State { columns: string[]; min?: number; max?: number; inclusive: boolean; }

const assertRange: Transform<Params, State> = {
  id: "assert-range",
  name: "Assert Value Range",
  category: "validation",
  priority: 9,
  description: "Check that numbers fall within a minimum and a maximum (inclusive or exclusive). Empty cells are not checked.",
  workerRequired: false,
  trainingOnly: false,
  paramsSchema: {
    properties: {
      columns: { type: "multiselect", label: "Columns to check (empty = all numeric)", default: [], columnRole: "input", acceptedColumnTypes: ["float64", "int64"] },
      min: { type: "number", label: "Minimum value (omit to skip lower bound)" },
      max: { type: "number", label: "Maximum value (omit to skip upper bound)" },
      inclusive: { type: "boolean", label: "Inclusive bounds", default: true },
    },
  },

  validateParams(params: Params): string | null {
    const has = (v: unknown) => typeof v === "number" && !Number.isNaN(v);
    if (!has(params.min) && !has(params.max)) return "Set a minimum, a maximum, or both: with neither, every value passes.";
    if (has(params.min) && has(params.max) && (params.min as number) > (params.max as number)) return "The minimum is above the maximum.";
    return null;
  },

  fit(df: DataFrame, params: Params): State {
    const cols = params.columns?.length
      ? params.columns
      : df.columns.filter(c => c.type === "float64" || c.type === "int64").map(c => c.name);
    return { columns: cols, min: params.min, max: params.max, inclusive: params.inclusive ?? true };
  },

  transform(df: DataFrame, _params: Params, state: State): TransformResult {
    const diagnostics: string[] = [];
    let passed = true;
    const { min, max, inclusive } = state;
    // The rows with a value outside the range in any chosen column, counted once each.
    const breaking = new Set<number>();

    const inRange = (v: number): boolean => {
      if (min !== undefined) {
        if (inclusive ? v < min : v <= min) return false;
      }
      if (max !== undefined) {
        if (inclusive ? v > max : v >= max) return false;
      }
      return true;
    };

    for (const colName of state.columns) {
      const col = df.columns.find(c => c.name === colName);
      if (!col) {
        diagnostics.push(`FAIL: column "${colName}" is not in the table, so it cannot be checked`);
        passed = false;
        continue;
      }
      if (col.type !== "float64" && col.type !== "int64") {
        diagnostics.push(`FAIL: "${colName}" holds ${col.type === "string" ? "text" : col.type}, not numbers, so it cannot be checked against a range`);
        passed = false;
        continue;
      }
      let violations = 0;
      let example: number | null = null;
      col.values.forEach((v, row) => {
        if (v == null || typeof v !== "number") return;
        if (!inRange(v)) { violations++; breaking.add(row); if (example === null) example = v; }
      });
      if (violations > 0) {
        diagnostics.push(`FAIL: "${colName}" has ${violations} out-of-range value(s) (e.g. ${example})`);
        passed = false;
      } else {
        diagnostics.push(`PASS: "${colName}" within [${min ?? "-∞"}, ${max ?? "+∞"}]`);
      }
    }

    diagnostics.push(`${breaking.size.toLocaleString()} row${breaking.size === 1 ? "" : "s"} break${breaking.size === 1 ? "s" : ""} this rule now.`);
    return { df, diagnostics, assertionPassed: passed };
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },
};

registerTransform(assertRange);
export { assertRange };
