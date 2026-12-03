// Supervised binning: cut points for a number column chosen by looking at the target, so each bin is as pure in its classes as it can be. Three methods the data-mining tools offer:
//   mdlp       Fayyad and Irani's entropy method: split where the information gain is largest and stop when the minimum description length says the split does not pay for itself.
//   chimerge   Kerber's ChiMerge: start with one bin per value and merge the neighbours whose class mixes are most alike (smallest chi-square) until they all differ significantly.
//   caim       Class-Attribute Interdependence Maximization: add, one at a time, the cut that most raises how well the bins predict the class.
// Each returns the cut points in order (k cuts make k + 1 bins). `maxBins` caps the bins whatever the method would choose.
import { chiSquareInverse } from "../../stats/distributions";

export type SupervisedMethod = "mdlp" | "chimerge" | "caim";

export interface SupervisedBinningOptions {
  maxBins?: number;
  /** ChiMerge: the confidence a neighbouring pair must differ with to be kept apart (default 0.95). */
  significance?: number;
}

interface Point {
  x: number;
  /** The class of each row at this x, as counts. */
  counts: number[];
}

/** The rows grouped by their value, in order, with a count of each class at it. Rows with no number or no class are left out. */
function groupByValue(x: readonly (number | null)[], y: readonly (string | number | boolean | null)[]): { points: Point[]; classes: string[] } {
  const classes: string[] = [];
  const index = new Map<string, number>();
  const rows: { x: number; c: number }[] = [];
  for (let i = 0; i < x.length; i++) {
    const v = x[i];
    const label = y[i];
    if (v === null || !Number.isFinite(v) || label === null || label === undefined || label === "") continue;
    const key = String(label);
    if (!index.has(key)) {
      index.set(key, classes.length);
      classes.push(key);
    }
    rows.push({ x: v, c: index.get(key) as number });
  }
  rows.sort((a, b) => a.x - b.x);
  const points: Point[] = [];
  for (const r of rows) {
    const last = points[points.length - 1];
    if (last && last.x === r.x) last.counts[r.c]++;
    else {
      const counts = new Array<number>(classes.length).fill(0);
      counts[r.c] = 1;
      points.push({ x: r.x, counts });
    }
  }
  return { points, classes };
}

const total = (c: readonly number[]): number => c.reduce((s, v) => s + v, 0);
const add = (a: readonly number[], b: readonly number[]): number[] => a.map((v, i) => v + b[i]);

function entropy(counts: readonly number[]): number {
  const n = total(counts);
  if (n === 0) return 0;
  let h = 0;
  for (const c of counts) if (c > 0) h -= (c / n) * Math.log2(c / n);
  return h;
}

const midpoint = (points: readonly Point[], i: number): number => (points[i].x + points[i + 1].x) / 2;

// ---- MDLP -------------------------------------------------------------------------------------------------------------------------------

function mdlpCuts(points: Point[], classes: number): { cut: number; gain: number }[] {
  const cuts: { cut: number; gain: number }[] = [];
  const split = (lo: number, hi: number): void => {
    // points[lo..hi] inclusive
    if (hi <= lo) return;
    const all = points.slice(lo, hi + 1).reduce((acc, p) => add(acc, p.counts), new Array<number>(classes).fill(0));
    const n = total(all);
    const h = entropy(all);
    let best: { at: number; gain: number; left: number[]; right: number[] } | null = null;
    let left = new Array<number>(classes).fill(0);
    for (let i = lo; i < hi; i++) {
      left = add(left, points[i].counts);
      const right = all.map((v, j) => v - left[j]);
      const e = (total(left) / n) * entropy(left) + (total(right) / n) * entropy(right);
      const gain = h - e;
      if (!best || gain > best.gain + 1e-12) best = { at: i, gain, left: [...left], right };
    }
    if (!best) return;
    const k = all.filter((c) => c > 0).length;
    const k1 = best.left.filter((c) => c > 0).length;
    const k2 = best.right.filter((c) => c > 0).length;
    const delta = Math.log2(3 ** k - 2) - (k * h - k1 * entropy(best.left) - k2 * entropy(best.right));
    if (best.gain <= (Math.log2(n - 1) + delta) / n) return;
    cuts.push({ cut: midpoint(points, best.at), gain: best.gain * n });
    split(lo, best.at);
    split(best.at + 1, hi);
  };
  split(0, points.length - 1);
  return cuts;
}

// ---- ChiMerge ---------------------------------------------------------------------------------------------------------------------------

interface Interval {
  /** The smallest value in it. */
  from: number;
  counts: number[];
}

function chiSquareOfPair(a: readonly number[], b: readonly number[]): number {
  const na = total(a);
  const nb = total(b);
  const n = na + nb;
  let chi = 0;
  for (let j = 0; j < a.length; j++) {
    const cj = a[j] + b[j];
    if (cj === 0) continue;
    const ea = (na * cj) / n;
    const eb = (nb * cj) / n;
    chi += (a[j] - ea) ** 2 / (ea || 0.1) + (b[j] - eb) ** 2 / (eb || 0.1);
  }
  return chi;
}

