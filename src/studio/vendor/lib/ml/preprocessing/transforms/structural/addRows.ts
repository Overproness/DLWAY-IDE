import type { CellValue, DataFrame, Transform, TransformResult } from "../../types";
import { registerTransform } from "../../registry";

/** Rows typed or pasted below the last one of a table, as a spreadsheet's table grows: each is a value for some columns (by name); the columns it does not name are left empty. */
export interface NewRow {
  values: Record<string, CellValue>;
}

interface Params {
  rows: NewRow[];
}

export function newRowsOf(raw: unknown): NewRow[] {
  return (Array.isArray(raw) ? raw : []).filter((r): r is NewRow => !!r && typeof r === "object" && !!(r as NewRow).values && typeof (r as NewRow).values === "object");
}

const addRows: Transform<Params, object> = {
  id: "add-rows",
  name: "Added Rows",
  category: "structural",
  priority: 4,
  description: "Rows typed or pasted below the last row of the table. They are added at the end; a column they do not give a value for is left empty.",
  workerRequired: false,
  trainingOnly: false,
  paramsSchema: {
    properties: {
      // Built by typing below the last row of the grid; there is nothing to type here.
      rows: { type: "string", label: "Added rows", default: [] },
    },
  },
  fit(): object {
    return {};
  },
  transform(df: DataFrame, params: Params): TransformResult {
    const rows = newRowsOf(params.rows);
    if (rows.length === 0) return { df, diagnostics: ["No rows added"] };
    const columns = df.columns.map((c) => ({ ...c, values: [...c.values, ...rows.map((r): CellValue => (c.name in r.values ? (r.values[c.name] ?? null) : null))] }));
    const ignored = new Set(rows.flatMap((r) => Object.keys(r.values)).filter((name) => !df.columns.some((c) => c.name === name)));
    return {
      df: { ...df, columns, rowCount: df.rowCount + rows.length },
      diagnostics: [`Added ${rows.length} row${rows.length === 1 ? "" : "s"}`, ...(ignored.size > 0 ? [`Skipped values for columns that are no longer there: ${[...ignored].join(", ")}`] : [])],
    };
  },
  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },
};

registerTransform(addRows);
export { addRows };
