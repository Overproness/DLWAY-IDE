// Select Features: which columns are worth giving a model. The filters KNIME (Low Variance Filter, Correlation Filter, Missing Value Column Filter, Feature Selection) and Alteryx (Select, Filter by Importance)
// offer: low variance, high correlation, missing ratio, and a score of each column against the target — ANOVA F, chi-squared, mutual information — keeping the best k or those that pass a cut-off. Fitted on the train
// rows when the table has been split, so the choice does not look at the validation and test rows.

import type { Column, DataFrame, Transform, TransformResult } from "../../types";
import { registerTransform } from "../../registry";
import { anovaOneWay, chiSquareIndependence } from "../../../../stats/tests";
import { fRightTail } from "../../../../stats/distributions";
import { pearson, variance } from "../../../../stats/descriptive";
import { wrapperSelect, type WrapperMethod } from "./wrapperSelection";

type Params = Record<string, unknown>;

interface Score {
  column: string;
  /** The number the method ranks by: variance, |r| with the closest kept column, missing share, F, chi-squared or mutual information (in nats). */
  score: number | null;
  /** The p-value, for the tests that have one. */
  p?: number;
  /** Why the column goes (or stays). */
  note?: string;
  drop: boolean;
}

interface State {
  method: string;
  drop: string[];
  scores: Score[];
}

const METHODS = ["variance", "correlation", "missing", "anova", "chi2", "mutual-info", "rfe", "forward", "backward"] as const;
type Method = (typeof METHODS)[number];

const names = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x !== "") : typeof v === "string" && v !== "" ? [v] : []);
const text = (v: unknown, fallback = ""): string => (typeof v === "string" ? v : v === undefined || v === null ? fallback : String(v));
const numberOr = (v: unknown, fallback: number): number => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : fallback);

const isNumeric = (c: Column): boolean => c.type === "float64" || c.type === "int64";
const missing = (v: unknown): boolean => v === null || v === undefined || v === "" || (typeof v === "number" && Number.isNaN(v));

/** Equal-count bins (up to `bins`) for a number column: each value's bin number, or -1 when it is missing. Ties stay together. */
function binNumbers(values: readonly unknown[], bins: number): number[] {
  const present = values.map((v) => (typeof v === "number" && !Number.isNaN(v) ? v : null));
  const sorted = present.filter((v): v is number => v !== null).sort((a, b) => a - b);
  if (sorted.length === 0) return values.map(() => -1);
  const edges: number[] = [];
  for (let i = 1; i < bins; i++) {
    const edge = sorted[Math.min(sorted.length - 1, Math.floor((i * sorted.length) / bins))];
    if (edges.length === 0 || edge > edges[edges.length - 1]) edges.push(edge);
  }
  return present.map((v) => (v === null ? -1 : edges.filter((e) => v >= e).length));
}

/** A column as labels: a number column in equal-count bins, anything else by its value; a missing cell is its own label. */
function labelsOf(col: Column, bins = 10): string[] {
  if (isNumeric(col)) {
    const b = binNumbers(col.values, bins);
    return b.map((x) => (x < 0 ? "(missing)" : `b${x}`));
  }
  return col.values.map((v) => (missing(v) ? "(missing)" : String(v)));
}

function contingency(feature: string[], target: string[], rows: number[]): { table: number[][]; total: number } {
  const fKeys = [...new Set(rows.map((i) => feature[i]))];
  const tKeys = [...new Set(rows.map((i) => target[i]))];
  const table = fKeys.map(() => tKeys.map(() => 0));
  const fAt = new Map(fKeys.map((k, i) => [k, i]));
  const tAt = new Map(tKeys.map((k, i) => [k, i]));
  for (const i of rows) table[fAt.get(feature[i])!][tAt.get(target[i])!]++;
  return { table, total: rows.length };
}

/** Mutual information in nats between two label columns. */
export function mutualInformation(feature: readonly string[], target: readonly string[]): number {
  const n = feature.length;
  if (n === 0) return 0;
  const joint = new Map<string, number>();
  const fCount = new Map<string, number>();
  const tCount = new Map<string, number>();
  for (let i = 0; i < n; i++) {
    const key = `${feature[i]}\u0001${target[i]}`;
    joint.set(key, (joint.get(key) ?? 0) + 1);
    fCount.set(feature[i], (fCount.get(feature[i]) ?? 0) + 1);
    tCount.set(target[i], (tCount.get(target[i]) ?? 0) + 1);
  }
  let mi = 0;
  for (const [key, c] of joint) {
    const [f, t] = key.split("\u0001");
    mi += (c / n) * Math.log((c * n) / (fCount.get(f)! * tCount.get(t)!));
  }
  return Math.max(0, mi);
}

