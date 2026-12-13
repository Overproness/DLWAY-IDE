import type {
  DataFrame,
  PreprocessingPipeline,
  PipelineStep,
  FittedStepState,
  Transform,
  TransformResult,
} from "./types";
import { requireTransform } from "./registry";
import { appendRowsByName, resampledNote, trainRowsOf } from "./trainRows";
import { fitOnce, transformOnce } from "./heldRuns";

/** What one step said about its own run: the messages it gave, and whether an assertion it makes failed. */
export interface StepNote {
  messages: string[];
  /** False when the step is an assertion (or a check) and what it checked did not hold; absent otherwise. */
  assertionPassed?: false;
}

export interface PipelineRunResult {
  pipeline: PreprocessingPipeline;
  df: DataFrame;
  log: string[];
  /** Each step that ran, by id, with what it said. (The log holds the same words in one list; this keeps them with their step.) */
  stepNotes?: Record<string, StepNote>;
  /** Set only in strict mode, when a step threw — the id of the step that failed. The pipeline
   *  stops there (no later steps run); `df`/`pipeline.fittedStates` reflect state as of the last
   *  successful step. Absent in non-strict mode, where a thrown step is logged and skipped (its
   *  input DataFrame passes through unchanged) so the rest of the pipeline still runs — the
   *  original, still-default behavior every existing caller (PrepFlow) relies on. */
  failedStepId?: string;
  failedError?: string;
}

export interface PipelineRunOptions {
  /** When true, a step that throws stops the run immediately instead of being logged and
   *  skipped. Additive and opt-in: omitting this (or passing false) is byte-for-byte the
   *  original swallow-and-continue behavior. PrepFlow's preview correctly wants the old
   *  behavior — a broken step there shouldn't block seeing the rest of the pipeline's data. A
   *  Transform Window step list wants strict: true, so a failed step shows red instead of
   *  silently passing its input through untouched. */
  strict?: boolean;
  /** For multiInput steps (join/union): stepId -> its already-loaded secondary DataFrame(s), in
   *  fitMulti/transformMulti's own documented inputs[1..] order (join: [right]; union:
   *  [...secondary]) — inputs[0] is always `currentDf`, the pipeline's own running primary
   *  DataFrame, supplied automatically. A multiInput step with no entry here fails that step
   *  (there's nothing to join/union against) exactly the way any other thrown step does — in
   *  strict mode that stops the run and reports failedStepId, in non-strict mode it's logged and
   *  the step is skipped. Loading *what* a step's secondary input should be (resolving a picked
   *  dataset id into an actual sample DataFrame) is the caller's job, not PipelineRunner's — this
   *  class stays a pure, synchronous-per-step engine with no data-loading of its own, matching
   *  how it already receives its *primary* `df` fully materialized rather than loading it itself. */
  secondaryInputs?: Record<string, DataFrame[]>;
}

/** Runs a multiInput transform's fit+transform in one call, preferring its own fitTransformMulti
 *  convenience method when present (mirroring runFitTransform's fitAsync/fitTransform
 *  preference) and falling back to fitMulti + transformMulti chained manually otherwise. */
async function runFitTransformMulti(
  t: Transform,
  inputs: DataFrame[],
  params: unknown,
): Promise<{ result: TransformResult; state: unknown }> {
  if (t.fitMultiAsync) return t.fitMultiAsync(inputs, params as never);
  if (t.fitTransformMulti) return t.fitTransformMulti(inputs, params as never);
  if (!t.fitMulti || !t.transformMulti) {
    throw new Error(`"${t.name}" declares multiInput but implements neither fitTransformMulti nor fitMulti+transformMulti.`);
  }
  const state = t.fitMulti(inputs, params as never);
  return { result: t.transformMulti(inputs, params as never, state), state };
}

/** Resolves one step's fit+transform result, dispatching to the multiInput path when the
 *  transform declares it and a secondary input was supplied — shared by fitTransform and
 *  incrementalFit's "re-fit this step" branch, which are otherwise near-identical loops. */
