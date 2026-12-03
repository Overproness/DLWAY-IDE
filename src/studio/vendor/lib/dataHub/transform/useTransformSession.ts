"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PipelineRunner, type StepNote } from "../../ml/preprocessing/pipeline";
import { getTransform } from "../../ml/preprocessing/registry";
import type { DataFrame, PipelineStep, PreprocessingPipeline, RecipeParameter } from "../../ml/preprocessing/types";
import { resolvePipeline, type ParameterIssue, type ParameterValues } from "./parameters";
import * as Session from "./session";
import type { TransformSession } from "./session";
import { compileSteps, type CompileStepsResult } from "./compileSql";
import { compileStepsWithMultiInput } from "./compileMultiInputSql";
import { compilePandasSteps, type CompilePandasResult } from "./codegen/pandas";
import { loadDatasetSource } from "./loadDatasetSource";
import type { EngineHandle } from "../engine/types";

/** A multiInput step's chosen secondary dataset lives in its own params — params is fully open
 *  (Record<string, unknown>), so this needs no change to PipelineStep or PreprocessingPipeline,
 *  the plan's own "Power Query recipe format, verbatim" shared with PrepFlow. Scoped to exactly
 *  one secondary dataset for both join and union in this first pass — join only ever needs one;
 *  union's own fitMulti/transformMulti already support N, but picking N in the UI is deferred. */
export function getSecondaryDatasetId(step: PipelineStep): string | undefined {
  return (step.params as { secondaryDatasetId?: string }).secondaryDatasetId;
}

/** Rows of the second table of a join or append that a preview (and the forms that describe it) read. Apply always uses the whole table. */
export const SECOND_TABLE_PREVIEW_ROWS = 20_000;

/** Resolves every enabled multiInput step's secondary dataset (if one is picked) into a sample
 *  DataFrame, keyed by step id — PipelineRunner.fitTransform's own secondaryInputs shape. A step
 *  with multiInput:true but no secondaryDatasetId picked yet, or whose dataset fails to resolve,
 *  is left out of the map entirely: fitStep's own "needs a secondary input configured" error then
 *  surfaces it exactly like any other failed step, through the same strict-mode path already
 *  wired to AppliedStepsList — no separate error channel needed for this case. */
export async function resolveSecondaryInputs(
  steps: PipelineStep[],
  projectId: string,
  engine: EngineHandle,
  sampleRows: number,
): Promise<Record<string, DataFrame[]>> {
  const secondaryInputs: Record<string, DataFrame[]> = {};
  for (const step of steps) {
    if (!step.enabled) continue;
    const t = getTransform(step.transformId);
    if (!t?.multiInput) continue;
    const datasetId = getSecondaryDatasetId(step);
    if (!datasetId) continue;
    // The second table is read further than the preview's own rows: a join against its first few hundred rows would find almost no partners.
    const source = await loadDatasetSource(projectId, datasetId, engine, Math.max(sampleRows, SECOND_TABLE_PREVIEW_ROWS)).catch(() => null);
    if (source) secondaryInputs[step.id] = [source.sampleDf];
  }
  return secondaryInputs;
}

const DEBOUNCE_MS = 200;