function chiMergeCuts(points: Point[], classes: number, options: SupervisedBinningOptions): number[] {
  // One interval per value; a column with very many values starts from 200 equal-count intervals so the merging stays quick.
  let intervals: Interval[];
  if (points.length > 200) {
    const rows = total(points.map((p) => total(p.counts)));
    intervals = [];
    let running = 0;
    for (const p of points) {
      const last = intervals[intervals.length - 1];
      const slot = Math.min(199, Math.floor((running / rows) * 200));
      if (!last || slot > intervals.length - 1) intervals.push({ from: p.x, counts: [...p.counts] });
      else last.counts = add(last.counts, p.counts);
      running += total(p.counts);
    }
  } else intervals = points.map((p) => ({ from: p.x, counts: [...p.counts] }));
  const significance = options.significance ?? 0.95;
  const threshold = chiSquareInverse(significance, Math.max(1, classes - 1));
  const maxBins = Math.max(1, options.maxBins ?? 10);
  for (;;) {
    if (intervals.length <= 1) break;
    let at = 0;
    let smallest = Number.POSITIVE_INFINITY;
    for (let i = 0; i < intervals.length - 1; i++) {
      const chi = chiSquareOfPair(intervals[i].counts, intervals[i + 1].counts);
      if (chi < smallest) {
        smallest = chi;
        at = i;
      }
    }
    if (smallest >= threshold && intervals.length <= maxBins) break;
    intervals.splice(at, 2, { from: intervals[at].from, counts: add(intervals[at].counts, intervals[at + 1].counts) });
  }
  // A cut sits halfway between the last value of one interval and the first of the next.
  const cuts: number[] = [];
  for (let i = 1; i < intervals.length; i++) {
    const before = points.filter((p) => p.x < intervals[i].from).pop() as Point;
    cuts.push((before.x + intervals[i].from) / 2);
  }
  return cuts;
}

// ---- CAIM -------------------------------------------------------------------------------------------------------------------------------

/** The CAIM score of a set of bins: the mean over bins of (the largest class count in the bin)² / (rows in the bin). */
function caimScore(bins: readonly (readonly number[])[]): number {
  return bins.reduce((s, c) => s + (total(c) === 0 ? 0 : Math.max(...c) ** 2 / total(c)), 0) / bins.length;
}

function caimCuts(points: Point[], classes: number, options: SupervisedBinningOptions): number[] {
  // Candidate cuts: between neighbouring values; a column with many values offers 200 of them, evenly spread.
  const candidates = Array.from({ length: Math.max(0, points.length - 1) }, (_, i) => i);
  const stride = Math.max(1, Math.ceil(candidates.length / 200));
  const offered = candidates.filter((i) => i % stride === 0);
  const prefix: number[][] = [new Array<number>(classes).fill(0)];
  for (const p of points) prefix.push(add(prefix[prefix.length - 1], p.counts));
  const countsBetween = (from: number, to: number): number[] => prefix[to + 1].map((v, j) => v - prefix[from][j]);
  const maxBins = Math.max(2, options.maxBins ?? 10);
  let chosen: number[] = [];
  let best = caimScore([countsBetween(0, points.length - 1)]);
  for (;;) {
    if (chosen.length + 1 >= maxBins) break;
    let pick: { at: number; score: number } | null = null;
    for (const c of offered) {
      if (chosen.includes(c)) continue;
      const edges = [...chosen, c].sort((a, b) => a - b);
      const bins = edges.map((e, i) => countsBetween(i === 0 ? 0 : edges[i - 1] + 1, e));
      bins.push(countsBetween(edges[edges.length - 1] + 1, points.length - 1));
      const s = caimScore(bins);
      if (!pick || s > pick.score) pick = { at: c, score: s };
    }
    // Keep adding while it improves, and until there are at least as many bins as classes.
    if (!pick || (pick.score <= best && chosen.length + 1 >= classes)) break;
    chosen = [...chosen, pick.at].sort((a, b) => a - b);
    best = Math.max(best, pick.score);
  }
  return chosen.map((c) => midpoint(points, c));
}

// ---- the entry point --------------------------------------------------------------------------------------------------------------------

/** The cut points that split `x` into bins that are as pure in the classes of `y` as the method can make them. */
export function supervisedCuts(x: readonly (number | null)[], y: readonly (string | number | boolean | null)[], method: SupervisedMethod, options: SupervisedBinningOptions = {}): number[] {
  const { points, classes } = groupByValue(x, y);
  if (points.length < 2 || classes.length < 2) return [];
  const maxBins = Math.max(2, Math.trunc(options.maxBins ?? 10));
  let cuts: number[];
  if (method === "mdlp") {
    const found = mdlpCuts(points, classes.length);
    // More cuts than the bins allow: keep those that gained most.
    cuts = [...found].sort((a, b) => b.gain - a.gain).slice(0, maxBins - 1).map((c) => c.cut);
  } else if (method === "chimerge") cuts = chiMergeCuts(points, classes.length, { ...options, maxBins });
  else cuts = caimCuts(points, classes.length, { ...options, maxBins });
  return [...new Set(cuts)].sort((a, b) => a - b);
}
