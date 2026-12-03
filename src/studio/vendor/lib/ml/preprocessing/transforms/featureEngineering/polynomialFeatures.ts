import type { Transform, DataFrame, TransformResult } from "../../types";
import { registerTransform } from "../../registry";

interface Params { columns?: string[]; degree: 2 | 3; interactionOnly: boolean; maxFeatures: number; }
interface State { featurePairs: string[][]; columnNames: string[]; }

function combinations<T>(arr: T[], k: number): T[][] {
  if (k === 1) return arr.map(x => [x]);
  const result: T[][] = [];
  for (let i = 0; i < arr.length; i++) {
    for (const rest of combinations(arr.slice(i + 1), k - 1)) {
      result.push([arr[i], ...rest]);
    }
  }
  return result;
}

const polynomialFeatures: Transform<Params, State> = {
  id: "polynomial-features",
  name: "Polynomial and Interaction Features",
  category: "featureEngineering",
  priority: 9,
  description: "Generate polynomial and/or interaction features from numeric columns.",
  workerRequired: false,
  trainingOnly: false,
  paramsSchema: {
    properties: {
      columns: { type: "multiselect", label: "Columns (empty = all numeric)", default: [], columnRole: "input", acceptedColumnTypes: ["float64", "int64"] },
      degree: { type: "select", label: "Max degree", enum: [2, 3], default: 2 },
      interactionOnly: { type: "boolean", label: "Interactions only (no self-products)", default: false },
      maxFeatures: { type: "number", label: "Max new features to generate", minimum: 1, default: 200 },
    },
    required: ["degree"],
  },

  fit(df: DataFrame, params: Params): State {
    const cols = params.columns?.length
      ? params.columns
      : df.columns.filter(c => c.type === "float64" || c.type === "int64").map(c => c.name);
    const degree = params.degree ?? 2;
    const maxFeatures = params.maxFeatures ?? 200;

    const featurePairs: string[][] = [];

    // Degree 2 pairs
    const pairs2 = combinations(cols, 2);
    for (const pair of pairs2) featurePairs.push(pair);

    // Degree 2 self-products (squares)
    if (!params.interactionOnly) {
      for (const col of cols) featurePairs.push([col, col]);
    }

    // Degree 3 triples
    if (degree >= 3) {
      const triples = combinations(cols, 3);
      for (const triple of triples) featurePairs.push(triple);
      if (!params.interactionOnly) {
        for (const col of cols) {
          for (const col2 of cols) {
            if (col !== col2) featurePairs.push([col, col, col2]);
          }
          featurePairs.push([col, col, col]);
        }
      }
    }

    const limited = featurePairs.slice(0, maxFeatures);
    return { featurePairs: limited, columnNames: cols };
  },

  transform(df: DataFrame, _params: Params, state: State): TransformResult {
    const newCols = [...df.columns];

    for (const pair of state.featurePairs) {
      const cols = pair.map(name => df.columns.find(c => c.name === name));
      if (cols.some(c => !c)) continue;
      const name = pair.join("_x_");
      const values = Array.from({ length: df.rowCount }, (_, i) => {
        let product = 1;
        for (const col of cols) {
          const v = col!.values[i];
          if (v == null) return null;
          product *= Number(v);
        }
        return product;
      });
      newCols.push({ name, type: "float64", values });
    }

    return {
      df: { ...df, columns: newCols },
      diagnostics: [`Generated ${state.featurePairs.length} polynomial/interaction features`],
    };
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },
};

registerTransform(polynomialFeatures);
export { polynomialFeatures };
