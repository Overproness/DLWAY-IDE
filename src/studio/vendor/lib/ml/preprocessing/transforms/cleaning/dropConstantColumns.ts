import type { Transform, DataFrame, TransformResult } from "../../types";
import { registerTransform } from "../../registry";

interface Params { ignoreColumns?: string[]; }
interface State { columnsToKeep: string[]; }

const dropConstantColumns: Transform<Params, State> = {
  id: "drop-constant-columns",
  name: "Constant Column Removal",
  category: "cleaning",
  priority: 8,
  description: "Drop columns that hold only one value (empty cells aside). Needs at least two rows to tell whether a column varies.",
  workerRequired: false,
  trainingOnly: false,
  paramsSchema: {
    properties: {
      ignoreColumns: { type: "multiselect", label: "Columns to never drop", default: [], columnRole: "input" },
    },
  },

  fit(df: DataFrame, params: Params): State {
    const ignore = new Set(params.ignoreColumns ?? []);
    const keep: string[] = [];
    // With no rows, or one, nothing can vary: every column would look constant and the whole table would go. Nothing is judged.
    if (df.rowCount < 2) return { columnsToKeep: df.columns.map((c) => c.name) };
    for (const col of df.columns) {
      if (ignore.has(col.name)) { keep.push(col.name); continue; }
      const nonNull = col.values.filter(v => v != null);
      if (nonNull.length === 0) continue;  // all-null → treat as constant, drop
      const first = nonNull[0];
      const isConstant = nonNull.every(v => v === first);
      if (!isConstant) keep.push(col.name);
    }
    return { columnsToKeep: keep };
  },

  transform(df: DataFrame, _params: Params, state: State): TransformResult {
    if (df.rowCount < 2) return { df, diagnostics: [`The table has ${df.rowCount} row${df.rowCount === 1 ? "" : "s"}: it takes at least 2 to tell whether a column varies, so nothing was dropped`] };
    const keepSet = new Set(state.columnsToKeep);
    const dropped = df.columns.filter(c => !keepSet.has(c.name)).map(c => c.name);
    const columns = df.columns.filter(c => keepSet.has(c.name));
    return {
      df: { ...df, columns },
      diagnostics: dropped.length > 0
        ? [`Dropped ${dropped.length} constant column${dropped.length !== 1 ? "s" : ""}: ${dropped.join(", ")}`]
        : ["No constant columns found"],
    };
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },
};

registerTransform(dropConstantColumns);
export { dropConstantColumns };
