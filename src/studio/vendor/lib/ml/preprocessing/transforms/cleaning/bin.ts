import type { Transform, DataFrame, TransformResult } from "../../types";
import { registerTransform } from "../../registry";
import { binLabelFor, defaultBinStart, edgeLabel, type BinLabelStyle } from "../../../../formula/binning";
import { toPlainNumber } from "../../../../formula/values";
import { supervisedCuts, type SupervisedMethod } from "../../supervisedBinning";

type LabelStyle = "numbered" | BinLabelStyle;

interface Params {
  /** "size": bins of a width you choose (0–5, 6–11, ...). "equiwidth" and "equidepth": a number of bins. */
  method: "equiwidth" | "equidepth" | "size" | "supervised";
  bins: number;
  /** Method "supervised": the column whose classes the cut points are chosen against. */
  targetColumn?: string;
  /** Method "supervised": how the cut points are chosen. */
  supervisedMethod?: SupervisedMethod;
  /** Method "supervised": the most bins a column may get. */
  maxBins?: number;
  /** The width of each bin, for method "size". */
  binSize?: number;
  /** Where the first bin begins, for method "size". Empty: 0, or just below the smallest value when there are negatives. */
  start?: number | null;
  columns?: string[];
  labels?: string[];
  returnType: "integer" | "label";
  /** Equal-count bins only. "together" (the default) keeps equal values in one bin, so the bins can differ in size; "split" deals the rows out by rank so every bin holds the same number, and equal values may land in different bins. */
  ties?: "together" | "split";
  /** How a label reads. Missing (a recipe saved before this existed) is "numbered": bin_0, bin_1, ... */
  labelStyle?: LabelStyle;
  /** "new" writes the bins to a new column and keeps the original; missing or "replace" overwrites the column, as before. */
  outputMode?: "replace" | "new";
}
interface State {
  edges: Record<string, number[]>;
  /** The real edges of an equal-width or equal-count bin, with the column's smallest and largest value at the ends. */
  realEdges: Record<string, number[]>;
  sized: Record<string, { size: number; start: number }>;
  labels: string[];
  returnType: string;
  labelStyle: LabelStyle;
  outputMode: "replace" | "new";
  binCount: number;
}

/** The value `p` of the way through some numbers in order, read through `at(i)`: the i-th smallest (counting from 0) of `count` numbers. */
export function percentileAt(at: (index: number) => number, count: number, p: number): number {
  const idx = p * (count - 1);
  const lo = Math.floor(idx), hi = Math.ceil(idx);
  return lo === hi ? at(lo) : at(lo) + (at(hi) - at(lo)) * (idx - lo);
}

/** Where the first bin of a size begins: the given start, or 0 (just below the smallest value when there are negatives). */
export function sizedStart(min: number, size: number, given: unknown): number {
  const start = given === null || given === undefined || given === "" ? null : Number(given);
  return start !== null && Number.isFinite(start) ? start : defaultBinStart(min, size);
}

/** The number of the bin of a size a value falls in, counting from the one that starts at `start`. Rounded to ten places first, so 2.9999999999999996 is 3. */
export const sizedBinNumber = (value: number, size: number, start: number): number => Math.floor(Number(((value - start) / size).toFixed(10)));

/** The edges of `bins` bins of equal width between the smallest and largest value (the ends are those values). */
export function equalWidthEdges(min: number, max: number, bins: number): number[] {
  const step = (max - min) / bins;
  const edges: number[] = [];
  for (let i = 0; i <= bins; i++) edges.push(min + i * step);
  return edges;
}

/** The edges of `bins` bins that hold about the same number of rows, read from the sorted values through `at`. Tied values give edges nudged apart. */
export function equalCountEdges(at: (index: number) => number, count: number, bins: number): number[] {
  const edges: number[] = [];
  for (let i = 0; i <= bins; i++) edges.push(percentileAt(at, count, i / bins));
  for (let i = 1; i < edges.length; i++) {
    if (edges[i] <= edges[i - 1]) edges[i] = edges[i - 1] + Number.EPSILON;
  }
  return edges;
}

