// More ways to judge a model than accuracy: Cohen's kappa and Matthews' coefficient from a confusion matrix, specificity, the gains and lift of a ranking (and the KS statistic), calibration and the Brier score,
// MAPE for numbers, and the threshold that is best for F1, for Youden's J or for a cost matrix. Pure functions over actuals and scores; the references are scikit-learn's (cohen_kappa_score, matthews_corrcoef,
// brier_score_loss, calibration_curve, mean_absolute_percentage_error, roc_curve) and SciPy's ks_2samp.

/** Cohen's kappa from `confusion[actual][predicted]`: agreement beyond what chance would give (1 perfect, 0 chance). */
export function cohenKappa(confusion: readonly (readonly number[])[]): number | null {
  const k = confusion.length;
  const total = confusion.reduce((s, row) => s + row.reduce((a, b) => a + b, 0), 0);
  if (total === 0) return null;
  const observed = confusion.reduce((s, row, i) => s + row[i], 0) / total;
  let chance = 0;
  for (let i = 0; i < k; i++) {
    const rowSum = confusion[i].reduce((a, b) => a + b, 0);
    const colSum = confusion.reduce((s, row) => s + row[i], 0);
    chance += (rowSum * colSum) / (total * total);
  }
  return chance === 1 ? null : (observed - chance) / (1 - chance);
}

/** Matthews correlation coefficient for any number of classes (scikit-learn's matthews_corrcoef). */
export function matthews(confusion: readonly (readonly number[])[]): number | null {
  const k = confusion.length;
  const total = confusion.reduce((s, row) => s + row.reduce((a, b) => a + b, 0), 0);
  const correct = confusion.reduce((s, row, i) => s + row[i], 0);
  const actual = confusion.map((row) => row.reduce((a, b) => a + b, 0));
  const predicted = Array.from({ length: k }, (_, j) => confusion.reduce((s, row) => s + row[j], 0));
  const cov = correct * total - actual.reduce((s, a, i) => s + a * predicted[i], 0);
  const varA = total * total - actual.reduce((s, a) => s + a * a, 0);
  const varP = total * total - predicted.reduce((s, a) => s + a * a, 0);
  return varA * varP === 0 ? null : cov / Math.sqrt(varA * varP);
}

/** Specificity (true negative rate) of each class against the rest, from `confusion[actual][predicted]`. */
export function specificityPerClass(confusion: readonly (readonly number[])[]): (number | null)[] {
  const total = confusion.reduce((s, row) => s + row.reduce((a, b) => a + b, 0), 0);
  return confusion.map((row, c) => {
    const actualC = row.reduce((a, b) => a + b, 0);
    const predictedC = confusion.reduce((s, r) => s + r[c], 0);
    const tn = total - actualC - predictedC + row[c];
    const negatives = total - actualC;
    return negatives === 0 ? null : tn / negatives;
  });
}

/** Mean absolute percentage error (a fraction): rows whose actual value is 0 are left out, as they have no percentage. */
export function mape(actual: readonly number[], predicted: readonly number[]): number | null {
  let sum = 0;
  let n = 0;
  actual.forEach((a, i) => {
    if (a !== 0) {
      sum += Math.abs((a - predicted[i]) / a);
      n++;
    }
  });
  return n === 0 ? null : sum / n;
}

export interface LiftRow {
  /** 1 is the highest-scored tenth (or 1/bins) of the rows. */
  group: number;
  rows: number;
  positives: number;
  /** Share of this group's rows that are positive. */
  rate: number;
  /** rate / overall rate. */
  lift: number;
  /** Share of all positives found in the groups up to this one. */
  cumulativeGain: number;
  /** The rate of the rows up to this group / overall rate. */
  cumulativeLift: number;
}

