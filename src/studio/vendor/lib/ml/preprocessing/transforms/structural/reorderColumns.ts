import type { Transform, DataFrame, TransformResult } from "../../types";
import { registerTransform } from "../../registry";

interface Params { orderedColumns: string[]; }
type State = object;

const reorderColumns: Transform<Params, State> = {
  id: "reorder-columns",
  name: "Reorder Columns",
  category: "structural",
  priority: 6,
  description: "Reorder columns, any column not listed is appended at the end in its original order.",
  workerRequired: false,
  trainingOnly: false,
  paramsSchema: {
    properties: {
      orderedColumns: { type: "orderedColumns", label: "Column order", default: [], columnRole: "input", description: "Drag a column, or use the arrows. Columns not listed keep their place after the ones that are." },
    },
  },

  fit(): State {
    return {};
  },

  transform(df: DataFrame, params: Params): TransformResult {
    const order = params.orderedColumns ?? [];
    const byName = new Map(df.columns.map((c) => [c.name, c]));
    const ordered = order.map((n) => byName.get(n)).filter((c): c is DataFrame["columns"][number] => c != null);
    const orderedNames = new Set(order);
    const rest = df.columns.filter((c) => !orderedNames.has(c.name));
    return { df: { ...df, columns: [...ordered, ...rest] }, diagnostics: [`Reordered ${ordered.length} column(s)`] };
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },
};

registerTransform(reorderColumns);
export { reorderColumns };
