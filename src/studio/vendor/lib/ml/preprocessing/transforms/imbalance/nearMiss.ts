import type { Transform, DataFrame, TransformResult } from "../../types";
import { registerTransform } from "../../registry";

interface Params { version: 1 | 2 | 3; n: number; }
interface State { keptMajorityIndices: number[]; majorityClass: string | number; }

function l2Dist(a: number[], b: number[]): number {
  let d = 0;
  for (let i = 0; i < a.length; i++) d += (a[i] - b[i]) ** 2;
  return d;
}

const nearMiss: Transform<Params, State> = {
  id: "near-miss",
  name: "NearMiss Under-Sampling",
  category: "imbalance",
  priority: 6,
  description: "Select majority-class samples based on distance to minority class (NearMiss v1/v2/v3).",
  workerRequired: true,
  trainingOnly: true,
  resamplesRows: true,
  paramsSchema: {
    properties: {
      version: { type: "select", label: "NearMiss variant", enum: [1, 2, 3], default: 1 },
      n: { type: "number", label: "N nearest neighbors to consider", minimum: 1, default: 3 },
    },
    required: ["version"],
  },

  fit(df: DataFrame, params: Params): State {
    const targetColName = (params as unknown as Record<string, unknown>)["_targetColumn"] as string | undefined;
    if (!targetColName) return { keptMajorityIndices: [], majorityClass: "" };

    const targetCol = df.columns.find(c => c.name === targetColName);
    if (!targetCol) return { keptMajorityIndices: [], majorityClass: "" };

    const classCounts = new Map<string | number, number>();
    for (const v of targetCol.values) {
      if (v == null) continue;
      classCounts.set(v as string | number, (classCounts.get(v as string | number) ?? 0) + 1);
    }

    let majClass: string | number = "";
    let majCount = 0;
    let minClass: string | number = "";
    let minCount = Infinity;
    for (const [cls, cnt] of classCounts) {
      if (cnt > majCount) { majCount = cnt; majClass = cls; }
      if (cnt < minCount) { minCount = cnt; minClass = cls; }
    }

    const numCols = df.columns.filter(c => c.type === "float64" || c.type === "int64");
    const getFeats = (i: number) => numCols.map(c => Number(c.values[i] ?? 0));

    const majIndices: number[] = [];
    const minIndices: number[] = [];
    for (let i = 0; i < df.rowCount; i++) {
      if (targetCol.values[i] === majClass) majIndices.push(i);
      else if (targetCol.values[i] === minClass) minIndices.push(i);
    }

    const n = params.n ?? 3;
    const version = params.version ?? 1;

    // Compute per-majority-sample scores based on NearMiss variant
    let scored: { idx: number; score: number }[];

    if (version === 1) {
      // Keep majority samples closest (smallest avg dist) to n nearest minority samples
      scored = majIndices.map(mi => {
        const fm = getFeats(mi);
        const dists = minIndices.map(ni => l2Dist(fm, getFeats(ni))).sort((a, b) => a - b).slice(0, n);
        return { idx: mi, score: dists.reduce((a, b) => a + b, 0) / dists.length };
      });
      scored.sort((a, b) => a.score - b.score);
    } else if (version === 2) {
      // Keep majority samples with smallest average distance to n farthest minority samples
      scored = majIndices.map(mi => {
        const fm = getFeats(mi);
        const dists = minIndices.map(ni => l2Dist(fm, getFeats(ni))).sort((a, b) => b - a).slice(0, n);
        return { idx: mi, score: dists.reduce((a, b) => a + b, 0) / dists.length };
      });
      scored.sort((a, b) => a.score - b.score);
    } else {
      // v3: for each minority sample, pick n majority samples closest to it
      const kept = new Set<number>();
      for (const mni of minIndices) {
        const fm = getFeats(mni);
        const dists = majIndices.map(mi => ({ mi, d: l2Dist(fm, getFeats(mi)) }));
        dists.sort((a, b) => a.d - b.d);
        dists.slice(0, n).forEach(({ mi }) => kept.add(mi));
      }
      return { keptMajorityIndices: Array.from(kept), majorityClass: majClass };
    }

    // Keep top minCount majority samples by score (balanced 1:1)
    const topK = scored.slice(0, minCount);
    return { keptMajorityIndices: topK.map(s => s.idx), majorityClass: majClass };
  },

  transform(df: DataFrame, _params: Params, state: State): TransformResult {
    if (!state.keptMajorityIndices.length) return { df, diagnostics: ["NearMiss: no-op at inference"] };

    const targetColName = (_params as unknown as Record<string, unknown>)["_targetColumn"] as string | undefined;
    const targetCol = targetColName ? df.columns.find(c => c.name === targetColName) : null;
    const keptSet = new Set(state.keptMajorityIndices);
    const keepIndices: number[] = [];

    for (let i = 0; i < df.rowCount; i++) {
      if (!targetCol || targetCol.values[i] !== state.majorityClass || keptSet.has(i)) {
        keepIndices.push(i);
      }
    }

    const newCols = df.columns.map(col => ({ ...col, values: keepIndices.map(i => col.values[i]) }));
    return {
      df: { ...df, columns: newCols, rowCount: keepIndices.length },
      diagnostics: [`NearMiss: kept ${state.keptMajorityIndices.length} majority samples, removed ${df.rowCount - keepIndices.length}`],
    };
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },
};

registerTransform(nearMiss);
export { nearMiss };
