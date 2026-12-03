// Where two models disagree: the rows one gets right and the other wrong, and the reverse. Both must have been evaluated on the same rows (matched by
// key); rows only one of them scored are left out and counted.

import { mcnemar } from "@/lib/stats/nonparametric";
import type { RowPredictions } from "./types";

export interface Disagreements {
  /** Rows both models scored. */
  rows: number;
  /** Rows only one of them scored (not compared). */
  unmatched: number;
  /** Indexes into A's predictions, by cell of the 2 × 2 table. */
  bothRight: number[];
  /** A right, B wrong. */
  aOnly: number[];
  /** B right, A wrong. */
  bOnly: number[];
  bothWrong: number[];
  /** Index into B's predictions of each row of A that B also scored, so a row of either can be shown against the other. */
  bIndexOfA: Map<number, number>;
  /** McNemar's test on the rows where exactly one was right: is one model really better, or is the gap what chance gives? */
  mcnemar: { statistic: number; p: number };
}

/** Compares two classifiers row by row. Null for regression models or models that do not share a key kind. */
export function compareModels(a: RowPredictions, b: RowPredictions): Disagreements | null {
  if (a.task !== "classification" || b.task !== "classification" || a.keyKind !== b.keyKind) return null;
  const indexInB = new Map<number | string, number>();
  b.keys.forEach((key, i) => indexInB.set(key, i));
  const out: Disagreements = { rows: 0, unmatched: 0, bothRight: [], aOnly: [], bOnly: [], bothWrong: [], bIndexOfA: new Map(), mcnemar: { statistic: 0, p: 1 } };
  a.keys.forEach((key, i) => {
    const j = indexInB.get(key);
    if (j === undefined) {
      out.unmatched++;
      return;
    }
    out.rows++;
    out.bIndexOfA.set(i, j);
    const rightA = a.actual[i] === a.predicted[i];
    const rightB = b.actual[j] === b.predicted[j];
    (rightA ? (rightB ? out.bothRight : out.aOnly) : rightB ? out.bOnly : out.bothWrong).push(i);
  });
  out.unmatched += b.keys.length - out.rows;
  out.mcnemar = mcnemar(out.aOnly.length, out.bOnly.length);
  return out;
}
