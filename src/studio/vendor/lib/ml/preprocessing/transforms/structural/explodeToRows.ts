import type { Transform, DataFrame, TransformResult, Column, CellValue } from "../../types";
import { registerTransform } from "../../registry";

interface Params {
  column: string;
  delimiter: string;
  trimWhitespace: boolean;
  dropEmpty: boolean;
}
type State = Params;

function splitParts(value: CellValue, params: Params): string[] {
  if (value == null) return [""];
  let parts = String(value).split(params.delimiter || ",");
  if (params.trimWhitespace) parts = parts.map((p) => p.trim());
  if (params.dropEmpty) parts = parts.filter((p) => p !== "");
  return parts.length > 0 ? parts : [""];
}

// Splits a delimited cell into multiple ROWS (e.g. "Java;C++;HTML" -> 3 rows), duplicating every
// other column's value across the exploded rows. Distinct from split-column, which splits into
// multiple COLUMNS on the same row — use that one when the cardinality per cell is fixed/small,
// this one when you want each token treated as its own observation (e.g. counting/grouping by
// individual language, not by the raw multi-value string).
const explodeToRows: Transform<Params, State> = {
  id: "explode-to-rows",
  name: "Explode Delimited Column to Rows",
  category: "structural",
  priority: 7,
  description: "Split a delimited cell (e.g. \"Java;C++;HTML\") into one row per value, duplicating the rest of that row's columns.",
  workerRequired: false,
  trainingOnly: false,
  paramsSchema: {
    properties: {
      column: { type: "columns", label: "Column", required: true, columnRole: "input", minColumns: 1, maxColumns: 1 },
      delimiter: { type: "string", label: "Delimiter", default: ";" },
      trimWhitespace: { type: "boolean", label: "Trim whitespace around each value", default: true },
      dropEmpty: { type: "boolean", label: "Drop empty values", default: true },
    },
    required: ["column", "delimiter"],
  },

  validateParams(params: Params): string | null {
    if (!params.column) return "Pick a column.";
    return null;
  },

  fit(_df: DataFrame, params: Params): State {
    return { ...params };
  },

  transform(df: DataFrame, _params: Params, state: State): TransformResult {
    const source = df.columns.find((c) => c.name === state.column);
    if (!source) return { df, diagnostics: [`Column "${state.column}" not found`] };

    const perRowParts: string[][] = source.values.map((v) => splitParts(v, state));
    const newRowCount = perRowParts.reduce((sum, parts) => sum + parts.length, 0);

    const columns: Column[] = df.columns.map((col) => {
      const values: CellValue[] = new Array(newRowCount);
      let out = 0;
      for (let row = 0; row < df.rowCount; row++) {
        const repeatCount = perRowParts[row].length;
        for (let k = 0; k < repeatCount; k++) {
          values[out++] = col.name === state.column ? perRowParts[row][k] : col.values[row];
        }
      }
      return { name: col.name, type: col.name === state.column ? "string" : col.type, values };
    });

    return {
      df: { columns, rowCount: newRowCount },
      diagnostics: [`Exploded "${state.column}" on "${state.delimiter}": ${df.rowCount} rows -> ${newRowCount} rows`],
    };
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },
};

registerTransform(explodeToRows);
export { explodeToRows };
