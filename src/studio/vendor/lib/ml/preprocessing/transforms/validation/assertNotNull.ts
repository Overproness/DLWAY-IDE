import type { Transform, DataFrame, TransformResult } from "../../types";
import { registerTransform } from "../../registry";

interface Params { columns?: string[]; failureMode: "warn" | "error"; }
interface State { columns: string[]; failureMode: string; }

const assertNotNull: Transform<Params, State> = {
  id: "assert-not-null",
  name: "Assert Not Null",
  category: "validation",
  priority: 10,
  description: "Check that the chosen columns have no empty cells (empty text counts as empty). A column that is not in the table fails the check.",
  workerRequired: false,
  trainingOnly: false,
  paramsSchema: {
    properties: {
      columns: { type: "multiselect", label: "Columns to check (empty = all)", default: [], columnRole: "input" },
      failureMode: { type: "select", label: "On failure", enum: ["warn", "error"], default: "warn", description: "Warn marks the step and goes on; error stops a PrepFlow graph there." },
    },
  },

  fit(df: DataFrame, params: Params): State {
    const cols = params.columns?.length ? params.columns : df.columns.map(c => c.name);
    return { columns: cols, failureMode: params.failureMode ?? "warn" };
  },

  transform(df: DataFrame, _params: Params, state: State): TransformResult {
    const diagnostics: string[] = [];
    let passed = true;
    // The rows the rule is broken in (a row with an empty cell in any chosen column), counted once however many of its cells are empty.
    const breaking = new Set<number>();
    for (const colName of state.columns) {
      const col = df.columns.find(c => c.name === colName);
      if (!col) {
        diagnostics.push(`FAIL: column "${colName}" is not in the table, so it cannot be checked`);
        passed = false;
        continue;
      }
      col.values.forEach((v, row) => {
        if (v == null || v === "") breaking.add(row);
      });
      const nullCount = col.values.filter(v => v == null || v === "").length;
      if (nullCount > 0) {
        diagnostics.push(`FAIL: "${colName}" has ${nullCount} empty cell${nullCount === 1 ? "" : "s"}`);
        passed = false;
      }
    }
    if (passed) diagnostics.push(`PASS: ${state.columns.length} column${state.columns.length === 1 ? " has" : "s have"} no empty cells`);
    diagnostics.push(`${breaking.size.toLocaleString()} row${breaking.size === 1 ? "" : "s"} break${breaking.size === 1 ? "s" : ""} this rule now.`);
    return { df, diagnostics, assertionPassed: passed };
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },
};

registerTransform(assertNotNull);
export { assertNotNull };
