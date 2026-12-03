// A hyperparameter search: choose settings, run a trial with them, record its score, choose again, until the budget is spent. The search knows nothing
// about what a trial is: `evaluate` is given the settings and returns a score.
//
// Trials run in rounds of `concurrency`: the settings of a whole round are chosen from the trials of the rounds before it, then the round runs side by
// side. That keeps the search reproducible: the same seed makes the same choices however fast each trial happens to finish.

import type { PauseGate } from "@/lib/jobs/pauseGate";
import { makeSampler, type Sampler } from "./samplers";
import { shouldPrune, shouldPruneHalving, type PrunerKind } from "./pruner";
import type { Direction, Params, SearchSpace, Trial, TuneMethod } from "./types";
import { isFinished } from "./types";

export interface TrialContext {
  number: number;
  /** Aborted when the search is cancelled; stop what the trial is doing. */
  signal: AbortSignal;
  /** Tell the search how the trial is doing at `step` (counted from 0). Returns true when the trial should stop now, because it is clearly behind. */
  report(step: number, value: number): boolean;
}

/** What `evaluate` returns: the score, or the last score of a trial it stopped because `report` said to. */
export type TrialOutcome = number | { value: number; pruned: true };

export type StopReason = "finished" | "grid-done" | "time" | "no-improvement" | "failing" | "cancelled";

export interface StudyOptions {
  space: SearchSpace;
  method: TuneMethod;
  direction: Direction;
  seed: number;
  /** Trials in all, counting those already in `previous`. */
  maxTrials: number;
  /** Stop starting trials after this long. */
  timeBudgetMs?: number;
  /** Stop when this many trials in a row have not beaten the best. */
  patience?: number;
  concurrency?: number;
  /** Trials from an earlier run of the same study: kept, and the search goes on from them. */
  previous?: readonly Trial[];
  /** Prune trials that report intermediate scores. */
  prune?: boolean;
  /** Which rule stops a poor trial: below the median of the earlier trials at the same point (the default), or successive halving. */
  pruner?: PrunerKind;
  /** For successive halving: whether every report is a rung or only the 1st, 3rd, 9th... (see HalvingOptions). A network's epochs are "geometric"; a classical trial's reports are "every". */
  rungs?: "geometric" | "every";
  /** Choose the settings with this instead of the built-in sampler for `method` (Optuna, which runs in Python). */
  sampler?: Sampler;
  signal?: AbortSignal;
  /** Asked before each round of trials: while a pause is requested no new trial starts (the ones running finish), and the time spent held does not count against `timeBudgetMs`. */
  pause?: PauseGate;
  evaluate: (params: Params, context: TrialContext) => Promise<TrialOutcome>;
  /** Called as each trial finishes, with every trial so far (in trial order). */
  onTrial?: (trial: Trial, all: readonly Trial[]) => void;
  now?: () => number;
}

export interface StudyResult {
  trials: Trial[];
  best: Trial | null;
  stopped: StopReason;
}

export function bestTrial(trials: readonly Trial[], direction: Direction): Trial | null {
  let best: Trial | null = null;
  for (const t of trials) {
    if (t.state !== "complete" || t.value === null) continue;
    if (!best || (direction === "maximize" ? t.value > (best.value as number) : t.value < (best.value as number))) best = t;
  }
  return best;
}

/** How many trials in a row, counting back from the latest complete one, did not improve on the best before them. */
export function trialsSinceImprovement(trials: readonly Trial[], direction: Direction): number {
  let best: number | null = null;
  let since = 0;
  for (const t of [...trials].sort((a, b) => a.number - b.number)) {
    if (t.state !== "complete" || t.value === null) {
      since++;
      continue;
    }
    if (best === null || (direction === "maximize" ? t.value > best : t.value < best)) {
      best = t.value;
      since = 0;
    } else since++;
  }
  return since;
}

const MAX_CONSECUTIVE_FAILURES = 4;

