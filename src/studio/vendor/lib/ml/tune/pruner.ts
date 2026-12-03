// Stopping a trial that is clearly losing. A trial that reports a score along the way (a network's validation score after each epoch) is compared at each
// step with what the finished trials had at the same step: if it is worse than their median, it is stopped, and the time goes to a new trial. This is
// Optuna's median pruner. A trial that reports nothing along the way (a random forest) is never pruned.

import type { Direction, Trial } from "./types";
import { isFinished } from "./types";

export interface PrunerOptions {
  direction: Direction;
  /** Trials that must have finished before any is pruned: the median of two trials means little. */
  startupTrials?: number;
  /** Steps a trial is let through before it can be pruned: the first epochs are noisy. */
  warmupSteps?: number;
}

export function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export type PrunerKind = "median" | "halving";

export interface HalvingOptions {
  direction: Direction;
  /** Only one trial in this many goes on past each rung: 3 keeps the best third. */
  reductionFactor?: number;
  /** Trials that must have reached a rung before any is stopped there. */
  startupTrials?: number;
  /** How the rungs are placed. "geometric": after 1, 3, 9, 27... reports (for a network, whose epochs come one after another and the early ones are cheap to wait out).
   *  "every": every report is a rung (for a trial whose reports are a few rising amounts of data, each already a step up in cost). */
  rungs?: "geometric" | "every";
}

/** Successive halving: at each rung only the best share of the trials that reached it go on. A trial that has just reported `value` at `step` (counted from 0) is stopped when, among
 *  the finished trials that reached the same rung and this one, it is not in the best 1 / reductionFactor. Between rungs it is left alone. */
export function shouldPruneHalving(step: number, value: number, finished: readonly Trial[], options: HalvingOptions): boolean {
  const reduction = Math.max(2, Math.floor(options.reductionFactor ?? 3));
  const startup = options.startupTrials ?? reduction;
  if (options.rungs !== "every") {
    // The rungs are the reports numbered 1, 3, 9, 27... (steps 0, 2, 8, 26...).
    const report = step + 1;
    const power = Math.round(Math.log(report) / Math.log(reduction));
    if (Math.abs(reduction ** power - report) > 1e-9) return false;
  }
  const others = finished.filter((t) => isFinished(t) && t.intermediate.length > step && Number.isFinite(t.intermediate[step])).map((t) => t.intermediate[step]);
  if (others.length < startup) return false;
  const better = others.filter((v) => (options.direction === "maximize" ? v > value : v < value)).length;
  const keep = Math.max(1, Math.ceil((others.length + 1) / reduction));
  return better >= keep;
}

/** Whether a trial that has just reported `value` at `step` (counted from 0) should be stopped. `finished` is every trial that has finished. */
export function shouldPrune(step: number, value: number, finished: readonly Trial[], options: PrunerOptions): boolean {
  const startup = options.startupTrials ?? 5;
  const warmup = options.warmupSteps ?? 1;
  if (step < warmup) return false;
  const others = finished.filter((t) => isFinished(t) && t.intermediate.length > step);
  if (others.length < startup) return false;
  const middle = median(others.map((t) => t.intermediate[step]));
  return options.direction === "maximize" ? value < middle : value > middle;
}
