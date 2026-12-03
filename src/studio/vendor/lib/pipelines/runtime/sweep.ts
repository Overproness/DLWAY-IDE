// Running one pipeline over several values of one or more parameters (plan §4.3, "repeat an ML
// experiment"). A sweep is nothing special to the engine: it is the same published revision run once
// per combination of values, one after another, each a normal recorded run with its own parameter
// values — so the results land in the run history and can be compared like any other runs. Steps that
// don't depend on the swept values are reused between the runs by the ordinary result cache.

import { coerceParameterValue } from "../parameters";
import type { ParameterValue, PipelineParameter, PipelineRunStatus } from "../types";
import { MAX_BACKFILL_WINDOWS } from "./backfill";
import { awaitRunTerminal, cancelRun, startRun } from "./coordinator";

/** How many runs one sweep may start. */
export const MAX_SWEEP_RUNS = 12;

export type SweepValues = { ok: true; values: ParameterValue[] } | { ok: false; message: string };

/** The values a sweep tries for one parameter, from what was typed: a comma- or space-separated list, each
 *  held to the parameter's own rules. Repeats are dropped, and the order typed is the order run. */
export function parseSweepValues(parameter: PipelineParameter, text: string): SweepValues {
  const parts = text
    .split(/[,\n]+/)
    .map((p) => p.trim())
    .filter((p) => p !== "");
  // A number list may also be space-separated ("1 2 3"); text values may contain spaces, so only numbers are split further.
  const tokens = parameter.type === "number" ? parts.flatMap((p) => p.split(/\s+/)) : parts;
  if (tokens.length === 0) return { ok: false, message: "Give at least one value." };

  const values: ParameterValue[] = [];
  for (const token of tokens) {
    const coerced = coerceParameterValue(parameter, token);
    if (!coerced.ok) return { ok: false, message: coerced.message };
    if (!values.includes(coerced.value)) values.push(coerced.value);
  }
  if (values.length > MAX_SWEEP_RUNS) return { ok: false, message: `A sweep can try at most ${MAX_SWEEP_RUNS} values at once (you gave ${values.length}).` };
  return { ok: true, values };
}

/** One parameter of a sweep and the values it takes. */
export interface SweepAxis {
  parameter: PipelineParameter;
  values: ParameterValue[];
}

/** How many runs the axes make together: every value of one with every value of the others. */
export function countCombinations(axes: SweepAxis[]): number {
  return axes.length === 0 ? 0 : axes.reduce((total, axis) => total * axis.values.length, 1);
}

/** Every combination of the axes' values, in order: the first axis changes slowest. */
export function combinations(axes: SweepAxis[]): Record<string, ParameterValue>[] {
  let out: Record<string, ParameterValue>[] = [{}];
  for (const axis of axes) out = out.flatMap((base) => axis.values.map((value) => ({ ...base, [axis.parameter.name]: value })));
  return axes.length === 0 ? [] : out;
}

/** The values taken position by position — the first value of every axis together, then the second of each, and so on — instead of
 *  every combination. This is what a backfill does with its windows: each window's start and end belong together. */
export function pairedCombinations(axes: SweepAxis[]): Record<string, ParameterValue>[] {
  if (axes.length === 0) return [];
  return axes[0].values.map((_, i) => Object.fromEntries(axes.map((axis) => [axis.parameter.name, axis.values[i]])));
}

/** The runs a sweep makes: every combination of the axes' values, or — paired — one run per position. */
export function planRuns(axes: SweepAxis[], paired = false): Record<string, ParameterValue>[] {
  return paired ? pairedCombinations(axes) : combinations(axes);
}

/** Whether these axes make a runnable sweep: distinct parameters, each with values, in total no more than the limit. Paired axes
 *  (a backfill's windows) must be as long as each other, and may make more runs. */
export function checkAxes(axes: SweepAxis[], paired = false): string | null {
  if (axes.length === 0) return "Choose at least one parameter.";
  const names = axes.map((a) => a.parameter.name);
  if (new Set(names).size !== names.length) return "Each parameter can only appear once.";
  if (axes.some((a) => a.values.length === 0)) return "Give every parameter at least one value.";
  if (paired) {
    if (new Set(axes.map((a) => a.values.length)).size !== 1) return "Paired parameters need the same number of values each.";
    if (axes[0].values.length > MAX_BACKFILL_WINDOWS) return `That makes ${axes[0].values.length} runs; a backfill can start at most ${MAX_BACKFILL_WINDOWS}.`;
    return null;
  }
  const total = countCombinations(axes);
  if (total > MAX_SWEEP_RUNS) return `These values make ${total} runs; a sweep can start at most ${MAX_SWEEP_RUNS}.`;
  return null;
}

export interface SweepRunResult {
  /** The values this run was given for the swept parameters. */
  values: Record<string, ParameterValue>;
  /** Absent when the run could not even start. */
  runId?: string;
  status?: PipelineRunStatus;
  /** Why it could not start. */
  issues?: string[];
}

export interface SweepInput {
  projectId: string;
  revisionId: string;
  axes: SweepAxis[];
  /** Take the axes' values position by position rather than as every combination: a backfill over time windows. */
  paired?: boolean;
  /** Values for the pipeline's other parameters, the same in every run of the sweep. */
  fixed: Record<string, unknown>;
  reuseResults?: boolean;
  /** Called as each run starts and finishes, with everything so far and which run is going. */
  onProgress?: (results: SweepRunResult[], active: number | null) => void;
  /** Aborting stops the run in progress and starts no more. */
  signal?: AbortSignal;
}

export interface SweepOutcome {
  results: SweepRunResult[];
  /** True when the sweep ended early because it was stopped. */
  stopped: boolean;
}

export async function runSweep(input: SweepInput): Promise<SweepOutcome> {
  const problem = checkAxes(input.axes, input.paired);
  if (problem) throw new Error(problem);

  const plan = planRuns(input.axes, input.paired);
  const names = input.axes.map((a) => a.parameter.name);
  const results: SweepRunResult[] = [];
  let stopped = false;

  for (let i = 0; i < plan.length; i++) {
    if (input.signal?.aborted) {
      stopped = true;
      break;
    }
    const values = plan[i];
    input.onProgress?.(results, i);

    const started = await startRun({
      projectId: input.projectId,
      revisionId: input.revisionId,
      reuseResults: input.reuseResults,
      // The swept values win over anything typed for the same parameter in `fixed`.
      parameterValues: { ...input.fixed, ...values },
      triggerContext: { kind: "manual", sweep: { parameters: names, index: i + 1, of: plan.length, ...(input.paired ? { backfill: true } : {}) } },
    });
    if (!started.ok) {
      results.push({ values, issues: started.issues.map((issue) => issue.message) });
      continue;
    }

    const stop = () => cancelRun(started.runId);
    input.signal?.addEventListener("abort", stop, { once: true });
    const finished = await awaitRunTerminal(started.runId);
    input.signal?.removeEventListener("abort", stop);
    results.push({ values, runId: started.runId, status: finished.status });
    if (input.signal?.aborted) {
      stopped = true;
      break;
    }
  }

  input.onProgress?.(results, null);
  return { results, stopped };
}
