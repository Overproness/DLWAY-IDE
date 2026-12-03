import type { Transform, DataFrame, TransformResult } from "../../types";
import { registerTransform } from "../../registry";

interface Params {
  columns?: string[];
  threshold: number;
  thresholdType: "fraction" | "count";
  replacementLabel: string;
}
interface State { rareLabels: Record<string, string[]>; replacementLabel: string; }

const rareGrouping: Transform<Params, State> = {
  id: "rare-label-grouping",
  name: "Rare Label Grouping",
  category: "encoding",
  priority: 8,
  description: "Group infrequent categories below a threshold into a single \"Other\" bucket.",
  workerRequired: false,
  trainingOnly: false,
  fitsOnTrainRows: true,
  paramsSchema: {
    properties: {
      columns: { type: "multiselect", label: "Columns (empty = all text and true/false columns)", default: [], columnRole: "input", acceptedColumnTypes: ["string", "boolean"] },
      threshold: { type: "number", label: "Threshold", minimum: 0, default: 0.01 },
      thresholdType: { type: "select", label: "Threshold type", enum: ["fraction", "count"], default: "fraction" },
      replacementLabel: { type: "string", label: "Replacement label", default: "Other" },
    },
    required: ["threshold", "thresholdType"],
  },

  fit(df: DataFrame, params: Params): State {
    const targets = params.columns?.length
      ? df.columns.filter(c => params.columns!.includes(c.name))
      : df.columns.filter(c => c.type === "string" || c.type === "boolean");
    const rareLabels: Record<string, string[]> = {};
    for (const col of targets) {
      const freq = new Map<string, number>();
      for (const v of col.values) if (v != null) freq.set(String(v), (freq.get(String(v)) ?? 0) + 1);
      const total = df.rowCount;
      const rare: string[] = [];
      for (const [k, count] of freq) {
        const isRare = params.thresholdType === "fraction"
          ? count / total < params.threshold
          : count < params.threshold;
        if (isRare) rare.push(k);
      }
      if (rare.length > 0) rareLabels[col.name] = rare;
    }
    return { rareLabels, replacementLabel: params.replacementLabel ?? "Other" };
  },

  transform(df: DataFrame, _params: Params, state: State): TransformResult {
    let grouped = 0;
    const columns = df.columns.map(col => {
      const rare = state.rareLabels[col.name];
      if (!rare) return col;
      const rareSet = new Set(rare);
      const values = col.values.map(v => {
        if (v == null) return v;
        const s = String(v);
        if (rareSet.has(s)) { grouped++; return state.replacementLabel; }
        return v;
      });
      return { ...col, values };
    });
    return {
      df: { ...df, columns },
      diagnostics: [`Grouped ${grouped} rare values → "${state.replacementLabel}"`],
    };
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },

  describeFit(state: State) {
    const total = Object.values(state.rareLabels).reduce((a, b) => a + b.length, 0);
    return `${total} rare labels → "${state.replacementLabel}"`;
  },
};

registerTransform(rareGrouping);
export { rareGrouping };