export interface UseTransformSessionResult {
  session: TransformSession;
  /** The live-fitted preview DataFrame for the current step prefix — null until the first fit
   *  resolves (or forever, if baseSampleDf itself is null). */
  previewDf: DataFrame | null;
  previewLog: string[];
  /** What each step of the preview said about its own run, by step id (see StepNote). */
  previewStepNotes: Record<string, StepNote>;
  previewError: string | null;
  isPreviewLoading: boolean;
  /** The step PipelineRunner's strict-mode fit failed on, or null when the last fit succeeded
   *  (or hasn't run yet). Drives AppliedStepsList's red-step indicator. */
  previewFailedStepId: string | null;
  previewFailedError: string | null;
  /** compileSteps() over the same prefix previewDf reflects — drives the fold indicator. */
  folding: CompileStepsResult;
  /** compilePandasSteps() over that same prefix — the Code Drawer's Python tab. Display-only:
   *  unlike folding.sql, this is never executed by executeRecipe. */
  pandas: CompilePandasResult;
  /** session.pipeline with every {{parameter}} substituted — what preview, folding and Apply run. */
  resolvedPipeline: PreprocessingPipeline;
  /** Current value of every declared parameter after defaults and coercion. */
  parameterValues: ParameterValues;
  parameterIssues: ParameterIssue[];
  setParameters(parameters: RecipeParameter[], renames?: Record<string, string>): void;
  setParameterValue(name: string, value: unknown): void;
  loadTemplate(template: PreprocessingPipeline): void;
  addStep(transformId: string, params: Record<string, unknown>, options?: { label?: string; atIndex?: number }): string;
  /** Appends several steps at once — the code drawer's "convert SQL to steps". */
  addSteps(specs: { transformId: string; params: Record<string, unknown>; label?: string }[]): void;
  /** Swaps the whole step list — the code drawer's "replace pipeline from edited SQL". */
  replaceSteps(specs: { transformId: string; params: Record<string, unknown>; label?: string }[]): void;
  removeStep(stepId: string): void;
  /** Removes the step at this position and every one after it, as one change. */
  removeStepsFrom(index: number): void;
  moveStep(stepId: string, toIndex: number): void;
  toggleStepEnabled(stepId: string): void;
  updateStepParams(stepId: string, params: Record<string, unknown>): void;
  renameStep(stepId: string, label: string): void;
  setPreviewAtStep(index: number | null): void;
  /** Go back to how the steps were before the last change, and forward again. */
  undo(): void;
  redo(): void;
  canUndo: boolean;
  canRedo: boolean;
  setPreviewMode(mode: TransformSession["previewMode"]): void;
  /** Runs the preview again from the source, as if a step had changed (the second table of a join may have been updated, for one). */
  refreshPreview(): void;
}

/** Wires session.ts's pure state machine into React state, plus the plan's preview loop: on any
 *  session change, debounce 200ms then PipelineRunner.fitTransform(pipelineUpToPreview(session),
 *  baseSampleDf). A late-resolving fit whose pipeline has since changed again is detected via a
 *  ref (not setSession's updater — that's for computing next state, not running side effects)
 *  and its result is discarded rather than applied.
 *
 *  `baseTableSql` is only used to compute the fold indicator (compileSteps is pure/instant, no
 *  network); actually *running* the folded SQL is executeRecipe's job at Apply time, not this
 *  hook's — the live preview always runs in JS against the sample, matching the plan's preview
 *  loop exactly ("PipelineRunner.fitTransform(pipelineUpTo(previewAtStep), sampleDf)"). */
