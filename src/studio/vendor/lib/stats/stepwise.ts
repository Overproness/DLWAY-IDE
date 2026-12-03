// Choosing the predictors of a least-squares regression by a search: forward (start with none and add the one that helps most), backward (start with all and drop the one
// that helps least) or both (forward, with a look back after each step). The score is AIC or BIC (smaller is better), or the p-values (enter below `enter`, leave above `leave`).
import { ols } from "./regression";
import type { Matrix } from "./linalg";

export type StepwiseDirection = "forward" | "backward" | "both";
export type StepwiseCriterion = "aic" | "bic" | "p-value";

export interface StepwiseOptions {
  direction?: StepwiseDirection;
  criterion?: StepwiseCriterion;
  /** p-value criterion: a predictor enters at or below this (default 0.05). */
  enter?: number;
  /** p-value criterion: a predictor leaves above this (default 0.1). */
  leave?: number;
  /** Predictors that are kept whatever the search says. */
  keep?: number[];
  /** How good a model on these predictors is (AIC, BIC, adjusted R² and a p-value for each predictor, in the order of the set). Least squares when absent; give one to search with another model. */
  evaluate?: ModelEvaluator;
  /** The score of the model with no predictor at all, for a model that is not least squares. */
  nullModel?: { aic: number; bic: number; adjustedR2: number };
}

export interface ModelScore {
  aic: number;
  bic: number;
  adjustedR2: number;
  /** One for each predictor of the set, in its order. */
  p: number[];
}
export type ModelEvaluator = (set: readonly number[]) => ModelScore | null;

export interface StepwiseStep {
  step: number;
  action: "start" | "add" | "remove";
  /** The predictor added or removed (an index into the columns), -1 for the start. */
  predictor: number;
  name: string;
  /** The chosen set after this step. */
  predictors: number[];
  aic: number;
  bic: number;
  adjustedR2: number;
  /** The p-value of the predictor that moved (the one it had when it left, or when it entered). */
  p: number | null;
}

export interface StepwiseResult {
  predictors: number[];
  steps: StepwiseStep[];
}

function olsScore(x: Matrix, y: readonly number[], set: readonly number[]): ModelScore | null {
  try {
    const f = ols(x.map((row) => set.map((j) => row[j])), y);
    return { aic: f.aic, bic: f.bic, adjustedR2: f.adjustedR2, p: f.pValues.slice(1) };
  } catch {
    return null;
  }
}

/** A constant-only model: its AIC and BIC. */
function nullOls(y: readonly number[]): { aic: number; bic: number; adjustedR2: number } {
  const n = y.length;
  const m = y.reduce((s, v) => s + v, 0) / n;
  const sse = y.reduce((s, v) => s + (v - m) ** 2, 0);
  const ll = (-n / 2) * (Math.log(2 * Math.PI) + Math.log(sse / n) + 1);
  return { aic: 2 * 2 - 2 * ll, bic: Math.log(n) * 2 - 2 * ll, adjustedR2: 0 };
}