async function fitStep(
  t: Transform,
  currentDf: DataFrame,
  step: PipelineStep,
  secondaryInputs: Record<string, DataFrame[]> | undefined,
): Promise<{ result: TransformResult; state: unknown }> {
  if (t.multiInput) {
    const secondary = secondaryInputs?.[step.id];
    if (!secondary || secondary.length === 0) {
      throw new Error(`"${t.name}" needs a secondary input configured before it can run.`);
    }
    return runFitTransformMulti(t, [currentDf, ...secondary], step.params);
  }
  // A resampling step works on the train rows only, and the other rows follow as they were (trainRows.ts).
  const resampleFrom = t.resamplesRows ? trainRowsOf(currentDf) : null;
  if (resampleFrom) {
    const { result, state } = await runFitTransform(t, resampleFrom.train, step.params);
    return { result: { ...result, df: appendRowsByName(result.df, resampleFrom.rest), diagnostics: [resampledNote(resampleFrom), ...result.diagnostics] }, state };
  }
  // A transform that learns from the rows learns from the train rows when the table has been split, then is applied to all of them (trainRows.ts).
  const learnFrom = t.fitsOnTrainRows && !t.fitAsync ? trainRowsOf(currentDf) : null;
  if (learnFrom) {
    const state = t.fit(learnFrom.train, step.params as never);
    const result = t.transform(currentDf, step.params as never, state);
    return { result: { ...result, diagnostics: [`Fitted on the ${learnFrom.trainCount.toLocaleString()} train rows (of ${learnFrom.totalCount.toLocaleString()}), applied to all of them`, ...result.diagnostics] }, state };
  }
  return runFitTransform(t, currentDf, step.params);
}

/** Transform-only counterpart of fitStep, for replaying an already-fitted step (transform()'s
 *  inference mode, and incrementalFit's "cached" branch). Always requires a secondary input for a
 *  multiInput step, even though join.ts's own transformMulti happens not to read it (its right
 *  side is fully baked into fittedState by fitMulti) — union.ts's transformMulti does still read
 *  every input's actual rows, not just its state, so this stays uniform across transforms rather
 *  than special-casing which ones can skip it; no caller of this path exists yet either way. */
async function transformStep(
  t: Transform,
  currentDf: DataFrame,
  step: PipelineStep,
  fittedState: unknown,
  secondaryInputs: Record<string, DataFrame[]> | undefined,
): Promise<TransformResult> {
  if (t.multiInput) {
    const secondary = secondaryInputs?.[step.id];
    if (!secondary || secondary.length === 0) {
      throw new Error(`"${t.name}" needs a secondary input configured before it can run.`);
    }
    if (t.transformMultiAsync) return t.transformMultiAsync([currentDf, ...secondary], step.params as never, fittedState as never);
    if (!t.transformMulti) throw new Error(`"${t.name}" declares multiInput but has no transformMulti.`);
    return t.transformMulti([currentDf, ...secondary], step.params as never, fittedState as never);
  }
  return runTransform(t, currentDf, step.params, fittedState);
}

/** Prefers fitAsync (mainThreadOnly transforms) over the synchronous fitTransform. A fitAsync a fold already ran on this very table is not run again (heldRuns.ts). */
async function runFitTransform(
  t: Transform,
  df: DataFrame,
  params: unknown,
): Promise<{ result: TransformResult; state: unknown }> {
  if (t.fitAsync) return fitOnce(t, df, params);
  return t.fitTransform(df, params as never);
}

/** Prefers transformAsync (mainThreadOnly transforms) over the synchronous transform (and takes one a fold ran on this table with this state, as above). */
async function runTransform(
  t: Transform,
  df: DataFrame,
  params: unknown,
  state: unknown,
): Promise<TransformResult> {
  if (t.transformAsync) return transformOnce(t, df, params, state);
  return t.transform(df, params as never, state as never);
}

export class PipelineRunner {
  /**
   * Fits all enabled steps sequentially and returns a pipeline with
   * fittedStates populated, plus the fully transformed DataFrame.
   * Runs inside preprocessing-worker.ts for heavy pipelines.
   */
  static async fitTransform(
    pipeline: PreprocessingPipeline,
    df: DataFrame,
    options?: PipelineRunOptions,
  ): Promise<PipelineRunResult> {
    const log: string[] = [];
    const stepNotes: Record<string, StepNote> = {};
    let currentDf = df;
    const fittedStates = { ...pipeline.fittedStates };

    for (const step of pipeline.steps) {
      if (!step.enabled) continue;
      try {
        const t = requireTransform(step.transformId);
        const { result, state } = await fitStep(t, currentDf, step, options?.secondaryInputs);
        stepNotes[step.id] = { messages: result.diagnostics, ...(result.assertionPassed === false ? { assertionPassed: false as const } : {}) };
        fittedStates[step.id] = {
          stepId: step.id,
          transformId: step.transformId,
          state: state as Record<string, unknown>,
          fittedAt: Date.now(),
          diagnostics: result.diagnostics,
        };
        log.push(`[${step.label ?? t.name}] ${result.diagnostics.join("; ") || "ok"}`);
        if (result.assertionPassed === false) {
          log.push(`  [warn] Assertion failed`);
        }
        currentDf = result.df;
      } catch (err) {
        const msg = `[${step.label ?? step.transformId}] ERROR: ${String(err)}`;
        log.push(msg);
        if (options?.strict) {
          return {
            pipeline: { ...pipeline, fittedStates, updatedAt: Date.now() },
            df: currentDf,
            log,
            stepNotes,
            failedStepId: step.id,
            failedError: String(err),
          };
        }
        // Continue with the unchanged DataFrame so downstream steps still run.
      }
    }

    return {
      pipeline: { ...pipeline, fittedStates, updatedAt: Date.now() },
      df: currentDf,
      log,
      stepNotes,
    };
  }

