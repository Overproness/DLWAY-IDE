import type { Transform, DataFrame, TransformResult, CellValue, Column } from "../../types";
import { registerTransform } from "../../registry";

interface Params {
  columns: string[];
  separator: string;
  resultColumnName: string;
  /** Leave empty cells out, so "Ann" + (nothing) + "Smith" is "Ann Smith" and not "Ann  Smith". Steps saved before this setting existed keep every cell. */
  skipEmpty?: boolean;
  /** Take the merged columns out once merged. */
  removeOriginal?: boolean;
}
type State = object;

const mergeColumns: Transform<Params, State> = {
  id: "merge-columns",
  name: "Merge Columns",
  category: "structural",
  priority: 7,
  description: "Concatenate multiple columns into one, joined by a separator.",
  workerRequired: false,
  trainingOnly: false,
  paramsSchema: {
    properties: {
      columns: { type: "multiselect", label: "Columns to merge", default: [], columnRole: "input" },
      separator: { type: "string", label: "Separator", default: " " },
      resultColumnName: { type: "string", label: "Result column name", required: true, allowNewColumn: true },
      skipEmpty: { type: "boolean", label: "Leave out empty cells", default: true, description: "Without this an empty cell still gets its separator: a missing middle name leaves two spaces." },
      removeOriginal: { type: "boolean", label: "Remove the merged columns", default: false },
    },
    required: ["columns", "resultColumnName"],
  },

  validateParams(params: Params): string | null {
    if (!params.columns || params.columns.length < 2) return "Pick at least two columns to merge.";
    if (!params.resultColumnName || !params.resultColumnName.trim()) return "Name the result column.";
    return null;
  },

  fit(): State {
    return {};
  },

  transform(df: DataFrame, params: Params): TransformResult {
    const wanted = params.columns ?? [];
    const cols = wanted.map((n) => df.columns.find((c) => c.name === n)).filter((c): c is Column => c != null);
    const missing = wanted.filter((n) => !df.columns.some((c) => c.name === n));
    const separator = params.separator ?? " ";
    const name = params.resultColumnName.trim();
    const empty = (v: CellValue | undefined) => v === null || v === undefined || v === "";
    const values: CellValue[] = [];
    for (let i = 0; i < df.rowCount; i++) {
      const parts = cols.map((c) => (empty(c.values[i]) ? "" : String(c.values[i])));
      values.push((params.skipEmpty ? parts.filter((p) => p !== "") : parts).join(separator));
    }
    const merged: Column = { name, type: "string", values };
    const dropped = new Set(params.removeOriginal ? cols.map((c) => c.name) : []);
    const replacing = df.columns.some((c) => c.name === name);
    // A column already called that is replaced where it stands, not doubled.
    const kept = df.columns.filter((c) => !dropped.has(c.name) || c.name === name);
    const columns = replacing ? kept.map((c) => (c.name === name ? merged : c)) : [...kept, merged];
    const diagnostics = [`Merged ${cols.length} columns into "${name}"${replacing ? " (replacing the column of that name)" : ""}`];
    if (missing.length > 0) diagnostics.push(`Not found, left out: ${missing.join(", ")}`);
    return { df: { ...df, columns }, diagnostics };
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },
};

registerTransform(mergeColumns);
export { mergeColumns };
