// Metrics that need a model's SCORES, not just its predicted classes: ROC-AUC, PR-AUC (average precision), log loss and the ROC / PR curves.
// Pure functions over already-decoded probabilities, so they run (and are tested) without TF.js. Conventions follow scikit-learn, and the tests
// compare against values it produced (__tests__/fixtures/scoreMetrics.json): ties in the scores share one threshold, a class with no positives or
// no negatives has no AUC (null, never 0.5), and log loss clips probabilities to [1e-15, 1 - 1e-15].

export interface CurvePoint {
  x: number;
  y: number;
  /** The score a row must reach to be called positive at this point; null for the starting corner. */
  threshold: number | null;
}

export interface ScoreSummary {
  /** The class each curve and the headline AUC are about. */
  positiveClass: string;
  rocAuc: {
    /** The positive class against all the others. */
    value: number | null;
    /** Each class against the rest, averaged equally. For two classes this equals `value`. */
    macro: number | null;
    /** The same average, weighted by how many rows each class has. */
    weighted: number | null;
    perClass: (number | null)[];
  };
  prAuc: { value: number | null; macro: number | null; weighted: number | null; perClass: (number | null)[] };
  /** Null when no row has a usable probability. */
  logLoss: number | null;
  /** One curve per class (the positive class first when there are two), thinned to at most `MAX_CURVE_POINTS`. */
  curves: { class: string; roc: CurvePoint[]; pr: CurvePoint[] }[];
}

/** Points a drawn curve keeps. A curve over thousands of rows looks the same with 200. */
export const MAX_CURVE_POINTS = 200;

const LOG_LOSS_EPSILON = 1e-15;

interface Ranked {
  /** One entry per distinct score, highest first: how many positives and negatives are at that score. */
  scores: number[];
  positives: number[];
  negatives: number[];
  totalPositives: number;
  totalNegatives: number;
}

/** Groups rows by distinct score, highest first. A tie shares one threshold, so it is one step on a curve, never several. */
function rank(scores: readonly number[], positive: readonly boolean[]): Ranked {
  if (scores.length !== positive.length) throw new Error("scoreMetrics: scores and labels differ in length.");
  const order: number[] = [];
  for (let i = 0; i < scores.length; i++) if (Number.isFinite(scores[i])) order.push(i);
  order.sort((a, b) => scores[b] - scores[a]);
  const out: Ranked = { scores: [], positives: [], negatives: [], totalPositives: 0, totalNegatives: 0 };
  for (const i of order) {
    const last = out.scores.length - 1;
    if (last < 0 || out.scores[last] !== scores[i]) {
      out.scores.push(scores[i]);
      out.positives.push(0);
      out.negatives.push(0);
    }
    const at = out.scores.length - 1;
    if (positive[i]) {
      out.positives[at]++;
      out.totalPositives++;
    } else {
      out.negatives[at]++;
      out.totalNegatives++;
    }
  }
  return out;
}

/** Area under the ROC curve: the chance that a random positive row scores above a random negative one, with a tie counting half. Null when one of
 *  the two groups is empty. */
export function rocAuc(scores: readonly number[], positive: readonly boolean[]): number | null {
  const ranked = rank(scores, positive);
  if (ranked.totalPositives === 0 || ranked.totalNegatives === 0) return null;
  let wins = 0;
  // Highest score first, so the negatives not yet seen are the ones scored lower.
  let negativesAbove = 0;
  for (let g = 0; g < ranked.scores.length; g++) {
    const below = ranked.totalNegatives - negativesAbove - ranked.negatives[g];
    wins += ranked.positives[g] * (below + ranked.negatives[g] / 2);
    negativesAbove += ranked.negatives[g];
  }
  return wins / (ranked.totalPositives * ranked.totalNegatives);
}

/** Keeps the first and last point and spreads the rest evenly, so a drawn curve keeps its shape with at most `max` points. */
export function thinCurve<T>(points: readonly T[], max = MAX_CURVE_POINTS): T[] {
  if (points.length <= max) return [...points];
  const out: T[] = [];
  const step = (points.length - 1) / (max - 1);
  for (let k = 0; k < max; k++) out.push(points[Math.round(k * step)]);
  return out;
}

/** The ROC curve: x = false positive rate, y = true positive rate, from (0, 0) to (1, 1), one point per distinct score. Empty when one group is
 *  empty. Pass `Infinity` as `max` to keep every point. */
export function rocCurve(scores: readonly number[], positive: readonly boolean[], max = MAX_CURVE_POINTS): CurvePoint[] {
  const ranked = rank(scores, positive);
  if (ranked.totalPositives === 0 || ranked.totalNegatives === 0) return [];
  const points: CurvePoint[] = [{ x: 0, y: 0, threshold: null }];
  let tp = 0;
  let fp = 0;
  for (let g = 0; g < ranked.scores.length; g++) {
    tp += ranked.positives[g];
    fp += ranked.negatives[g];
    points.push({ x: fp / ranked.totalNegatives, y: tp / ranked.totalPositives, threshold: ranked.scores[g] });
  }
  return thinCurve(points, max);
}