  /**
   * Applies a previously-fitted pipeline to new data (inference mode).
   * Skips steps where transform.trainingOnly === true.
   * Uses stored fittedStates — never re-fits.
   */
  static async transform(
    pipeline: PreprocessingPipeline,
    df: DataFrame,
    options?: PipelineRunOptions,
  ): Promise<{ df: DataFrame; log: string[]; failedStepId?: string; failedError?: string }> {
    const log: string[] = [];
    let currentDf = df;

    for (const step of pipeline.steps) {
      if (!step.enabled) continue;
      try {
        const t = requireTransform(step.transformId);
        if (t.trainingOnly) {
          log.push(`[${step.label ?? t.name}] skipped (training-only)`);
          continue;
        }
        const fittedState = pipeline.fittedStates[step.id];
        if (!fittedState) {
          log.push(`[${step.label ?? t.name}] WARNING: no fitted state, step skipped`);
          continue;
        }
        const result = await transformStep(
          t,
          currentDf,
          step,
          fittedState.state,
          options?.secondaryInputs,
        );
        log.push(`[${step.label ?? t.name}] ${result.diagnostics.join("; ") || "ok"}`);
        if (result.assertionPassed === false) {
          log.push(`  [warn] Assertion failed`);
        }
        currentDf = result.df;
      } catch (err) {
        log.push(`[${step.label ?? step.transformId}] ERROR: ${String(err)}`);
        if (options?.strict) {
          return { df: currentDf, log, failedStepId: step.id, failedError: String(err) };
        }
      }
    }

    return { df: currentDf, log };
  }

  /**
   * Re-fits only the listed step IDs, leaving other steps' fitted states untouched.
   * Useful when a user edits params of one step and wants to re-run from that point.
   * Data is threaded from the start; already-fitted steps before the first re-fit
   * step use their stored transform() results to feed into re-fit steps.
   */
  static async incrementalFit(
    pipeline: PreprocessingPipeline,
    df: DataFrame,
    stepsToRefit: string[],
    options?: PipelineRunOptions,
  ): Promise<PipelineRunResult> {
    const refitSet = new Set(stepsToRefit);
    const log: string[] = [];
    let currentDf = df;
    const fittedStates = { ...pipeline.fittedStates };

    for (const step of pipeline.steps) {
      if (!step.enabled) continue;
      try {
        const t = requireTransform(step.transformId);
        if (refitSet.has(step.id) || !fittedStates[step.id]) {
          // Re-fit this step
          const { result, state } = await fitStep(t, currentDf, step, options?.secondaryInputs);
          fittedStates[step.id] = {
            stepId: step.id,
            transformId: step.transformId,
            state: state as Record<string, unknown>,
            fittedAt: Date.now(),
            diagnostics: result.diagnostics,
          };
          log.push(`[${step.label ?? t.name}] (re-fitted) ${result.diagnostics.join("; ") || "ok"}`);
          currentDf = result.df;
        } else {
          // Apply existing fitted state
          if (t.trainingOnly) continue;
          const result = await transformStep(t, currentDf, step, fittedStates[step.id].state, options?.secondaryInputs);
          log.push(`[${step.label ?? t.name}] (cached) ${result.diagnostics.join("; ") || "ok"}`);
          currentDf = result.df;
        }
      } catch (err) {
        log.push(`[${step.label ?? step.transformId}] ERROR: ${String(err)}`);
        if (options?.strict) {
          return {
            pipeline: { ...pipeline, fittedStates, updatedAt: Date.now() },
            df: currentDf,
            log,
            failedStepId: step.id,
            failedError: String(err),
          };
        }
      }
    }

    return {
      pipeline: { ...pipeline, fittedStates, updatedAt: Date.now() },
      df: currentDf,
      log,
    };
  }
}
