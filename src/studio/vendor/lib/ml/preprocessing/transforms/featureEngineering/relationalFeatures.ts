import type {
  Transform,
  DataFrame,
  TransformResult,
  SerializedDataFrame,
} from "../../types";
import { deserializeDataFrame } from "../../types";
import { registerTransform } from "../../registry";

type AggFn = "count" | "sum" | "mean" | "min" | "max" | "nunique";

interface AggSpec {
  sourceDatasetSnapshot: SerializedDataFrame;
  sourceJoinKey: string;
  sourceColumn: string;
  aggFn: AggFn;
  newColumnName: string;
}

interface Params {
  joinKey: string;
  aggregations: AggSpec[];
}
interface State {
  lookups: Record<string, Record<string, number | null>>;
  joinKey: string;
}

function aggregate(
  values: (number | string | boolean | null)[],
  fn: AggFn,
): number {
  const nums = values.filter(
    (v): v is number => typeof v === "number" && !isNaN(v),
  );
  if (fn === "count") return values.filter((v) => v != null).length;
  if (fn === "nunique") return new Set(values.filter((v) => v != null)).size;
  if (nums.length === 0) return 0;
  if (fn === "sum") return nums.reduce((a, b) => a + b, 0);
  if (fn === "mean") return nums.reduce((a, b) => a + b, 0) / nums.length;
  if (fn === "min") return Math.min(...nums);
  if (fn === "max") return Math.max(...nums);
  return 0;
}

const relationalFeatures: Transform<Params, State> = {
  id: "relational-features",
  name: "Relational Aggregation Features",
  category: "featureEngineering",
  priority: 8,
  description:
    "Join secondary datasets and aggregate features (count, sum, mean, min, max, nunique) by a key.",
  workerRequired: false,
  trainingOnly: false,
  paramsSchema: {
    properties: {
      joinKey: {
        type: "columns",
        label: "Primary join key column",
        required: true,
        columnRole: "input",
        minColumns: 1,
        maxColumns: 1,
      },
      aggregations: {
        type: "string",
        label: "Aggregation specs (JSON)",
        required: true,
      },
    },
    required: ["joinKey", "aggregations"],
  },

  validateParams(params) {
    if (!params.joinKey) return "Choose the matching key in this table.";
    if (!Array.isArray(params.aggregations) || !params.aggregations.length)
      return "Add at least one calculation.";
    for (const spec of params.aggregations) {
      if (!spec.sourceDatasetSnapshot)
        return "Load a complete reference table for each calculation.";
      if (!spec.sourceJoinKey || !spec.sourceColumn || !spec.newColumnName)
        return "Choose both reference fields and name every output column.";
      if (
        !["count", "sum", "mean", "min", "max", "nunique"].includes(spec.aggFn)
      )
        return "Choose a calculation for every output.";
    }
    return null;
  },

  fit(_df: DataFrame, params: Params): State {
    const lookups: State["lookups"] = {};

    for (const spec of params.aggregations ?? []) {
      const rightDf = deserializeDataFrame(spec.sourceDatasetSnapshot);
      const keyCol = rightDf.columns.find((c) => c.name === spec.sourceJoinKey);
      const valCol = rightDf.columns.find((c) => c.name === spec.sourceColumn);
      if (!keyCol || !valCol) continue;

      // Group values by key
      const groups = new Map<string, (number | string | boolean | null)[]>();
      for (let i = 0; i < rightDf.rowCount; i++) {
        const k = String(keyCol.values[i] ?? "");
        if (!groups.has(k)) groups.set(k, []);
        groups.get(k)!.push(valCol.values[i]);
      }

      const lookup: Record<string, number | null> = {};
      for (const [key, vals] of groups) {
        lookup[key] = aggregate(vals, spec.aggFn);
      }
      lookups[spec.newColumnName] = lookup;
    }

    return { lookups, joinKey: params.joinKey };
  },

  transform(df: DataFrame, params: Params, state: State): TransformResult {
    const keyCol = df.columns.find((c) => c.name === state.joinKey);
    if (!keyCol)
      return {
        df,
        diagnostics: [`Join key column "${state.joinKey}" not found`],
      };

    const newCols = [...df.columns];
    const diagnostics: string[] = [];
    let nullCount = 0;

    for (const [colName, lookup] of Object.entries(state.lookups)) {
      const values = keyCol.values.map((k) => {
        const key = String(k ?? "");
        const v = lookup[key];
        if (v == null) nullCount++;
        return v ?? null;
      });
      newCols.push({ name: colName, type: "float64", values });
    }

    diagnostics.push(
      `Added ${Object.keys(state.lookups).length} relational feature(s)`,
    );
    if (nullCount > 0)
      diagnostics.push(`${nullCount} join key(s) had no match → null`);

    return { df: { ...df, columns: newCols }, diagnostics };
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },
};

registerTransform(relationalFeatures);
export { relationalFeatures };
