import type { Transform, DataFrame, TransformResult } from "../../types";
import { inferColumnType } from "../../../../database/rows";
import { registerTransform } from "../../registry";

interface Params { rowIndex: number; }
interface State { newNames: string[]; sourceRowIndex: number; }

const promoteHeader: Transform<Params, State> = {
  id: "promote-header",
  name: "Row-to-Names Header Promotion",
  category: "structural",
  priority: 7,
  description: "Use a row's values as the column headers (common for Excel imports). The row, and any rows above it (a title, a note), are removed. Row 0 is the first row, as numbered beside the table.",
  workerRequired: false,
  trainingOnly: false,
  paramsSchema: {
    properties: {
      rowIndex: { type: "number", label: "Row to use as the header (0 = the first row)", minimum: 0, default: 0 },
    },
    required: ["rowIndex"],
  },

  validateParams(params: Params): string | null {
    const row = params.rowIndex ?? 0;
    if (!Number.isInteger(row) || row < 0) return "Enter a whole row number, 0 or more.";
    return null;
  },

  fit(df: DataFrame, params: Params): State {
    const row = df.columns.map(c => String(c.values[params.rowIndex] ?? ""));
    const used = new Map<string, number>();
    const newNames = row.map(name => {
      const base = name.trim() || "col";
      const count = used.get(base) ?? 0;
      const final = count === 0 ? base : `${base}_${count + 1}`;
      used.set(base, count + 1);
      return final;
    });
    return { newNames, sourceRowIndex: params.rowIndex };
  },

  transform(df: DataFrame, _params: Params, state: State): TransformResult {
    // A row that is not there cannot be promoted: leave the table as it is rather than cut a row that does not exist.
    if (state.sourceRowIndex >= df.rowCount) {
      return { df, diagnostics: [`There is no row ${state.sourceRowIndex}: the table has ${df.rowCount} row${df.rowCount === 1 ? "" : "s"}, numbered 0 to ${Math.max(0, df.rowCount - 1)}. Nothing was changed.`] };
    }
    const newColumns = df.columns.map((col, i) => {
      const rest = col.values.slice(state.sourceRowIndex + 1);
      const inferred = inferColumnType(rest) as typeof col.type;
      // A column of numbers that arrived as text becomes numbers, so its type and its values say the same thing; a column with nothing in it keeps its type.
      const type = (inferred as string) === "unknown" ? col.type : inferred;
      const values = type === "float64" || type === "int64" ? rest.map((v) => (v === null || v === undefined || v === "" ? null : typeof v === "number" ? v : Number(v))) : rest;
      return { name: state.newNames[i] ?? col.name, type, values };
    });
    const above = state.sourceRowIndex;
    return {
      df: { columns: newColumns, rowCount: df.rowCount - state.sourceRowIndex - 1 },
      diagnostics: [`Promoted row ${state.sourceRowIndex} as header${above > 0 ? `; ${above} row${above === 1 ? "" : "s"} above it removed` : ""}`],
    };
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },
};

registerTransform(promoteHeader);
export { promoteHeader };