function featuresOf(df: DataFrame, params: Params, targetName: string): Column[] {
  const picked = names(params.columns);
  return df.columns.filter((c) => c.name !== targetName && (picked.length === 0 || picked.includes(c.name)));
}

/** A column that is a number with many different values: the target is then a number to predict, not classes. */
const isRegressionTarget = (col: Column): boolean => isNumeric(col) && new Set(col.values.filter((v) => !missing(v))).size > 10;

function score(df: DataFrame, params: Params): State {
  const method = text(params.method, "variance") as Method;
  if (!METHODS.includes(method)) throw new Error(`Unknown method "${method}".`);
  const targetName = text(params.target) || text(params._targetColumn);
  const target = targetName ? df.columns.find((c) => c.name === targetName) : undefined;
  if ((method === "anova" || method === "chi2" || method === "mutual-info" || method === "rfe" || method === "forward" || method === "backward") && !target) throw new Error("Pick the target column: the column the model will predict.");
  const features = featuresOf(df, params, targetName);
  const keepTop = Math.max(0, Math.trunc(numberOr(params.keepTop, 0)));
  const threshold = params.threshold === undefined || params.threshold === null || params.threshold === "" ? null : numberOr(params.threshold, Number.NaN);
  const scores: Score[] = [];

  if (method === "variance") {
    const limit = threshold ?? 0;
    for (const c of features) {
      if (!isNumeric(c)) continue;
      const xs = c.values.filter((v): v is number => typeof v === "number" && !Number.isNaN(v));
      const v = xs.length > 0 ? variance(xs, true) : null;
      scores.push({ column: c.name, score: v, drop: v === null || v <= limit, note: v === null ? "no numbers" : undefined });
    }
  } else if (method === "missing") {
    const limit = threshold ?? 0.5;
    for (const c of features) {
      const share = df.rowCount === 0 ? 0 : c.values.filter(missing).length / df.rowCount;
      scores.push({ column: c.name, score: share, drop: share > limit });
    }
  } else if (method === "rfe" || method === "forward" || method === "backward") {
    const numericFeatures = features.filter(isNumeric);
    for (const c of features) if (!isNumeric(c)) scores.push({ column: c.name, score: null, drop: false, note: "not a number: the search fits a regression, so it stays" });
    const found = wrapperSelect({
      names: numericFeatures.map((c) => c.name),
      columns: numericFeatures.map((c) => c.values.map((v) => (typeof v === "number" && !Number.isNaN(v) ? v : null))),
      target: target!.values,
      method: method as WrapperMethod,
      keepTop,
    });
    for (const r of found.rows) scores.push({ column: r.column, score: r.score, drop: r.drop, note: `${r.note} (${found.model})` });
  } else if (method === "correlation") {
    const limit = threshold ?? 0.9;
    const numeric = features.filter(isNumeric);
    const targetValues = target && isNumeric(target) ? target.values.map((v) => (typeof v === "number" ? v : null)) : null;
    const abs = (a: Column, b: (number | null)[]): number => {
      const xs: number[] = [];
      const ys: number[] = [];
      a.values.forEach((v, i) => {
        const w = b[i];
        if (typeof v === "number" && !Number.isNaN(v) && w !== null && w !== undefined) {
          xs.push(v);
          ys.push(w);
        }
      });
      const r = pearson({ x: xs, y: ys });
      return Number.isNaN(r) ? 0 : Math.abs(r);
    };
    const kept: Column[] = [];
    const dropped = new Map<string, { against: string; r: number }>();
    for (const c of numeric) {
      let worst: { other: Column; r: number } | null = null;
      for (const other of kept) {
        const r = abs(c, other.values.map((v) => (typeof v === "number" ? v : null)));
        if (r >= limit && (worst === null || r > worst.r)) worst = { other, r };
      }
      if (!worst) {
        kept.push(c);
        continue;
      }
      // Of two columns that say the same, the one that says less about the target goes (a tie: the later column).
      if (targetValues && abs(worst.other, targetValues) < abs(c, targetValues) - 1e-9) {
        kept.splice(kept.indexOf(worst.other), 1);
        kept.push(c);
        dropped.set(worst.other.name, { against: c.name, r: worst.r });
      } else dropped.set(c.name, { against: worst.other.name, r: worst.r });
    }
    for (const c of numeric) {
      const d = dropped.get(c.name);
      scores.push({ column: c.name, score: d?.r ?? null, drop: d !== undefined, note: d ? `|r| = ${d.r.toFixed(3)} with "${d.against}"` : undefined });
    }
  } else {
    // Scores against the target.
    const rows = df.columns[0] ? Array.from({ length: df.rowCount }, (_, i) => i).filter((i) => !missing(target!.values[i])) : [];
    const regression = isRegressionTarget(target!);
    const targetLabels = labelsOf(target!, 10);
    for (const c of features) {
      let s: number | null = null;
      let p: number | undefined;
      let note: string | undefined;
      if (method === "anova") {
        if (!isNumeric(c)) {
          scores.push({ column: c.name, score: null, drop: false, note: "not a number: the F test is for number columns, so it stays" });
          continue;
        }
        if (regression) {
          const xs: number[] = [];
          const ys: number[] = [];
          for (const i of rows) {
            const x = c.values[i];
            const y = target!.values[i];
            if (typeof x === "number" && !Number.isNaN(x) && typeof y === "number") {
              xs.push(x);
              ys.push(y);
            }
          }
          const r = xs.length > 2 ? pearson({ x: xs, y: ys }) : Number.NaN;
          if (!Number.isNaN(r) && Math.abs(r) < 1) {
            s = (r * r * (xs.length - 2)) / (1 - r * r);
            p = fRightTail(s, 1, xs.length - 2);
          } else if (Math.abs(r) === 1) {
            s = Number.POSITIVE_INFINITY;
            p = 0;
          }
        } else {
          const groups = new Map<string, number[]>();
          for (const i of rows) {
            const x = c.values[i];
            if (typeof x !== "number" || Number.isNaN(x)) continue;
            const g = targetLabels[i];
            groups.set(g, [...(groups.get(g) ?? []), x]);
          }
          const list = [...groups].map(([name, values]) => ({ name, values }));
          if (list.length >= 2 && list.reduce((n, g) => n + g.values.length, 0) > list.length) {
            const a = anovaOneWay(list);
            s = a.f;
            p = a.p;
          }
        }
      } else {
        const feature = labelsOf(c, 10);
        const useRows = rows;
        if (method === "chi2") {
          const { table } = contingency(feature, targetLabels, useRows);
          if (table.length >= 2 && table[0].length >= 2) {
            const r = chiSquareIndependence(table);
            s = r.chiSquare;
            p = r.p;
          }
        } else {
          s = mutualInformation(useRows.map((i) => feature[i]), useRows.map((i) => targetLabels[i]));
        }
      }
      if (s === null) note = "could not be scored";
      scores.push({ column: c.name, score: s, p, note, drop: false });
    }
    const ranked = scores.filter((x) => x.score !== null).sort((a, b) => (b.score as number) - (a.score as number));
    if (keepTop > 0) {
      const keep = new Set(ranked.slice(0, keepTop).map((x) => x.column));
      for (const x of scores) if (x.score !== null) x.drop = !keep.has(x.column);
    } else if (method === "mutual-info") {
      const limit = threshold ?? 0;
      for (const x of scores) if (x.score !== null) x.drop = (x.score as number) <= limit;
    } else {
      const alpha = threshold ?? 0.05;
      for (const x of scores) if (x.score !== null) x.drop = (x.p ?? 1) > alpha;
    }
    for (const x of scores) if (x.score === null && x.note === "could not be scored") x.drop = false;
  }
  return { method, drop: scores.filter((s) => s.drop).map((s) => s.column), scores };
}