export async function runStudy(options: StudyOptions): Promise<StudyResult> {
  const now = options.now ?? (() => Date.now());
  const concurrency = Math.max(1, Math.floor(options.concurrency ?? 1));
  const sampler = options.sampler ?? makeSampler(options.method, options.space, options.seed, options.direction);
  const trials: Trial[] = [...(options.previous ?? [])].sort((a, b) => a.number - b.number);
  const started = now();
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  options.signal?.addEventListener("abort", onAbort);
  if (options.signal?.aborted) controller.abort();

  let next = trials.length === 0 ? 0 : Math.max(...trials.map((t) => t.number)) + 1;
  let stopped: StopReason = "finished";
  try {
    while (trials.length < options.maxTrials) {
      if (controller.signal.aborted) {
        stopped = "cancelled";
        break;
      }
      if (options.pause?.requested) {
        await options.pause.hold(controller.signal);
        if (controller.signal.aborted) {
          stopped = "cancelled";
          break;
        }
      }
      if (options.timeBudgetMs !== undefined && now() - started - (options.pause?.heldMs() ?? 0) >= options.timeBudgetMs) {
        stopped = "time";
        break;
      }
      if (options.patience !== undefined && trials.length > 0 && trialsSinceImprovement(trials, options.direction) >= options.patience) {
        stopped = "no-improvement";
        break;
      }
      const recent = trials.slice(-MAX_CONSECUTIVE_FAILURES);
      if (recent.length === MAX_CONSECUTIVE_FAILURES && recent.every((t) => t.state === "failed")) {
        stopped = "failing";
        break;
      }

      // The settings of the whole round, chosen from the rounds before it.
      const history = [...trials];
      const round: { number: number; params: Params }[] = [];
      for (let i = 0; i < concurrency && trials.length + round.length < options.maxTrials; i++) {
        const params = await sampler.suggest(next + i, history);
        if (params === null) break;
        round.push({ number: next + i, params });
      }
      if (round.length === 0) {
        stopped = "grid-done";
        break;
      }
      next += round.length;

      const finishedBefore = history.filter(isFinished);
      const results = await Promise.all(
        round.map(async ({ number, params }): Promise<Trial | null> => {
          const t0 = now();
          const intermediate: number[] = [];
          try {
            const outcome = await options.evaluate(params, {
              number,
              signal: controller.signal,
              report: (step, value) => {
                intermediate[step] = value;
                if (!options.prune) return false;
                return options.pruner === "halving" ? shouldPruneHalving(step, value, finishedBefore, { direction: options.direction, rungs: options.rungs }) : shouldPrune(step, value, finishedBefore, { direction: options.direction });
              },
            });
            if (controller.signal.aborted) return null;
            const pruned = typeof outcome === "object";
            const value = typeof outcome === "object" ? outcome.value : outcome;
            if (!Number.isFinite(value)) return { number, params, value: null, state: "failed", intermediate, durationMs: now() - t0, error: "The score was not a number." };
            return { number, params, value, state: pruned ? "pruned" : "complete", intermediate, durationMs: now() - t0 };
          } catch (err) {
            if (controller.signal.aborted) return null;
            return { number, params, value: null, state: "failed", intermediate, durationMs: now() - t0, error: err instanceof Error ? err.message : String(err) };
          }
        }),
      );

      for (const trial of results) {
        if (!trial) continue;
        trials.push(trial);
        await sampler.tell?.(trial);
        options.onTrial?.(trial, [...trials]);
      }
      if (controller.signal.aborted) {
        stopped = "cancelled";
        break;
      }
    }
  } finally {
    options.signal?.removeEventListener("abort", onAbort);
    await sampler.dispose?.();
  }
  trials.sort((a, b) => a.number - b.number);
  return { trials, best: bestTrial(trials, options.direction), stopped };
}

/** In words, why a search stopped. */
export function describeStop(stopped: StopReason, trials: number): string {
  switch (stopped) {
    case "finished":
      return `Ran all ${trials} trials.`;
    case "grid-done":
      return `Tried every combination of the grid (${trials} trials).`;
    case "time":
      return `Stopped at the time limit after ${trials} trials.`;
    case "no-improvement":
      return `Stopped after ${trials} trials: the best score had not improved for a while.`;
    case "failing":
      return `Stopped after ${trials} trials: the last trials all failed, so more would too. See the error on a failed trial.`;
    case "cancelled":
      return `Stopped by you after ${trials} trials.`;
  }
}