/** The precision-recall curve: x = recall, y = precision, from (0, 1) with recall rising to 1, one point per distinct score. Empty when there are
 *  no positives. */
export function prCurve(scores: readonly number[], positive: readonly boolean[], max = MAX_CURVE_POINTS): CurvePoint[] {
  const ranked = rank(scores, positive);
  if (ranked.totalPositives === 0) return [];
  const points: CurvePoint[] = [{ x: 0, y: 1, threshold: null }];
  let tp = 0;
  let fp = 0;
  for (let g = 0; g < ranked.scores.length; g++) {
    tp += ranked.positives[g];
    fp += ranked.negatives[g];
    points.push({ x: tp / ranked.totalPositives, y: tp / (tp + fp), threshold: ranked.scores[g] });
  }
  return thinCurve(points, max);
}

/** Average precision, scikit-learn's "PR-AUC": precision at each distinct score weighted by the rise in recall. Null when there are no positives. */
export function averagePrecision(scores: readonly number[], positive: readonly boolean[]): number | null {
  const curve = prCurve(scores, positive, Number.POSITIVE_INFINITY);
  if (curve.length === 0) return null;
  let total = 0;
  for (let i = 1; i < curve.length; i++) total += (curve[i].x - curve[i - 1].x) * curve[i].y;
  return total;
}

/** Mean negative log of the probability given to each row's true class. Probabilities are clipped to [1e-15, 1 - 1e-15] so a confident wrong
 *  answer costs a lot (about 34.5) rather than infinity. `probabilities[i]` has one entry per class. Null when there are no rows. */
export function logLoss(probabilities: readonly (readonly number[])[], actual: readonly number[]): number | null {
  if (probabilities.length !== actual.length) throw new Error("logLoss: probabilities and labels differ in length.");
  let sum = 0;
  let count = 0;
  for (let i = 0; i < actual.length; i++) {
    const p = probabilities[i]?.[actual[i]];
    if (p === undefined || !Number.isFinite(p)) continue;
    sum -= Math.log(Math.min(1 - LOG_LOSS_EPSILON, Math.max(LOG_LOSS_EPSILON, p)));
    count++;
  }
  return count === 0 ? null : sum / count;
}

/** The class a two-class problem is about by default: the rarer one (Churn = Yes), or the later one when they are equally common. */
export function defaultPositiveClass(actual: readonly number[], classCount: number): number {
  const counts = new Array<number>(classCount).fill(0);
  for (const a of actual) if (a >= 0 && a < classCount) counts[a]++;
  let best = classCount - 1;
  for (let c = classCount - 1; c >= 0; c--) if (counts[c] < counts[best]) best = c;
  return best;
}

/** Every score-based metric for a classifier. `probabilities[i]` is row i's probability for each class (in `classNames` order) and `actual[i]` its
 *  true class index. `positive` is the class the headline numbers are about (the rarer one for two classes, the first otherwise). */
export function scoreSummary(probabilities: readonly (readonly number[])[], actual: readonly number[], classNames: readonly string[], positive?: number): ScoreSummary {
  const k = classNames.length;
  const rows = actual.length;
  const positiveIndex = positive ?? (k === 2 ? defaultPositiveClass(actual, k) : 0);
  const support = new Array<number>(k).fill(0);
  for (const a of actual) if (a >= 0 && a < k) support[a]++;

  const scoresOf = (c: number): number[] => Array.from({ length: rows }, (_, i) => probabilities[i]?.[c] ?? Number.NaN);
  const isClass = (c: number): boolean[] => actual.map((a) => a === c);

  const perClassRoc = classNames.map((_, c) => rocAuc(scoresOf(c), isClass(c)));
  const perClassPr = classNames.map((_, c) => averagePrecision(scoresOf(c), isClass(c)));
  const average = (values: (number | null)[], weighted: boolean): number | null => {
    let sum = 0;
    let weight = 0;
    values.forEach((v, c) => {
      if (v === null) return;
      const w = weighted ? support[c] : 1;
      sum += v * w;
      weight += w;
    });
    return weight === 0 ? null : sum / weight;
  };

  // Two classes: one curve, for the positive class. More: one per class, each against the rest.
  const curveClasses = k === 2 ? [positiveIndex] : classNames.map((_, c) => c);
  return {
    positiveClass: classNames[positiveIndex],
    rocAuc: { value: perClassRoc[positiveIndex], macro: average(perClassRoc, false), weighted: average(perClassRoc, true), perClass: perClassRoc },
    prAuc: { value: perClassPr[positiveIndex], macro: average(perClassPr, false), weighted: average(perClassPr, true), perClass: perClassPr },
    logLoss: logLoss(probabilities, actual),
    curves: curveClasses.map((c) => ({ class: classNames[c], roc: rocCurve(scoresOf(c), isClass(c)), pr: prCurve(scoresOf(c), isClass(c)) })),
  };
}
