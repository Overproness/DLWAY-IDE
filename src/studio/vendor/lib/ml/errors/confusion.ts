// Which classes the model mixes up. The confusion matrix says how often; this ranks the off-diagonal cells, groups the two directions of one mix-up
// ("Shirt ↔ T-shirt": usually one confusable boundary), and finds the rows in a cell so a count can open them.

import type { RowPredictions } from "./types";

export interface ConfusionPair {
  actualIndex: number;
  predictedIndex: number;
  actual: string;
  predicted: string;
  count: number;
  /** count / all rows whose true class is `actual`. */
  shareOfActual: number;
}

/** The off-diagonal cells of `confusion[actual][predicted]`, most frequent first (ties: the larger share of the class, then class order). Empty cells are left out. */
export function confusionPairs(confusion: readonly (readonly number[])[], classes: readonly string[], limit = 20): ConfusionPair[] {
  const out: ConfusionPair[] = [];
  confusion.forEach((row, a) => {
    const support = row.reduce((s, n) => s + n, 0);
    row.forEach((count, b) => {
      if (a === b || count <= 0) return;
      out.push({ actualIndex: a, predictedIndex: b, actual: classes[a], predicted: classes[b], count, shareOfActual: support === 0 ? 0 : count / support });
    });
  });
  out.sort((x, y) => y.count - x.count || y.shareOfActual - x.shareOfActual || x.actualIndex - y.actualIndex || x.predictedIndex - y.predictedIndex);
  return out.slice(0, limit);
}

export interface ConfusableBoundary {
  a: string;
  b: string;
  aIndex: number;
  bIndex: number;
  /** Rows of `a` called `b`. */
  aAsB: number;
  /** Rows of `b` called `a`. */
  bAsA: number;
  total: number;
  /** Share of all the rows of `a` and `b` that were mixed up, in either direction. */
  shareOfBoth: number;
}

/** The two directions of each mix-up added together, most frequent first: "Shirt ↔ T-shirt: 212 + 97". Only pairs mixed up in at least one direction. */
export function symmetricPairs(confusion: readonly (readonly number[])[], classes: readonly string[], limit = 10): ConfusableBoundary[] {
  const out: ConfusableBoundary[] = [];
  for (let a = 0; a < confusion.length; a++) {
    for (let b = a + 1; b < confusion.length; b++) {
      const aAsB = confusion[a][b];
      const bAsA = confusion[b][a];
      if (aAsB + bAsA <= 0) continue;
      const rows = confusion[a].reduce((s, n) => s + n, 0) + confusion[b].reduce((s, n) => s + n, 0);
      out.push({ a: classes[a], b: classes[b], aIndex: a, bIndex: b, aAsB, bAsA, total: aAsB + bAsA, shareOfBoth: rows === 0 ? 0 : (aAsB + bAsA) / rows });
    }
  }
  out.sort((x, y) => y.total - x.total || y.shareOfBoth - x.shareOfBoth || x.aIndex - y.aIndex || x.bIndex - y.bIndex);
  return out.slice(0, limit);
}

/** The rows (indexes into the predictions) whose true class is `actualIndex` and that the model called `predictedIndex`. */
export function rowsOfCell(p: RowPredictions, actualIndex: number, predictedIndex: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < p.actual.length; i++) if (p.actual[i] === actualIndex && p.predicted[i] === predictedIndex) out.push(i);
  return out;
}

/** The rows of both directions of one boundary. */
export function rowsOfBoundary(p: RowPredictions, aIndex: number, bIndex: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < p.actual.length; i++) {
    if ((p.actual[i] === aIndex && p.predicted[i] === bIndex) || (p.actual[i] === bIndex && p.predicted[i] === aIndex)) out.push(i);
  }
  return out;
}
