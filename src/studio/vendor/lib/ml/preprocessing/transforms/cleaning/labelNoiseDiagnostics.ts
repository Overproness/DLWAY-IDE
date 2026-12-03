import type { Transform, DataFrame, TransformResult } from "../../types";
import { registerTransform } from "../../registry";

interface Params {
  labelColumn: string;
  probabilityColumns: string[];  // one column per class with predicted probabilities
}
interface State { thresholds: Record<string, number>; classes: string[]; }

const labelNoiseDiagnostics: Transform<Params, State> = {
  id: "label-noise-diagnostics",
  name: "Label Noise Diagnostics",
  category: "cleaning",
  priority: 8,
  description: "Flag potentially mislabeled rows using confident learning (requires cross-val probabilities).",
  workerRequired: false,
  trainingOnly: true,
  paramsSchema: {
    properties: {
      labelColumn: { type: "columns", label: "True label column", required: true, columnRole: "target", minColumns: 1, maxColumns: 1 },
      probabilityColumns: { type: "multiselect", label: "Predicted probability columns (one per class)", required: true, default: [], columnRole: "input", acceptedColumnTypes: ["float64", "int64"], minColumns: 1 },
    },
    required: ["labelColumn", "probabilityColumns"],
  },

  fit(df: DataFrame, params: Params): State {
    const labelCol = df.columns.find(c => c.name === params.labelColumn);
    if (!labelCol) return { thresholds: {}, classes: [] };
    const classes = [...new Set(labelCol.values.filter(v => v != null).map(String))].sort();
    const thresholds: Record<string, number> = {};
    for (let ci = 0; ci < classes.length; ci++) {
      const cls = classes[ci];
      const probCol = df.columns.find(c => c.name === params.probabilityColumns[ci]);
      if (!probCol) continue;
      // t_k = mean of P(class=k | x) for rows where true_label = k
      const probs: number[] = [];
      for (let i = 0; i < df.rowCount; i++) {
        if (String(labelCol.values[i]) === cls) {
          const p = Number(probCol.values[i]);
          if (!isNaN(p)) probs.push(p);
        }
      }
      thresholds[cls] = probs.length > 0 ? probs.reduce((a, b) => a + b, 0) / probs.length : 0.5;
    }
    return { thresholds, classes };
  },

  transform(df: DataFrame, params: Params, state: State): TransformResult {
    if (state.classes.length === 0) return { df, diagnostics: ["No classes found, skipped"] };
    const labelCol = df.columns.find(c => c.name === params.labelColumn);
    if (!labelCol) return { df, diagnostics: [`Label column "${params.labelColumn}" not found`] };
    const qualityScores: (number | null)[] = [];
    const isIssue: (boolean | null)[] = [];
    let issueCount = 0;
    for (let i = 0; i < df.rowCount; i++) {
      const trueClass = String(labelCol.values[i] ?? "");
      const ci = state.classes.indexOf(trueClass);
      if (ci < 0) { qualityScores.push(null); isIssue.push(null); continue; }
      const probCol = df.columns.find(c => c.name === params.probabilityColumns[ci]);
      const p = probCol ? Number(probCol.values[i]) : null;
      const threshold = state.thresholds[trueClass] ?? 0.5;
      const quality = p != null ? Math.min(1, p / Math.max(threshold, 1e-6)) : null;
      qualityScores.push(quality);
      const issue = quality != null && quality < 1.0 && p! < threshold;
      if (issue) issueCount++;
      isIssue.push(issue);
    }
    return {
      df: {
        ...df,
        columns: [
          ...df.columns,
          { name: "label_quality_score", type: "float64", values: qualityScores },
          { name: "is_label_issue", type: "boolean", values: isIssue },
        ],
      },
      diagnostics: [`Found ${issueCount} potential label issues out of ${df.rowCount} rows`],
    };
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },
};

registerTransform(labelNoiseDiagnostics);
export { labelNoiseDiagnostics };