/** Gains and lift by score group (deciles by default), the highest scores first. Ties are not split: rows with the same score go to the same group boundary side by their order. */
export function liftTable(scores: readonly number[], positive: readonly boolean[], groups = 10): LiftRow[] {
  const n = scores.length;
  const order = scores.map((s, i) => [s, i] as const).sort((a, b) => b[0] - a[0] || a[1] - b[1]).map((x) => x[1]);
  const totalPositive = positive.filter(Boolean).length;
  const overall = totalPositive / n;
  const out: LiftRow[] = [];
  let seen = 0;
  let seenPositive = 0;
  for (let g = 1; g <= groups; g++) {
    const end = Math.round((g * n) / groups);
    const members = order.slice(seen, end);
    const pos = members.filter((i) => positive[i]).length;
    seen = end;
    seenPositive += pos;
    out.push({
      group: g,
      rows: members.length,
      positives: pos,
      rate: members.length ? pos / members.length : 0,
      lift: overall > 0 && members.length ? pos / members.length / overall : 0,
      cumulativeGain: totalPositive > 0 ? seenPositive / totalPositive : 0,
      cumulativeLift: overall > 0 && seen > 0 ? seenPositive / seen / overall : 0,
    });
  }
  return out;
}

/** Kolmogorov–Smirnov statistic of a score: the largest gap between the cumulative share of positives and of negatives as the cut-off falls (0 to 1; 0.4 or more separates well). Ties share one cut-off. */
export function ksStatistic(scores: readonly number[], positive: readonly boolean[]): number | null {
  const pos = positive.filter(Boolean).length;
  const neg = positive.length - pos;
  if (pos === 0 || neg === 0) return null;
  const order = scores.map((s, i) => [s, i] as const).sort((a, b) => b[0] - a[0]);
  let tp = 0;
  let fp = 0;
  let best = 0;
  for (let k = 0; k < order.length; k++) {
    if (positive[order[k][1]]) tp++;
    else fp++;
    if (k === order.length - 1 || order[k + 1][0] !== order[k][0]) best = Math.max(best, Math.abs(tp / pos - fp / neg));
  }
  return best;
}

/** Brier score: the mean squared difference between the predicted probability and what happened (0 perfect; 0.25 is a coin flip's). */
export function brierScore(probabilities: readonly number[], positive: readonly boolean[]): number | null {
  return probabilities.length === 0 ? null : probabilities.reduce((s, p, i) => s + (p - (positive[i] ? 1 : 0)) ** 2, 0) / probabilities.length;
}

export interface CalibrationBin {
  /** Mean predicted probability of the rows in the bin. */
  predicted: number;
  /** Share of those rows that were positive. */
  observed: number;
  rows: number;
}

/** Calibration curve in equal-width probability bins (scikit-learn's calibration_curve with strategy "uniform"); empty bins are left out. */
export function calibrationCurve(probabilities: readonly number[], positive: readonly boolean[], bins = 10): { bins: CalibrationBin[]; expectedCalibrationError: number } {
  const sums = Array.from({ length: bins }, () => ({ p: 0, y: 0, n: 0 }));
  probabilities.forEach((p, i) => {
    const b = Math.min(bins - 1, Math.max(0, Math.floor(p * bins)));
    sums[b].p += p;
    sums[b].y += positive[i] ? 1 : 0;
    sums[b].n++;
  });
  const out = sums.filter((s) => s.n > 0).map((s) => ({ predicted: s.p / s.n, observed: s.y / s.n, rows: s.n }));
  const total = probabilities.length;
  return { bins: out, expectedCalibrationError: total === 0 ? 0 : out.reduce((e, b) => e + (b.rows / total) * Math.abs(b.predicted - b.observed), 0) };
}

export interface ThresholdChoice {
  threshold: number;
  /** The value of the criterion at this threshold. */
  value: number;
  tp: number;
  fp: number;
  tn: number;
  fn: number;
}

export type ThresholdCriterion = "f1" | "youden" | "accuracy" | "cost";

