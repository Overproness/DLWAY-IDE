import type { Transform, DataFrame, TransformResult } from "../../types";
import { registerTransform } from "../../registry";

interface Params {
  direction: "forward" | "backward" | "both";
  columns?: string[];
  limit?: number;  // max consecutive nulls to fill; undefined = no limit
}
interface State { direction: string; columns?: string[]; limit?: number; }

function fillDirection(
  values: (number | string | boolean | null)[],
  forward: boolean,
  limit?: number,
): (number | string | boolean | null)[] {
  const out = [...values];
  const len = out.length;
  let lastVal: (number | string | boolean | null) = null;
  let consecutiveCount = 0;
  const indices = forward ? Array.from({ length: len }, (_, i) => i) : Array.from({ length: len }, (_, i) => len - 1 - i);
  for (const i of indices) {
    if (out[i] != null) { lastVal = out[i]; consecutiveCount = 0; }
    else if (lastVal != null && (limit == null || consecutiveCount < limit)) {
      out[i] = lastVal;
      consecutiveCount++;
    } else { consecutiveCount++; }
  }
  return out;
}

const fillForwardBackward: Transform<Params, State> = {
  id: "fill-forward-backward",
  name: "Forward and Backward Fill",
  category: "cleaning",
  priority: 9,
  description: "Propagate last known values to fill null entries in time-series columns.",
  workerRequired: false,
  trainingOnly: false,
  paramsSchema: {
    properties: {
      direction: { type: "select", label: "Direction", enum: ["forward", "backward", "both"], default: "forward" },
      columns: { type: "multiselect", label: "Columns (empty = all)", default: [], columnRole: "input" },
      limit: { type: "number", label: "Max consecutive fills (0 = unlimited)", minimum: 0, default: 0 },
    },
    required: ["direction"],
  },

  fit(_df: DataFrame, params: Params): State {
    return { direction: params.direction, columns: params.columns, limit: params.limit || undefined };
  },

  transform(df: DataFrame, _params: Params, state: State): TransformResult {
    const targets = state.columns?.length ? new Set(state.columns) : null;
    let filledTotal = 0;
    const columns = df.columns.map(col => {
      if (targets && !targets.has(col.name)) return col;
      let values = col.values as (number | string | boolean | null)[];
      const before = values.filter(v => v == null).length;
      if (state.direction === "forward" || state.direction === "both") values = fillDirection(values, true, state.limit);
      if (state.direction === "backward" || state.direction === "both") values = fillDirection(values, false, state.limit);
      filledTotal += before - values.filter(v => v == null).length;
      return { ...col, values };
    });
    return { df: { ...df, columns }, diagnostics: [`Filled ${filledTotal} values via ${state.direction} fill`] };
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },
};

registerTransform(fillForwardBackward);
export { fillForwardBackward };
