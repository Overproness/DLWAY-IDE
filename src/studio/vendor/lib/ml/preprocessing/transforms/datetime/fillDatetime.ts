import type { Transform, DataFrame, TransformResult } from "../../types";
import { registerTransform } from "../../registry";

interface Params { columns?: string[]; direction: "forward" | "backward"; }
interface State { direction: string; }

const fillDatetime: Transform<Params, State> = {
  id: "fill-datetime",
  name: "Datetime Forward/Backward Fill",
  category: "datetime",
  priority: 9,
  description: "Fill null datetime cells by propagating the nearest non-null value forward or backward.",
  workerRequired: false,
  trainingOnly: false,
  paramsSchema: {
    properties: {
      columns: { type: "multiselect", label: "Columns (empty = all datetime)", default: [], columnRole: "input", acceptedColumnTypes: ["datetime", "string"] },
      direction: { type: "select", label: "Fill direction", enum: ["forward", "backward"], default: "forward" },
    },
    required: ["direction"],
  },

  fit(_df: DataFrame, params: Params): State {
    return { direction: params.direction ?? "forward" };
  },

  transform(df: DataFrame, params: Params, state: State): TransformResult {
    const targets = params.columns?.length
      ? new Set(params.columns)
      : new Set(df.columns.filter(c => c.type === "datetime").map(c => c.name));
    let filled = 0;
    const columns = df.columns.map(col => {
      if (!targets.has(col.name)) return col;
      const values = col.values.slice() as (number | string | boolean | null)[];
      if (state.direction === "forward") {
        let last: number | string | boolean | null = null;
        for (let i = 0; i < values.length; i++) {
          if (values[i] != null) { last = values[i]; }
          else if (last != null) { values[i] = last; filled++; }
        }
      } else {
        let last: number | string | boolean | null = null;
        for (let i = values.length - 1; i >= 0; i--) {
          if (values[i] != null) { last = values[i]; }
          else if (last != null) { values[i] = last; filled++; }
        }
      }
      return { ...col, values };
    });
    return { df: { ...df, columns }, diagnostics: [`Filled ${filled} null datetime cells (${state.direction})`] };
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },
};

registerTransform(fillDatetime);
export { fillDatetime };
