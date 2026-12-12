// A pipeline's steps run in the data engine, with what each one learns kept as the pipeline keeps it (`fittedStates`): the other half of plan 19 P step 4b (docs/native-port/19).
// A step that learns from the rows (a mean, the categories of a column, the bounds of a percentile) is folded by lib/dataHub/transform/foldFit.ts, which answers with the state the
// step in memory would have kept (`FoldResult.state`); a step that learns nothing from values is stateless, and its state (what its `fit` says of the table's columns and its settings) is
// read by running `fit` on a table with no rows. A step that learns from the rows and has no folder that says what it learned does not run here: its state would be lost.
//
// Two runs, as PipelineRunner has them:
//  - `fitStepsOnEngine`: each step is folded onto the query so far, learning from the rows that reach it (the train rows: the caller passes only those) -> the query of the result
//    and `fittedStates`, the same as PipelineRunner.fitTransform leaves in `pipeline.fittedStates`;
//  - `applyStepsOnEngine`: the steps of a fitted pipeline written onto another table with what they learned (PipelineRunner.transform): nothing is learned again, so the held-out rows
//    never touch the numbers.

import type { EngineHandle } from "../engine/types";
import { getTransform } from "../../ml/preprocessing/registry";
import type { FittedStepState, PipelineStep } from "../../ml/preprocessing/types";
import { foldStep, type FoldResult } from "./compileSql";
import { foldTypedStep } from "./compileTypedSql";
import { engineResultToDataFrame } from "./loadDatasetSource";

export interface EngineFitFailure {
  stepId: string;
  /** The step as the person sees it. */
  label: string;
  reason: string;
}

export type EngineFitResult =
  | { ok: true; /** A complete SELECT: the rows after every step. */ sql: string; fittedStates: Record<string, FittedStepState> }
  | { ok: false; failure: EngineFitFailure };

const labelOf = (step: PipelineStep): string => step.label || getTransform(step.transformId)?.name || step.transformId;

/** A step folded: the learned-state folders first (with a state to write in when `given` is one), then the plain ones. Null when it does not fold. */
async function foldOne(engine: EngineHandle, step: PipelineStep, fromSql: string, given?: Record<string, unknown>): Promise<FoldResult | null> {
  const typed = await foldTypedStep(step, fromSql, engine, given);
  if (typed !== undefined) return typed;
  return foldStep(fromSql, step);
}

/** What a step that learns nothing from values keeps as its state: its `fit` over the columns of the table with no rows in it. Null when it cannot be told. */
async function stateWithoutRows(engine: EngineHandle, step: PipelineStep, fromSql: string): Promise<Record<string, unknown> | null> {
  const transform = getTransform(step.transformId);
  if (!transform || transform.fitsOnTrainRows || transform.fitAsync || transform.multiInput || transform.resamplesRows) return null;
  try {
    const empty = engineResultToDataFrame(await engine.query(`SELECT * FROM (${fromSql}) AS fit_schema LIMIT 0`));
    return (transform.fit(empty, step.params as never) ?? {}) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function refusal(step: PipelineStep, why: string): EngineFitResult {
  return { ok: false, failure: { stepId: step.id, label: labelOf(step), reason: why } };
}

const NOT_FOLDED = "runs in the page, not in SQL";

/** The enabled steps run in the engine over `fromSql` (the rows they learn from), each learning from what reaches it. */
export async function fitStepsOnEngine(engine: EngineHandle, steps: PipelineStep[], fromSql: string): Promise<EngineFitResult> {
  let sql = fromSql;
  const fittedStates: Record<string, FittedStepState> = {};
  for (const step of steps) {
    if (!step.enabled) continue;
    const transform = getTransform(step.transformId);
    if (!transform) return refusal(step, "is not a step this version knows");
    // A step that only makes sense on the training rows (a resampler) works on rows it makes up, which SQL does not.
    if (transform.trainingOnly || transform.resamplesRows || transform.multiInput) return refusal(step, transform.multiInput ? "reads more than one table" : "changes the rows it learns from (a resampler)");
    const folded = await foldOne(engine, step, sql);
    if (!folded) return refusal(step, NOT_FOLDED);
    const state = folded.state ?? (await stateWithoutRows(engine, step, sql));
    if (!state) return refusal(step, "learns from the rows, and its SQL does not say what it learned");
    fittedStates[step.id] = { stepId: step.id, transformId: step.transformId, state, fittedAt: Date.now(), diagnostics: [] };
    sql = folded.sql;
  }
  return { ok: true, sql, fittedStates };
}

/** The enabled steps of a fitted pipeline written onto `fromSql` with the state each kept (PipelineRunner.transform: steps that are training-only are skipped). */
export async function applyStepsOnEngine(engine: EngineHandle, steps: PipelineStep[], fittedStates: Record<string, FittedStepState>, fromSql: string): Promise<EngineFitResult> {
  let sql = fromSql;
  for (const step of steps) {
    if (!step.enabled) continue;
    const transform = getTransform(step.transformId);
    if (!transform) return refusal(step, "is not a step this version knows");
    if (transform.trainingOnly) continue;
    if (transform.multiInput) return refusal(step, "reads more than one table");
    const kept = fittedStates[step.id];
    if (!kept) return refusal(step, "has no fitted state");
    const folded = await foldOne(engine, step, sql, kept.state);
    if (!folded) return refusal(step, NOT_FOLDED);
    sql = folded.sql;
  }
  return { ok: true, sql, fittedStates };
}