const describe = (state: State): string[] => {
  const label = (s: Score): string => `${s.column}: ${s.score === null ? "–" : Number.isFinite(s.score) ? (Math.abs(s.score) >= 1000 || (s.score !== 0 && Math.abs(s.score) < 0.001) ? s.score.toExponential(3) : s.score.toFixed(4)) : "∞"}${s.p !== undefined ? ` (p = ${s.p < 0.0001 ? s.p.toExponential(2) : s.p.toFixed(4)})` : ""}${s.note ? ` — ${s.note}` : ""}${s.drop ? " ✗" : ""}`;
  const ordered = state.method === "anova" || state.method === "chi2" || state.method === "mutual-info" ? [...state.scores].sort((a, b) => (b.score ?? -1) - (a.score ?? -1)) : state.scores;
  return ordered.map(label);
};

const selectFeatures: Transform<Params, State> = {
  id: "select-features",
  name: "Select Features",
  category: "featureEngineering",
  priority: 9,
  description: "Keep the columns worth giving a model: drop the ones that hardly vary, repeat another column, are mostly empty, or say little about the target (ANOVA F, chi-squared, mutual information).",
  workerRequired: false,
  trainingOnly: false,
  fitsOnTrainRows: true,
  paramsSchema: {
    properties: {
      method: {
        type: "select",
        label: "How to choose",
        enum: [...METHODS],
        default: "variance",
        options: [
          { value: "variance", label: "Low variance", hint: "Drop number columns whose variance is at or below the limit" },
          { value: "correlation", label: "High correlation", hint: "Of two number columns that move together, drop one" },
          { value: "missing", label: "Mostly empty", hint: "Drop columns with more empty cells than the limit" },
          { value: "anova", label: "ANOVA F against the target", hint: "How much the target's classes differ in a number column (or F-regression for a number target)" },
          { value: "chi2", label: "Chi-squared against the target", hint: "How far a column and the target are from independent (number columns in ten equal-count bins)" },
          { value: "mutual-info", label: "Mutual information with the target", hint: "How much knowing the column tells about the target (number columns in ten equal-count bins)" },
          { value: "rfe", label: "Recursive elimination (a model inside)", hint: "Fit a regression, drop the column with the smallest standardized coefficient, fit again, until the number to keep is left" },
          { value: "forward", label: "Forward selection (a model inside)", hint: "Start with none and add the column that lowers the AIC most, while one does" },
          { value: "backward", label: "Backward elimination (a model inside)", hint: "Start with all and drop the column whose removal lowers the AIC most, while one does" },
        ],
      },
      columns: { type: "multiselect", label: "Columns to judge (empty = all but the target)", default: [], columnRole: "input" },
      target: { type: "columns", label: "Target column", columnRole: "input", minColumns: 0, maxColumns: 1, visibleWhen: { field: "method", in: ["correlation", "anova", "chi2", "mutual-info", "rfe", "forward", "backward"] } },
      threshold: { type: "number", label: "Limit (variance 0, correlation 0.9, empty share 0.5, p-value 0.05, information 0)", description: "Leave empty for the usual limit of the method." },
      keepTop: { type: "number", label: "Keep only the best this many (0 = use the limit; recursive elimination: half of the columns)", default: 0, minimum: 0, visibleWhen: { field: "method", in: ["anova", "chi2", "mutual-info", "rfe"] } },
      action: { type: "select", label: "Then", enum: ["remove", "report"], default: "remove", options: [{ value: "remove", label: "Remove the columns that fail" }, { value: "report", label: "Only report the scores" }] },
    },
    required: ["method"],
  },
  validateParams: (p) => {
    const method = text(p.method, "variance");
    if (!METHODS.includes(method as Method)) return "Pick how to choose the columns.";
    if (["anova", "chi2", "mutual-info", "rfe", "forward", "backward"].includes(method) && !text(p.target) && !text(p._targetColumn)) return "Pick the target column.";
    return null;
  },

  fit(df, params): State {
    return score(df, params);
  },
  transform(df, params, state): TransformResult {
    const remove = text(params.action, "remove") === "remove";
    const drop = new Set(remove ? state.drop : []);
    const out = df.columns.filter((c) => !drop.has(c.name));
    const diagnostics = [`${state.scores.length} columns judged, ${state.drop.length} ${remove ? "removed" : "would go"}${state.drop.length ? `: ${state.drop.join(", ")}` : ""}`, ...describe(state)];
    return { df: { ...df, columns: out }, diagnostics };
  },
  fitTransform(df, params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },
  describeFit: (state) => `${state.drop.length} of ${state.scores.length} columns dropped by ${state.method}`,
};

registerTransform(selectFeatures);
export { selectFeatures };