export function stepwiseSelect(x: Matrix, y: readonly number[], names: readonly string[], options: StepwiseOptions = {}): StepwiseResult {
  const fitOf = (_x: Matrix, _y: readonly number[], set: readonly number[]): ModelScore | null => (options.evaluate ? options.evaluate(set) : olsScore(x, y, set));
  const nullFit = (_y: readonly number[]): { aic: number; bic: number; adjustedR2: number } => options.nullModel ?? nullOls(y);
  const direction = options.direction ?? "both";
  const criterion = options.criterion ?? "aic";
  const enter = options.enter ?? 0.05;
  const leave = options.leave ?? 0.1;
  const keep = new Set(options.keep ?? []);
  const k = x[0]?.length ?? 0;
  const score = (f: { aic: number; bic: number }): number => (criterion === "bic" ? f.bic : f.aic);
  let current: number[] = direction === "backward" ? Array.from({ length: k }, (_, j) => j) : [...keep];
  const steps: StepwiseStep[] = [];
  const record = (action: StepwiseStep["action"], predictor: number, p: number | null): void => {
    const f = current.length === 0 ? nullFit(y) : (fitOf(x, y, current) ?? nullFit(y));
    steps.push({ step: steps.length, action, predictor, name: predictor < 0 ? "" : names[predictor], predictors: [...current], aic: f.aic, bic: f.bic, adjustedR2: f.adjustedR2, p });
  };
  record("start", -1, null);

  const currentFit = (): { aic: number; bic: number; adjustedR2: number; p: number[] } => {
    if (current.length === 0) return { ...nullFit(y), p: [] };
    const f = fitOf(x, y, current);
    if (!f) throw new Error("Two or more of the predictors move together exactly, so the search cannot start from all of them. Remove one of them.");
    return f;
  };

  /** The predictor whose removal gives the best score, or the weakest by p-value. */
  const bestRemoval = (): { predictor: number; p: number } | null => {
    const base = currentFit();
    let best: { predictor: number; p: number; score: number } | null = null;
    current.forEach((j, pos) => {
      if (keep.has(j)) return;
      if (criterion === "p-value") {
        const p = base.p[pos];
        if (p > leave && (!best || p > best.p)) best = { predictor: j, p, score: p };
        return;
      }
      const without = current.filter((c) => c !== j);
      const f = without.length === 0 ? nullFit(y) : fitOf(x, y, without);
      if (f && score(f) < score(base) - 1e-9 && (!best || score(f) < best.score)) best = { predictor: j, p: base.p[pos], score: score(f) };
    });
    return best ? { predictor: (best as { predictor: number }).predictor, p: (best as { p: number }).p } : null;
  };

  const bestAddition = (): { predictor: number; p: number } | null => {
    const base = current.length === 0 ? { ...nullFit(y), p: [] as number[] } : currentFit();
    let best: { predictor: number; p: number; score: number } | null = null;
    for (let j = 0; j < k; j++) {
      if (current.includes(j)) continue;
      const trial = [...current, j];
      const f = fitOf(x, y, trial);
      if (!f) continue;
      const p = f.p[trial.length - 1];
      if (criterion === "p-value") {
        if (p <= enter && (!best || p < best.score)) best = { predictor: j, p, score: p };
      } else if (score(f) < score(base) - 1e-9 && (!best || score(f) < best.score)) best = { predictor: j, p, score: score(f) };
    }
    return best ? { predictor: (best as { predictor: number }).predictor, p: (best as { p: number }).p } : null;
  };

  for (let guard = 0; guard < 4 * k + 4; guard++) {
    if (direction === "backward") {
      const out = bestRemoval();
      if (!out) break;
      current = current.filter((c) => c !== out.predictor);
      record("remove", out.predictor, out.p);
      continue;
    }
    const add = bestAddition();
    if (add) {
      current = [...current, add.predictor];
      record("add", add.predictor, add.p);
      if (direction === "both") {
        // A look back: the new predictor may make an earlier one useless.
        for (let inner = 0; inner < k; inner++) {
          const out = bestRemoval();
          if (!out || out.predictor === add.predictor) break;
          current = current.filter((c) => c !== out.predictor);
          record("remove", out.predictor, out.p);
        }
      }
      continue;
    }
    break;
  }
  return { predictors: [...current].sort((a, b) => a - b), steps };
}

export interface EliminationResult {
  /** The predictors that are left, in column order. */
  keep: number[];
  /** In the order they were dropped (the first was the least useful). */
  eliminated: number[];
  /** 1 for every predictor kept, 2 for the last one dropped, 3 for the one before … */
  ranking: number[];
}

/** Recursive feature elimination: fit on all the predictors, drop the least important, fit again, until `keepCount` are left. `importance` gives one number per predictor of the set (the size of its standardized coefficient). */
export function recursiveElimination(k: number, importance: (set: readonly number[]) => number[] | null, keepCount: number): EliminationResult {
  let set = Array.from({ length: k }, (_, j) => j);
  const eliminated: number[] = [];
  while (set.length > Math.max(1, keepCount)) {
    const scores = importance(set);
    if (!scores || scores.length !== set.length) break;
    let worst = 0;
    for (let i = 1; i < scores.length; i++) if (scores[i] < scores[worst]) worst = i;
    eliminated.push(set[worst]);
    set = set.filter((_, i) => i !== worst);
  }
  const ranking = new Array<number>(k).fill(1);
  eliminated.forEach((j, i) => (ranking[j] = eliminated.length - i + 1));
  return { keep: set, eliminated, ranking };
}
