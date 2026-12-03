import type { Transform, DataFrame, TransformResult } from "../../types";
import { registerTransform } from "../../registry";

interface Params { columns?: string[]; bins: number; threshold: number; method?: "kl" | "psi"; }
interface State {
  columns: string[];
  bins: number;
  threshold: number;
  /** "kl": KL divergence over equal-width bins (the default, as before). "psi": Population Stability Index over bins that each hold a tenth of the reference rows, and over the shares of each category. */
  method?: "kl" | "psi";
  referenceDist: Record<string, { edges: number[]; frequencies: number[]; /** PSI on a text column: the share of each category in the reference rows. */ categories?: Record<string, number> }>;
}

/** Population Stability Index: Σ (actual share − expected share) · ln(actual share / expected share), with an empty share counted as 0.0001. Under 0.1 is stable, 0.1 to 0.25 a shift, over 0.25 a large one. */
function psi(expected: number[], actual: number[]): number {
  const floor = 1e-4;
  let sum = 0;
  for (let i = 0; i < expected.length; i++) {
    const e = Math.max(expected[i], floor);
    const a = Math.max(actual[i], floor);
    sum += (a - e) * Math.log(a / e);
  }
  return sum;
}

/** Shares of the values in bins whose upper edges are `edges` (the first bin takes everything below, the last everything above). */
function quantileShares(values: (number | string | boolean | null)[], edges: number[]): number[] {
  const counts = new Array<number>(edges.length + 1).fill(0);
  let total = 0;
  for (const v of values) {
    if (typeof v !== "number" || Number.isNaN(v)) continue;
    total++;
    let bin = 0;
    while (bin < edges.length && v > edges[bin]) bin++;
    counts[bin]++;
  }
  return total > 0 ? counts.map((c) => c / total) : counts;
}

function quantileEdges(nums: number[], bins: number): number[] {
  const sorted = [...nums].sort((a, b) => a - b);
  const edges: number[] = [];
  for (let i = 1; i < bins; i++) {
    const pos = (i * (sorted.length - 1)) / bins;
    const lo = Math.floor(pos);
    const edge = sorted[lo] + (sorted[Math.ceil(pos)] - sorted[lo]) * (pos - lo);
    if (edges.length === 0 || edge > edges[edges.length - 1]) edges.push(edge);
  }
  return edges;
}

function buildHistogram(values: (number | string | boolean | null)[], edges: number[]): number[] {
  const counts = new Array<number>(edges.length - 1).fill(0);
  let total = 0;
  for (const v of values) {
    if (v == null || typeof v !== "number") continue;
    total++;
    let bin = 0;
    for (let i = 1; i < edges.length; i++) {
      if (v <= edges[i]) { bin = i - 1; break; }
      bin = edges.length - 2;
    }
    counts[bin]++;
  }
  return total > 0 ? counts.map(c => c / total) : counts;
}

function klDivergence(p: number[], q: number[]): number {
  const eps = 1e-10;
  let kl = 0;
  for (let i = 0; i < p.length; i++) {
    if (p[i] > 0) kl += p[i] * Math.log((p[i] + eps) / (q[i] + eps));
  }
  return kl;
}

const driftDetection: Transform<Params, State> = {
  id: "drift-detection",
  name: "Feature Drift Detection",
  category: "validation",
  priority: 8,
  description: "Detect distribution drift in numeric features using KL divergence against a reference distribution.",
  workerRequired: false,
  trainingOnly: false,
  paramsSchema: {
    properties: {
      columns: { type: "multiselect", label: "Columns (empty = all numeric)", default: [], columnRole: "input", acceptedColumnTypes: ["float64", "int64"] },
      bins: { type: "number", label: "Histogram bins", minimum: 2, default: 20 },
      threshold: { type: "number", label: "Alert threshold (KL divergence 0.1, PSI 0.2)", minimum: 0, default: 0.1 },
      method: { type: "select", label: "Measure", enum: ["kl", "psi"], default: "kl", options: [{ value: "kl", label: "KL divergence (equal-width bins)" }, { value: "psi", label: "Population Stability Index (deciles of the reference; also for text columns)" }] },
    },
  },

  fit(df: DataFrame, params: Params): State {
    const method = params.method === "psi" ? "psi" : "kl";
    const targets = params.columns?.length
      ? params.columns
      : df.columns.filter(c => c.type === "float64" || c.type === "int64").map(c => c.name);

    const bins = params.bins ?? (method === "psi" ? 10 : 20);
    const referenceDist: State["referenceDist"] = {};

    for (const colName of targets) {
      const col = df.columns.find(c => c.name === colName);
      if (!col) continue;
      const nums = col.values.filter((v): v is number => v != null && typeof v === "number");
      if (method === "psi" && nums.length === 0) {
        // A text column: the share of each category.
        const present = col.values.filter((v) => v !== null && v !== undefined && v !== "");
        if (present.length === 0) continue;
        const categories: Record<string, number> = {};
        for (const v of present) categories[String(v)] = (categories[String(v)] ?? 0) + 1 / present.length;
        referenceDist[colName] = { edges: [], frequencies: [], categories };
        continue;
      }
      if (nums.length === 0) continue;
      if (method === "psi") {
        const edges = quantileEdges(nums, bins);
        referenceDist[colName] = { edges, frequencies: quantileShares(col.values, edges) };
        continue;
      }
      let min = Infinity, max = -Infinity;
      for (const v of nums) { if (v < min) min = v; if (v > max) max = v; }
      const range = max - min || 1;
      const edges = Array.from({ length: bins + 1 }, (_, i) => min + (i / bins) * range);
      const frequencies = buildHistogram(col.values, edges);
      referenceDist[colName] = { edges, frequencies };
    }

    return { columns: targets, bins, threshold: params.threshold ?? (method === "psi" ? 0.2 : 0.1), method, referenceDist };
  },

  transform(df: DataFrame, _params: Params, state: State): TransformResult {
    const diagnostics: string[] = [];
    let passed = true;
    const psiMode = state.method === "psi";

    for (const colName of state.columns) {
      const ref = state.referenceDist[colName];
      if (!ref) continue;
      const col = df.columns.find(c => c.name === colName);
      if (!col) continue;
      let measure: number;
      if (psiMode && ref.categories) {
        const present = col.values.filter((v) => v !== null && v !== undefined && v !== "");
        const keys = [...new Set([...Object.keys(ref.categories), ...present.map(String)])];
        const share = new Map<string, number>();
        for (const v of present) share.set(String(v), (share.get(String(v)) ?? 0) + 1 / present.length);
        measure = psi(keys.map((k) => ref.categories![k] ?? 0), keys.map((k) => share.get(k) ?? 0));
      } else if (psiMode) {
        measure = psi(ref.frequencies, quantileShares(col.values, ref.edges));
      } else {
        measure = klDivergence(buildHistogram(col.values, ref.edges), ref.frequencies);
      }
      const name = psiMode ? "PSI" : "KL";
      if (measure > state.threshold) {
        diagnostics.push(`DRIFT: "${colName}" ${name}=${measure.toFixed(4)} > threshold=${state.threshold}`);
        passed = false;
      } else {
        diagnostics.push(`OK: "${colName}" ${name}=${measure.toFixed(4)}`);
      }
    }

    return { df, diagnostics, assertionPassed: passed };
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },
};

registerTransform(driftDetection);
export { driftDetection };