/** The score cut-off (a row at or above it is called positive) that is best for F1, Youden's J (recall + specificity − 1), accuracy, or the lowest total cost with `costs` for a false positive and a false negative. */
export function bestThreshold(scores: readonly number[], positive: readonly boolean[], criterion: ThresholdCriterion = "f1", costs: { falsePositive: number; falseNegative: number } = { falsePositive: 1, falseNegative: 1 }): ThresholdChoice | null {
  const n = scores.length;
  const P = positive.filter(Boolean).length;
  const N = n - P;
  if (n === 0 || P === 0 || N === 0) return null;
  const order = scores.map((s, i) => [s, i] as const).sort((a, b) => b[0] - a[0]);
  let tp = 0;
  let fp = 0;
  let best: ThresholdChoice | null = null;
  for (let k = 0; k < n; k++) {
    if (positive[order[k][1]]) tp++;
    else fp++;
    if (k < n - 1 && order[k + 1][0] === order[k][0]) continue;
    const fn = P - tp;
    const tn = N - fp;
    const precision = tp + fp === 0 ? 0 : tp / (tp + fp);
    const recall = tp / P;
    const value =
      criterion === "f1" ? (precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall)) : criterion === "youden" ? recall + tn / N - 1 : criterion === "accuracy" ? (tp + tn) / n : -(fp * costs.falsePositive + fn * costs.falseNegative);
    if (!best || value > best.value + 1e-12) best = { threshold: order[k][0], value, tp, fp, tn, fn };
  }
  return best && criterion === "cost" ? { ...best, value: -best.value } : best;
}

/** The counts of a two-class confusion matrix at a cut-off. */
export function confusionAt(scores: readonly number[], positive: readonly boolean[], threshold: number): { tp: number; fp: number; tn: number; fn: number } {
  let tp = 0;
  let fp = 0;
  let tn = 0;
  let fn = 0;
  scores.forEach((s, i) => {
    const called = s >= threshold;
    if (called && positive[i]) tp++;
    else if (called) fp++;
    else if (positive[i]) fn++;
    else tn++;
  });
  return { tp, fp, tn, fn };
}

// ---- fairness ---------------------------------------------------------------------------------------------------------------------------

export interface GroupFairness {
  group: string;
  rows: number;
  /** Share of the group called positive. */
  selectionRate: number;
  /** Recall: share of the group's true positives that were found. */
  truePositiveRate: number | null;
  /** Share of the group's true negatives wrongly called positive. */
  falsePositiveRate: number | null;
  precision: number | null;
  accuracy: number;
}

export interface FairnessReport {
  groups: GroupFairness[];
  /** Largest gap in selection rate between two groups (0 is demographic parity). */
  demographicParityDifference: number;
  /** Lowest selection rate / highest: under 0.8 fails the four-fifths rule of thumb. */
  disparateImpactRatio: number | null;
  /** Largest gap in true positive rate (equal opportunity). */
  equalOpportunityDifference: number | null;
  /** Larger of the largest true-positive-rate gap and the largest false-positive-rate gap (equalized odds). */
  equalizedOddsDifference: number | null;
}

/** How a model's calls differ between groups (a sensitive column): selection rate, recall, false alarms and precision per group, and the gaps that fairness definitions look at. */
export function fairnessReport(group: readonly string[], actual: readonly boolean[], predicted: readonly boolean[]): FairnessReport {
  const names = [...new Set(group)].sort();
  const groups: GroupFairness[] = names.map((name) => {
    let tp = 0;
    let fp = 0;
    let tn = 0;
    let fn = 0;
    group.forEach((g, i) => {
      if (g !== name) return;
      if (predicted[i] && actual[i]) tp++;
      else if (predicted[i]) fp++;
      else if (actual[i]) fn++;
      else tn++;
    });
    const rows = tp + fp + tn + fn;
    return {
      group: name,
      rows,
      selectionRate: (tp + fp) / rows,
      truePositiveRate: tp + fn === 0 ? null : tp / (tp + fn),
      falsePositiveRate: fp + tn === 0 ? null : fp / (fp + tn),
      precision: tp + fp === 0 ? null : tp / (tp + fp),
      accuracy: (tp + tn) / rows,
    };
  });
  const range = (values: (number | null)[]): number | null => {
    const v = values.filter((x): x is number => x !== null);
    return v.length < 2 ? null : Math.max(...v) - Math.min(...v);
  };
  const rates = groups.map((g) => g.selectionRate);
  const tprGap = range(groups.map((g) => g.truePositiveRate));
  const fprGap = range(groups.map((g) => g.falsePositiveRate));
  return {
    groups,
    demographicParityDifference: Math.max(...rates) - Math.min(...rates),
    disparateImpactRatio: Math.max(...rates) === 0 ? null : Math.min(...rates) / Math.max(...rates),
    equalOpportunityDifference: tprGap,
    equalizedOddsDifference: tprGap === null && fprGap === null ? null : Math.max(tprGap ?? 0, fprGap ?? 0),
  };
}