/** Equal-count bins that split ties: each non-empty value gets the bin of its place in the sorted order (equal values in the order the rows came), so every bin holds the same number of rows give or take one. */
export function equalCountRankBins(values: readonly (number | null)[], bins: number): (number | null)[] {
  const order: number[] = [];
  values.forEach((v, i) => {
    if (v !== null) order.push(i);
  });
  order.sort((a, b) => (values[a] as number) - (values[b] as number) || a - b);
  const out: (number | null)[] = values.map(() => null);
  order.forEach((row, rank) => {
    out[row] = Math.min(bins - 1, Math.floor((rank * bins) / order.length));
  });
  return out;
}

/** The edges a value is looked up in: the first and last stand for everything below and above. */
export const openEdges = (real: number[]): number[] => [-Infinity, ...real.slice(1, -1), Infinity];

/** Which bin a value falls in: the last whose lower edge is at or below it. */
export function binarySearchBin(edges: number[], value: number): number {
  let lo = 0, hi = edges.length - 2;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (edges[mid] <= value) lo = mid; else hi = mid - 1;
  }
  return lo;
}

/** The name of the column the bins are written to. */
export const binnedName = (column: string): string => `${column} (bins)`;

const bin: Transform<Params, State> = {
  id: "bin",
  name: "Bin numbers into groups",
  category: "cleaning",
  priority: 9,
  description: "Group numbers into bins: of a size you choose (0–5, 6–11, 12–17), into a number of equal-width or equal-count bins, or with cut points chosen against a target column so each bin is as pure in its classes as it can be.",
  workerRequired: false,
  trainingOnly: false,
  paramsSchema: {
    properties: {
      method: {
        type: "select",
        label: "How to bin",
        enum: ["size", "equiwidth", "equidepth", "supervised"],
        options: [
          { value: "size", label: "By size", hint: "Each bin is the same width, such as 6: 0–5, 6–11, 12–17" },
          { value: "equiwidth", label: "By number of bins, equal width", hint: "Splits the range from the smallest to the largest value evenly" },
          { value: "equidepth", label: "By number of bins, equal count", hint: "Each bin holds about the same number of rows" },
          { value: "supervised", label: "Against a target column", hint: "Cut points chosen so each bin is as pure in the target's classes as possible (MDLP, ChiMerge or CAIM)" },
        ],
        default: "size",
      },
      binSize: { type: "number", label: "Bin size", description: "How wide each bin is. 6 gives 0–5, 6–11, 12–17.", default: 10, visibleWhen: { field: "method", in: ["size"] } },
      start: { type: "number", label: "First bin starts at", description: "Leave empty to start at 0, or just below the smallest value when there are negatives.", visibleWhen: { field: "method", in: ["size"] }, advanced: true },
      bins: { type: "number", label: "Number of bins", minimum: 2, maximum: 100, default: 5, visibleWhen: { field: "method", in: ["equiwidth", "equidepth"] } },
      targetColumn: { type: "columns", label: "Target column (the classes to separate)", columnRole: "input", minColumns: 0, maxColumns: 1, visibleWhen: { field: "method", in: ["supervised"] } },
      supervisedMethod: {
        type: "select",
        label: "How to choose the cut points",
        enum: ["mdlp", "chimerge", "caim"],
        options: [{ value: "mdlp", label: "MDLP (entropy)", hint: "Split where the information gain is largest; stop when it no longer pays for itself" }, { value: "chimerge", label: "Chi-merge", hint: "Merge neighbouring values with alike class mixes until they differ significantly" }, { value: "caim", label: "CAIM", hint: "Add the cut that most improves how well the bins predict the class" }],
        default: "mdlp",
        visibleWhen: { field: "method", in: ["supervised"] },
      },
      ties: {
        type: "select",
        label: "Equal values",
        enum: ["together", "split"],
        options: [{ value: "together", label: "Keep together", hint: "The same value always lands in the same bin, so the bins can be uneven (the default)" }, { value: "split", label: "Split across bins", hint: "Rows are dealt out by their place in the order so every bin holds the same number, even if equal values end up in different bins" }],
        default: "together",
        visibleWhen: { field: "method", in: ["equidepth"] },
        advanced: true,
      },
      maxBins: { type: "number", label: "Most bins for a column", minimum: 2, maximum: 100, default: 10, visibleWhen: { field: "method", in: ["supervised"] } },
      columns: { type: "multiselect", label: "Columns to bin", description: "Numbers written as text (\"1,200\") are binned too. With none picked, every number column is.", default: [], columnRole: "input", acceptedColumnTypes: ["float64", "int64", "string"] },
      returnType: {
        type: "select",
        label: "Result",
        enum: ["label", "integer"],
        options: [
          { value: "label", label: "A label for each bin", hint: "Text such as 6–11" },
          { value: "integer", label: "The bin number", hint: "0 for the first bin, 1 for the next, ..." },
        ],
        default: "label",
      },
      labelStyle: {
        type: "select",
        label: "Label",
        enum: ["range", "to", "start", "numbered"],
        options: [
          { value: "range", label: "6–11", hint: "Whole numbers. Falls back to 6 to <12 for decimals" },
          { value: "to", label: "6 to <12", hint: "Works for any numbers" },
          { value: "start", label: "6", hint: "Only where the bin starts" },
          { value: "numbered", label: "bin_0, bin_1, ...", hint: "Plain numbered names" },
        ],
        default: "range",
        visibleWhen: { field: "returnType", in: ["label"] },
      },
      outputMode: {
        type: "select",
        label: "Write the result",
        enum: ["new", "replace"],
        options: [
          { value: "new", label: "To a new column", hint: "Keeps the original. Named like tenure (bins)" },
          { value: "replace", label: "Over the original column", hint: "The number is replaced by its bin" },
        ],
        default: "new",
      },
    },
    required: ["method"],
  },

  validateParams(params: Params): string | null {
    if (!params.method || params.method === "size") {
      if (!(Number(params.binSize) > 0)) return "Enter how wide each bin is, a number above 0.";
      return null;
    }
    if (params.method === "supervised") return params.targetColumn ? null : "Pick the target column the cut points are chosen against.";
    if (!(Number(params.bins) >= 2)) return "Enter at least 2 bins.";
    return null;
  },

  fit(df: DataFrame, params: Params): State {
    const supervised = params.method === "supervised";
    const targetColumn = supervised ? df.columns.find(c => c.name === params.targetColumn) : undefined;
    if (supervised && !targetColumn) throw new Error("Pick the target column the cut points are chosen against.");
    const targets = (params.columns?.length
      ? df.columns.filter(c => params.columns!.includes(c.name))
      : df.columns.filter(c => c.type === "float64" || c.type === "int64")).filter(c => !supervised || c.name !== params.targetColumn);
    const edgesMap: Record<string, number[]> = {};
    let mostBins = 0;
    const realEdges: Record<string, number[]> = {};
    const sized: Record<string, { size: number; start: number }> = {};
    for (const col of targets) {
      // Numbers written as text ("1,200", " 7 ") count as numbers, as everywhere in formulas; true/false and other text do not.
      const nums = col.values.map((v) => toPlainNumber(v)).filter((v): v is number => v !== null);
      if (nums.length === 0) continue;
      const sorted = [...nums].sort((a, b) => a - b);
      if (supervised) {
        const cuts = supervisedCuts(col.values.map((v) => toPlainNumber(v)), targetColumn!.values as (string | number | boolean | null)[], params.supervisedMethod ?? "mdlp", { maxBins: params.maxBins });
        const edges = [sorted[0], ...cuts, sorted[sorted.length - 1]];
        realEdges[col.name] = edges;
        edgesMap[col.name] = openEdges(edges);
        mostBins = Math.max(mostBins, cuts.length + 1);
        continue;
      }
      if (params.method === "size") {
        const size = Number(params.binSize);
        if (!(size > 0)) continue;
        sized[col.name] = { size, start: sizedStart(sorted[0], size, params.start) };
        continue;
      }
      const edges = params.method === "equiwidth" ? equalWidthEdges(sorted[0], sorted[sorted.length - 1], params.bins) : equalCountEdges((i) => sorted[i], sorted.length, params.bins);
      realEdges[col.name] = [...edges];
      edgesMap[col.name] = openEdges(edges);
    }
    const binCount = params.method === "size" ? 0 : supervised ? mostBins : params.bins;
    const defaultLabels = params.labels?.length === binCount
      ? params.labels
      : Array.from({ length: binCount }, (_, i) => `bin_${i}`);
    return {
      edges: edgesMap,
      realEdges,
      sized,
      labels: defaultLabels,
      returnType: params.returnType,
      labelStyle: params.labelStyle ?? "numbered",
      outputMode: params.outputMode ?? "replace",
      binCount,
    };
  },

  transform(df: DataFrame, params: Params, state: State): TransformResult {
    const asLabel = state.returnType === "label";
    const customLabels = !!params.labels?.length && params.labels.length === state.binCount;
    const splitTies = params.method === "equidepth" && params.ties === "split";
    const dealt = new Map<string, (number | null)[]>();
    if (splitTies) for (const col of df.columns) if (state.edges[col.name]) dealt.set(col.name, equalCountRankBins(col.values.map((v) => toPlainNumber(v)), state.binCount));
    const binOne = (name: string, cell: unknown, row: number): string | number | null => {
      const v = toPlainNumber(cell);
      if (v === null) return null;
      const sizing = state.sized[name];
      if (sizing) {
        if (!asLabel) return sizedBinNumber(v, sizing.size, sizing.start);
        const style: BinLabelStyle = state.labelStyle === "numbered" ? "auto" : state.labelStyle;
        return binLabelFor(v, sizing.size, sizing.start, style);
      }
      const edges = state.edges[name];
      const idx = dealt.get(name)?.[row] ?? binarySearchBin(edges, v);
      if (!asLabel) return idx;
      if (customLabels || state.labelStyle === "numbered") return state.labels[idx] ?? `bin_${idx}`;
      const real = state.realEdges[name];
      return edgeLabel(real[idx], real[idx + 1], state.labelStyle, idx === real.length - 2);
    };

    const names = new Set([...Object.keys(state.edges), ...Object.keys(state.sized)]);
    const outType = asLabel ? ("string" as const) : ("int64" as const);
    const created: { name: string; type: typeof outType; values: (string | number | null)[] }[] = [];
    const columns = df.columns.map(col => {
      if (!names.has(col.name)) return col;
      const values = col.values.map((v, row) => binOne(col.name, v, row));
      if (state.outputMode === "new") {
        created.push({ name: binnedName(col.name), type: outType, values });
        return col;
      }
      return { ...col, type: outType, values };
    });
    const createdNames = new Set(created.map(c => c.name));
    const kept = columns.filter(c => !createdNames.has(c.name));
    const out = { ...df, columns: [...kept, ...created] };
    const count = names.size;
    const how = params.method === "size" ? `bins of ${params.binSize}` : params.method === "supervised" ? `up to ${state.binCount} bins chosen against ${params.targetColumn}` : `${state.binCount} bins`;
    return { df: out, diagnostics: [`Binned ${count} column${count === 1 ? "" : "s"} into ${how}${state.outputMode === "new" ? `, written to ${created.map(c => c.name).join(", ")}` : ""}`] };
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },
};

registerTransform(bin);
export { bin };
