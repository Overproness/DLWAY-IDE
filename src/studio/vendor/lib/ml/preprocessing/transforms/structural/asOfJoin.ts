import type { Transform, DataFrame, TransformResult, SerializedDataFrame, Column } from "../../types";
import { deserializeDataFrame } from "../../types";
import { registerTransform } from "../../registry";

interface Params {
  leftTimestampColumn: string;
  rightDatasetSnapshot: SerializedDataFrame;
  rightTimestampColumn: string;
  rightColumns: string[];
  tolerance?: number;  // milliseconds; undefined = no tolerance limit
}
interface State {
  sortedTimestamps: number[];
  rightColumnData: Record<string, (number | string | boolean | null)[]>;
  rightColumns: string[];
  tolerance?: number;
}

const asOfJoin: Transform<Params, State> = {
  id: "as-of-join",
  name: "As-Of Temporal Join",
  category: "structural",
  priority: 8,
  description: "Join two datasets on the nearest prior timestamp, preventing data leakage.",
  workerRequired: false,
  trainingOnly: false,
  paramsSchema: {
    properties: {
      leftTimestampColumn: { type: "columns", label: "Left timestamp column", required: true, columnRole: "input", acceptedColumnTypes: ["datetime", "string"], minColumns: 1, maxColumns: 1 },
      rightTimestampColumn: { type: "string", label: "Right timestamp column name", required: true },
      rightColumns: { type: "multiselect", label: "Right columns to add", default: [], columnRole: "output", allowNewColumn: true },
      tolerance: { type: "number", label: "Tolerance (ms)", description: "Max allowed time difference; leave 0 for none", default: 0 },
    },
    required: ["leftTimestampColumn", "rightTimestampColumn"],
  },

  fit(_df: DataFrame, params: Params): State {
    const rightDf = deserializeDataFrame(params.rightDatasetSnapshot);
    const tsCol = rightDf.columns.find(c => c.name === params.rightTimestampColumn);
    const indices = Array.from({ length: rightDf.rowCount }, (_, i) => i);
    const timestamps = tsCol?.values.map(v => v == null ? -Infinity : new Date(String(v)).getTime()) ?? [];
    // Sort by timestamp
    indices.sort((a, b) => (timestamps[a] ?? -Infinity) - (timestamps[b] ?? -Infinity));
    const sortedTimestamps = indices.map(i => timestamps[i] ?? -Infinity);
    const rightColumnData: Record<string, (number | string | boolean | null)[]> = {};
    for (const colName of params.rightColumns) {
      const col = rightDf.columns.find(c => c.name === colName);
      rightColumnData[colName] = col ? indices.map(i => col.values[i]) : [];
    }
    return { sortedTimestamps, rightColumnData, rightColumns: params.rightColumns, tolerance: params.tolerance };
  },

  transform(df: DataFrame, _params: Params, state: State): TransformResult {
    const leftTsCol = df.columns.find(c => c.name === _params.leftTimestampColumn);
    if (!leftTsCol) return { df, diagnostics: [`Timestamp column "${_params.leftTimestampColumn}" not found`] };
    const newCols: Column[] = state.rightColumns.map(name => ({
      name, type: "float64" as const, values: [] as (number | string | boolean | null)[],
    }));
    let matchCount = 0;
    for (let i = 0; i < df.rowCount; i++) {
      const leftTs = new Date(String(leftTsCol.values[i])).getTime();
      // Binary search for largest right timestamp <= leftTs
      let lo = 0, hi = state.sortedTimestamps.length - 1, best = -1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (state.sortedTimestamps[mid] <= leftTs) { best = mid; lo = mid + 1; }
        else hi = mid - 1;
      }
      const withinTolerance = best >= 0 && (state.tolerance == null || state.tolerance <= 0 || (leftTs - state.sortedTimestamps[best]) <= state.tolerance);
      for (let j = 0; j < newCols.length; j++) {
        newCols[j].values.push(withinTolerance ? state.rightColumnData[newCols[j].name]?.[best] ?? null : null);
      }
      if (withinTolerance) matchCount++;
    }
    return {
      df: { ...df, columns: [...df.columns, ...newCols] },
      diagnostics: [`Joined ${matchCount}/${df.rowCount} rows with right dataset`],
    };
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },
};

registerTransform(asOfJoin);
export { asOfJoin };
