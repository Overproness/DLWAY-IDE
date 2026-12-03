import type { Transform, DataFrame, TransformResult } from "../../types";
import { registerTransform } from "../../registry";

export type ImputeStrategy = "mean" | "median" | "mode";
export interface ImputeStatisticParams {
  strategy?: ImputeStrategy;
  columns?: string[];
  columnStrategies?: Record<string, ImputeStrategy>;
}
interface State {
  fillValues: Record<string, number | string | boolean>;
  strategy: string;
}

/** Welford's numerically stable running mean algorithm. */
function computeMean(vals: number[]): number {
  let mean = 0,
    count = 0;
  for (const v of vals) {
    count++;
    mean += (v - mean) / count;
  }
  return mean;
}

function computeMedian(vals: number[]): number {
  const sorted = [...vals].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid];
}

function computeMode(
  vals: (number | string | boolean)[],
): number | string | boolean {
  const freq = new Map<number | string | boolean, number>();
  for (const v of vals) freq.set(v, (freq.get(v) ?? 0) + 1);
  let best: number | string | boolean = vals[0];
  let bestCount = 0;
  for (const [k, c] of freq)
    if (c > bestCount) {
      best = k;
      bestCount = c;
    }
  return best;
}

const imputeStatistic: Transform<ImputeStatisticParams, State> = {
  id: "impute-statistic",
  name: "Missing Value Imputation (Statistic)",
  category: "cleaning",
  priority: 10,
  description:
    "Fill null values with mean/median (numeric columns) or mode, the equivalent of sklearn's SimpleImputer(strategy='most_frequent'), on numeric or categorical columns, computed from training data.",
  workerRequired: false,
  trainingOnly: false,
  fitsOnTrainRows: true,
  paramsSchema: {
    properties: {
      strategy: {
        type: "select",
        label: "Strategy",
        enum: ["mean", "median", "mode"],
        default: "mean",
        description:
          "Mean/median require numeric columns. Mode (most frequent) also works on categorical (text) columns.",
      },
      columns: {
        type: "multiselect",
        label: "Columns to impute (empty = all eligible columns)",
        default: [],
        columnRole: "input",
        // Mean/median can only ever target numeric columns, but mode/"most frequent" is the
        // standard strategy for categorical columns (sklearn's SimpleImputer(strategy=
        // "most_frequent")) — restricting this to numeric types made mode-imputing a string
        // column (Sex, Embarked, Cabin, …) impossible: it wasn't even selectable here. fit()
        // below still narrows by the chosen strategy, so picking "mean" doesn't silently try to
        // average a string column.
        acceptedColumnTypes: ["float64", "int64", "string", "boolean"],
      },
      columnStrategies: {
        type: "columnPairs",
        label: "Method for each column",
        columnRole: "input",
        description:
          "Choose the mean, median or most common value separately for each column. Only the columns listed here are filled.",
        options: [
          { value: "mean", label: "Mean (average)" },
          { value: "median", label: "Median (middle value)" },
          { value: "mode", label: "Most common value" },
        ],
      },
    },
    required: [],
  },

  validateParams(params) {
    if (params.columnStrategies !== undefined) {
      if (
        !params.columnStrategies ||
        typeof params.columnStrategies !== "object" ||
        Array.isArray(params.columnStrategies)
      )
        return "Choose a method for each selected column.";
      const values = Object.values(params.columnStrategies);
      if (!values.length)
        return "Select at least one column and choose its fill method.";
      if (values.some((v) => !["mean", "median", "mode"].includes(v)))
        return "Choose mean, median or most common for each selected column.";
    } else if (!["mean", "median", "mode"].includes(params.strategy ?? ""))
      return "Choose a fill method.";
    return null;
  },

  fit(df: DataFrame, params: ImputeStatisticParams): State {
    const isEligible = (type: string, strategy: ImputeStrategy | undefined) =>
      strategy === "mode"
        ? type === "float64" ||
          type === "int64" ||
          type === "string" ||
          type === "boolean"
        : type === "float64" || type === "int64";
    const perColumn = params.columnStrategies;
    const targets =
      perColumn !== undefined
        ? df.columns.filter((c) => Object.hasOwn(perColumn, c.name))
        : params.columns?.length
          ? df.columns.filter(
              (c) =>
                params.columns!.includes(c.name) &&
                isEligible(c.type, params.strategy),
            )
          : df.columns.filter((c) => isEligible(c.type, params.strategy));
    const fillValues: State["fillValues"] = {};
    for (const col of targets) {
      const strategy = perColumn?.[col.name] ?? params.strategy;
      if (!isEligible(col.type, strategy))
        throw new Error(
          `“${col.name}” needs a compatible method. Mean and median require numbers; most common also works with text and true/false.`,
        );
      if (strategy === "mode") {
        const nonNull = col.values.filter((v) => v != null) as (
          | number
          | string
          | boolean
        )[];
        if (nonNull.length > 0) fillValues[col.name] = computeMode(nonNull);
      } else {
        const nums = col.values.filter(
          (v): v is number => v != null && typeof v === "number",
        );
        if (nums.length === 0) continue;
        fillValues[col.name] =
          strategy === "mean" ? computeMean(nums) : computeMedian(nums);
      }
    }
    if (perColumn)
      for (const name of Object.keys(perColumn))
        if (!df.columns.some((c) => c.name === name))
          throw new Error(
            `Column “${name}” is no longer in the input. Choose another column.`,
          );
    return {
      fillValues,
      strategy: perColumn ? "per-column methods" : params.strategy!,
    };
  },

  transform(
    df: DataFrame,
    _params: ImputeStatisticParams,
    state: State,
  ): TransformResult {
    let filledTotal = 0;
    const columns = df.columns.map((col) => {
      const fillVal = state.fillValues[col.name];
      if (fillVal == null) return col;
      let count = 0;
      const values = col.values.map((v) => {
        if (v == null) {
          count++;
          return fillVal;
        }
        return v;
      });
      filledTotal += count;
      return { ...col, values };
    });
    return {
      df: { ...df, columns },
      diagnostics: [`Filled ${filledTotal} null values with ${state.strategy}`],
    };
  },

  fitTransform(df: DataFrame, params: ImputeStatisticParams) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },

  describeFit(state: State) {
    const entries = Object.entries(state.fillValues);
    return `${state.strategy}: ${entries
      .slice(0, 3)
      .map(([k, v]) => `${k}=${typeof v === "number" ? v.toFixed(3) : v}`)
      .join(", ")}${entries.length > 3 ? "…" : ""}`;
  },
};

registerTransform(imputeStatistic);
export { imputeStatistic };