export function useTransformSession(
  initial: { recipeId: string; datasetId: string; baseVersionId: string; pipeline?: PreprocessingPipeline },
  baseSampleDf: DataFrame | null,
  baseTableSql: string,
  /** projectId/engine are only used to resolve multiInput steps' secondary datasets for preview
   *  (loadDatasetSource) — a session with no join/union steps never touches either. */
  projectId: string,
  engine: EngineHandle,
): UseTransformSessionResult {
  const [session, setSession] = useState<TransformSession>(() => Session.createSession(initial));
  const [previewDf, setPreviewDf] = useState<DataFrame | null>(null);
  const [previewLog, setPreviewLog] = useState<string[]>([]);
  const [previewStepNotes, setPreviewStepNotes] = useState<Record<string, StepNote>>({});
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [isPreviewLoading, setIsPreviewLoading] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);
  // Distinct from previewError (a thrown exception outside PipelineRunner's own per-step try/
  // catch, e.g. a bad baseSampleDf): this is PipelineRunner.fitTransform's own strict-mode
  // failedStepId — a step that threw internally and was *not* swallowed, so AppliedStepsList can
  // show exactly that step red instead of the generic "something's wrong" previewError banner.
  const [previewFailedStepId, setPreviewFailedStepId] = useState<string | null>(null);
  const [previewFailedError, setPreviewFailedError] = useState<string | null>(null);

  // Mirrors the latest session for the debounced effect's async callbacks to read — assigned in
  // an effect (post-render), not the render body itself: React Compiler's react-hooks/refs rule
  // flags an unconditional ref write during render as unsafe, even for this "always up to date"
  // pattern. Ordering relative to the preview effect below doesn't matter: this ref only needs to
  // be correct by the time an async callback reads it, long after every effect from the
  // triggering commit has already run.
  const sessionRef = useRef(session);
  useEffect(() => {
    sessionRef.current = session;
  });

  // The instant, sync fold — correct for every pipeline with no join/union step, and what drives
  // `folding` immediately on every keystroke (no debounce wait), exactly as before this hook knew
  // how to fold those two transforms at all. `multiInputFolding` is compileStepsWithMultiInput's
  // engine-aware upgrade, computed in the debounced effect below (it needs a live schema probe, so
  // it can't run synchronously in the render body) and only trusted when its `version` matches the
  // session's *current* pipeline version — a stale result from a since-superseded edit is ignored
  // in favor of falling back to the always-fresh sync value instead of showing something stale.
  // Resolved once per pipeline/value change. resolvePipeline returns the very same pipeline object
  // when nothing references a parameter, so recipes without parameters behave exactly as before.
  const resolved = useMemo(() => resolvePipeline(session.pipeline, session.parameterValues), [session.pipeline, session.parameterValues]);
  const resolvedSession = useMemo<TransformSession>(
    () => (resolved.pipeline === session.pipeline ? session : { ...session, pipeline: resolved.pipeline }),
    [session, resolved.pipeline],
  );

  const syncFolding = compileSteps(Session.pipelineUpToPreview(resolvedSession), baseTableSql);
  const [multiInputFolding, setMultiInputFolding] = useState<{ version: number; result: CompileStepsResult } | null>(null);
  const folding = multiInputFolding?.version === session.pipeline.version ? multiInputFolding.result : syncFolding;
  const pandas = compilePandasSteps(Session.pipelineUpToPreview(resolvedSession));

  useEffect(() => {
    const versionAtStart = resolvedSession.pipeline.version;
    const prefix = Session.pipelineUpToPreview(resolvedSession);

    const timer = setTimeout(() => {
      // compileStepsWithMultiInput resolves on the same tick (no real engine I/O) for a pipeline
      // with no join/union step, so this costs nothing extra in the common case — it only actually
      // round-trips the engine when a multiInput step's secondary dataset needs resolving/probing.
      compileStepsWithMultiInput(prefix, baseTableSql, { projectId, engine })
        .then((result) => {
          if (sessionRef.current.pipeline.version !== versionAtStart) return; // superseded
          setMultiInputFolding({ version: versionAtStart, result });
        })
        .catch(() => {}); // leave folding at its sync value on an unexpected probe failure

      if (!baseSampleDf) return;
      // Loading state flips only once the debounce window elapses and a fit actually starts —
      // deferred into the timer callback, not called synchronously here at the top of the effect
      // body, which react-hooks/set-state-in-effect flags as risking cascading renders.
      setIsPreviewLoading(true);
      const prefixPipeline: PreprocessingPipeline = { ...resolvedSession.pipeline, steps: prefix };
      resolveSecondaryInputs(prefix, projectId, engine, resolvedSession.sampleRows)
        .then((secondaryInputs) => {
          if (sessionRef.current.pipeline.version !== versionAtStart) return undefined; // superseded while loading
          return PipelineRunner.fitTransform(prefixPipeline, baseSampleDf, { strict: true, secondaryInputs });
        })
        .then((result) => {
          if (!result || sessionRef.current.pipeline.version !== versionAtStart) return; // superseded
          setPreviewDf(result.df);
          setPreviewLog(result.log);
          setPreviewStepNotes(result.stepNotes ?? {});
          setPreviewError(null);
          setPreviewFailedStepId(result.failedStepId ?? null);
          setPreviewFailedError(result.failedError ?? null);
          setSession((current) => Session.markClean(current, prefix.length));
        })
        .catch((err: unknown) => {
          if (sessionRef.current.pipeline.version !== versionAtStart) return;
          setPreviewError(err instanceof Error ? err.message : String(err));
        })
        .finally(() => {
          if (sessionRef.current.pipeline.version === versionAtStart) setIsPreviewLoading(false);
        });
    }, DEBOUNCE_MS);

    return () => clearTimeout(timer);
    // refreshTick only asks for another run
  }, [resolvedSession, baseSampleDf, baseTableSql, projectId, engine, refreshTick]);

  const addStep = useCallback<UseTransformSessionResult["addStep"]>((transformId, params, options) => {
    // The id is generated *before* setSession, not read back out of its updater afterward: in
    // this environment, a useState updater function does not run synchronously within the
    // setState() call that scheduled it (confirmed live — reproducible even with a plain
    // button, unrelated to TransformRibbon) — a real, if surprising, deviation from React's
    // usual contract for functional state updates. Reading a `let` mutated inside the updater
    // immediately after calling setSession always saw it still at its initial value, so the
    // ribbon's "add a step, then select it" never actually selected anything. Pre-generating the
    // id and passing it through options.stepId sidesteps the timing question entirely: the
    // caller already knows the id synchronously, with nothing to read back after the fact.
    const stepId = Session.genStepId();
    setSession((current) => Session.recordHistory(current, Session.addStep(current, transformId, params, { ...options, stepId }).session));
    return stepId;
  }, []);

  const addSteps = useCallback<UseTransformSessionResult["addSteps"]>((specs) => {
    setSession((current) => Session.recordHistory(current, Session.addSteps(current, specs).session));
  }, []);

  const replaceSteps = useCallback<UseTransformSessionResult["replaceSteps"]>((specs) => {
    setSession((current) => Session.recordHistory(current, Session.replaceSteps(current, specs).session));
  }, []);

  const removeStep = useCallback((stepId: string) => {
    setSession((current) => Session.recordHistory(current, Session.removeStep(current, stepId)));
  }, []);

  const removeStepsFrom = useCallback((index: number) => {
    setSession((current) => Session.recordHistory(current, Session.removeStepsFrom(current, index)));
  }, []);

  const moveStep = useCallback((stepId: string, toIndex: number) => {
    setSession((current) => Session.recordHistory(current, Session.moveStep(current, stepId, toIndex)));
  }, []);

  const toggleStepEnabled = useCallback((stepId: string) => {
    setSession((current) => Session.recordHistory(current, Session.toggleStepEnabled(current, stepId)));
  }, []);

  const updateStepParams = useCallback((stepId: string, params: Record<string, unknown>) => {
    setSession((current) => Session.recordHistory(current, Session.updateStepParams(current, stepId, params), `params:${stepId}`));
  }, []);

  const renameStep = useCallback((stepId: string, label: string) => {
    setSession((current) => Session.recordHistory(current, Session.renameStep(current, stepId, label), `label:${stepId}`));
  }, []);

  const setPreviewAtStep = useCallback((index: number | null) => {
    setSession((current) => Session.setPreviewAtStep(current, index));
  }, []);

  const setPreviewMode = useCallback((mode: TransformSession["previewMode"]) => {
    setSession((current) => Session.setPreviewMode(current, mode));
  }, []);

  const setParameters = useCallback((parameters: RecipeParameter[], renames?: Record<string, string>) => {
    setSession((current) => Session.recordHistory(current, Session.setParameters(current, parameters, renames), "parameters"));
  }, []);

  const setParameterValue = useCallback((name: string, value: unknown) => {
    setSession((current) => Session.recordHistory(current, Session.setParameterValue(current, name, value), `value:${name}`));
  }, []);

  const refreshPreview = useCallback(() => setRefreshTick((tick) => tick + 1), []);

  const undo = useCallback(() => setSession((current) => Session.undo(current)), []);
  const redo = useCallback(() => setSession((current) => Session.redo(current)), []);

  const loadTemplate = useCallback((template: PreprocessingPipeline) => {
    setSession((current) => Session.recordHistory(current, Session.loadTemplate(current, template)));
  }, []);

  return {
    session,
    previewDf,
    previewLog,
    previewStepNotes,
    previewError,
    isPreviewLoading,
    previewFailedStepId,
    previewFailedError,
    folding,
    pandas,
    resolvedPipeline: resolved.pipeline,
    parameterValues: resolved.values,
    parameterIssues: resolved.issues,
    setParameters,
    setParameterValue,
    loadTemplate,
    addStep,
    addSteps,
    replaceSteps,
    removeStep,
    removeStepsFrom,
    moveStep,
    toggleStepEnabled,
    updateStepParams,
    renameStep,
    setPreviewAtStep,
    setPreviewMode,
    refreshPreview,
    undo,
    redo,
    canUndo: Session.canUndo(session),
    canRedo: Session.canRedo(session),
  };
}
