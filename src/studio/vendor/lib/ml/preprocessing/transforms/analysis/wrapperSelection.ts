// Wrapper feature selection for Select Features: a regression model sits inside the search, so columns are judged together rather than one at a time. Recursive feature elimination
// fits all the columns and drops the one with the smallest standardized coefficient, again and again; forward selection adds the column that lowers the AIC most, backward elimination drops
// the one whose removal lowers it most. The model is least squares for a number target and logistic regression for a target with two classes.
import { logistic, ols } from "../../../../stats/regression";
import { recursiveElimination, stepwiseSelect, type ModelScore } from "../../../../stats/stepwise";

export type WrapperMethod = "rfe" | "forward" | "backward";

export interface WrapperRow {
  column: string;
  /** RFE: 1 for a kept column, 2 for the last dropped … Forward and backward: the p-value in the final model (empty for a column that is out). */
  score: number | null;
  note: string;
  drop: boolean;
}

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

export function wrapperSelect(args: { names: string[]; columns: (number | null)[][]; target: unknown[]; method: WrapperMethod; keepTop: number }): { rows: WrapperRow[]; task: "regression" | "classification"; model: string } {
  const { names, columns, target, method } = args;
  const k = names.length;
  if (k === 0) return { rows: [], task: "regression", model: "" };
  const rowsUsed: number[] = [];
  for (let i = 0; i < target.length; i++) {
    const t = target[i];
    if (t === null || t === undefined || t === "" || (typeof t === "number" && Number.isNaN(t))) continue;
    if (columns.every((c) => finite(c[i]))) rowsUsed.push(i);
  }
  if (rowsUsed.length < k + 5) throw new Error(`The search needs more complete rows (${rowsUsed.length}) than columns (${k}) plus a few.`);
  const labels = rowsUsed.map((i) => target[i]);
  const numeric = labels.every(finite) && new Set(labels).size > 10;
  let y: number[];
  let task: "regression" | "classification";
  if (numeric) {
    y = labels as number[];
    task = "regression";
  } else {
    const classes = [...new Set(labels.map(String))].sort();
    if (classes.length !== 2) throw new Error(`A search that fits a model needs a number to predict or a target with two classes; "${String(classes.length)}" classes were found.`);
    y = labels.map((l) => (String(l) === classes[1] ? 1 : 0));
    task = "classification";
  }
  const x = rowsUsed.map((i) => columns.map((c) => c[i] as number));
  const n = y.length;

  const evaluate = (set: readonly number[]): ModelScore | null => {
    try {
      const sub = x.map((row) => set.map((j) => row[j]));
      if (task === "regression") {
        const f = ols(sub, y);
        return { aic: f.aic, bic: f.bic, adjustedR2: f.adjustedR2, p: f.pValues.slice(1) };
      }
      const f = logistic(sub, y);
      return { aic: f.aic, bic: Math.log(n) * (set.length + 1) - 2 * f.logLikelihood, adjustedR2: f.pseudoR2, p: f.pValues.slice(1) };
    } catch {
      return null;
    }
  };
  const importance = (set: readonly number[]): number[] | null => {
    try {
      const sub = x.map((row) => set.map((j) => row[j]));
      return (task === "regression" ? ols(sub, y).tStats : logistic(sub, y).zStats).slice(1).map((v) => Math.abs(v));
    } catch {
      return null;
    }
  };
  const model = task === "regression" ? "least-squares regression" : "logistic regression";

  if (method === "rfe") {
    const keepCount = args.keepTop > 0 ? Math.min(args.keepTop, k) : Math.ceil(k / 2);
    const r = recursiveElimination(k, importance, keepCount);
    return {
      task,
      model,
      rows: names.map((column, j) => {
        const at = r.eliminated.indexOf(j);
        return { column, score: r.ranking[j], note: at < 0 ? "kept" : `dropped at step ${at + 1} of ${r.eliminated.length}`, drop: at >= 0 };
      }),
    };
  }
  let nullModel: { aic: number; bic: number; adjustedR2: number } | undefined;
  if (task === "classification") {
    const rate = y.reduce((s, v) => s + v, 0) / n;
    const ll = rate <= 0 || rate >= 1 ? 0 : n * (rate * Math.log(rate) + (1 - rate) * Math.log(1 - rate));
    nullModel = { aic: 2 - 2 * ll, bic: Math.log(n) - 2 * ll, adjustedR2: 0 };
  }
  const found = stepwiseSelect(x, y, names, { direction: method, criterion: "aic", evaluate, nullModel });
  const final = found.predictors.length > 0 ? evaluate(found.predictors) : null;
  return {
    task,
    model,
    rows: names.map((column, j) => {
      const kept = found.predictors.indexOf(j);
      const stepOf = found.steps.find((s) => s.predictor === j);
      const note = kept >= 0 ? (method === "forward" ? `entered at step ${stepOf?.step ?? 0}` : "kept") : method === "backward" ? `removed at step ${stepOf?.step ?? 0}` : "never entered";
      return { column, score: kept >= 0 ? (final?.p[kept] ?? null) : null, note, drop: kept < 0 };
    }),
  };
}
