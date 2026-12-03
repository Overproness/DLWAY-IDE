// Pure state machine for the Transform window — no React, no store, no I/O. Every function takes
// a TransformSession and returns a new one; nothing here mutates its input. UI/store wiring
// (chunk 9's remaining work) is a thin layer on top of this, not intertwined with it.

import type { PipelineStep, PreprocessingPipeline, RecipeParameter } from "../../ml/preprocessing/types";
import { renameParameterReferences, type ParameterValues } from "./parameters";

export interface TransformSession {
  recipeId: string;
  datasetId: string;
  baseVersionId: string;
  /** Reused as-is — the same shape PrepFlow already fits/runs via PipelineRunner. */
  pipeline: PreprocessingPipeline;
  /** Time-travel cursor: preview as of this step index. null = the last *enabled* step. */
  previewAtStep: number | null;
  previewMode: "sample" | "full";
  /** Matches artboard 11a's stated preview size. */
  sampleRows: number;
  /** Earliest step index whose fitted output is stale and needs re-running. steps.length means
   *  "nothing dirty" (there is no step at that index). */
  dirtyFromStep: number;
  /** Values for the pipeline's parameters in this session. A parameter missing here uses its
   *  default. Kept off the pipeline so saving a template never bakes one run's values in. */
  parameterValues: ParameterValues;
  /** What Undo and Redo walk through: the steps as they were before each change. Absent until the first change. */
  history?: History;
}

/** The part of a session a change alters: the steps, the parameters and the preview position. */
export interface HistoryEntry {
  steps: PipelineStep[];
  parameters?: RecipeParameter[];
  parameterValues: ParameterValues;
  previewAtStep: number | null;
}

export interface History {
  past: HistoryEntry[];
  future: HistoryEntry[];
  /** The last change that was recorded, so typing in one setting is one undo step and not one per keystroke. */
  last?: { key: string; at: number };
}

/** How many changes Undo can walk back. */
export const HISTORY_LIMIT = 100;
/** Changes of the same kind to the same thing closer together than this are one undo step. */
export const HISTORY_COALESCE_MS = 800;

/** The minimal spec for a step to be created — shared by addSteps/replaceSteps (the code
 *  drawer's SQL→steps) and by a pre-seeded initial pipeline (ProfileView's "Fix in Transform"). */
export interface StepSpec {
  transformId: string;
  params: Record<string, unknown>;
  label?: string;
}

const DEFAULT_SAMPLE_ROWS = 10_000;

function now(): number {
  return Date.now();
}

/** Exported so a caller that needs to know a new step's id *before* the state update actually
 *  lands (see useTransformSession.ts's addStep) can generate it up front and pass it through
 *  options.stepId, rather than reading it back out of addStep()'s return value. */
export function genStepId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return `step-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export function createSession(input: {
  recipeId: string;
  datasetId: string;
  baseVersionId: string;
  pipeline?: PreprocessingPipeline;
  sampleRows?: number;
  parameterValues?: ParameterValues;
}): TransformSession {
  const pipeline: PreprocessingPipeline = input.pipeline ?? {
    id: input.recipeId,
    name: "Untitled recipe",
    steps: [],
    fittedStates: {},
    version: 1,
    createdAt: now(),
    updatedAt: now(),
  };
  return {
    recipeId: input.recipeId,
    datasetId: input.datasetId,
    baseVersionId: input.baseVersionId,
    pipeline,
    previewAtStep: null,
    previewMode: "sample",
    sampleRows: input.sampleRows ?? DEFAULT_SAMPLE_ROWS,
    dirtyFromStep: pipeline.steps.length,
    parameterValues: input.parameterValues ?? {},
  };
}

/** Builds a fresh PreprocessingPipeline from step specs — for a caller that wants to open a
 *  session pre-populated (ProfileView's "Fix in Transform"). Every step enabled; ids generated. */
export function pipelineFromSpecs(specs: StepSpec[]): PreprocessingPipeline {
  const ts = now();
  return {
    id: genStepId(),
    name: "Untitled recipe",
    steps: specs.map((s) => ({
      id: genStepId(),
      transformId: s.transformId,
      params: s.params,
      enabled: true,
      ...(s.label ? { label: s.label } : {}),
    })),
    fittedStates: {},
    version: 1,
    createdAt: ts,
    updatedAt: ts,
  };
}

function lastEnabledIndex(steps: PipelineStep[]): number {
  for (let i = steps.length - 1; i >= 0; i--) {
    if (steps[i].enabled) return i;
  }
  return -1;
}

function withPipeline(session: TransformSession, steps: PipelineStep[], dirtyFrom: number): TransformSession {
  return {
    ...session,
    pipeline: { ...session.pipeline, steps, version: session.pipeline.version + 1, updatedAt: now() },
    dirtyFromStep: Math.min(session.dirtyFromStep, dirtyFrom),
  };
}

function findIndex(steps: PipelineStep[], stepId: string): number {
  return steps.findIndex((s) => s.id === stepId);
}

/** Appends (or inserts at `atIndex`) a new step. Returns the id so the caller can immediately
 *  select/focus it without a second lookup. */
export function addStep(
  session: TransformSession,
  transformId: string,
  params: Record<string, unknown>,
  options?: { label?: string; atIndex?: number; stepId?: string },
): { session: TransformSession; stepId: string } {
  const step: PipelineStep = {
    id: options?.stepId ?? genStepId(),
    transformId,
    params,
    enabled: true,
    changedAt: Date.now(),
    ...(options?.label ? { label: options.label } : {}),
  };
  const steps = [...session.pipeline.steps];
  const insertAt = options?.atIndex ?? steps.length;
  steps.splice(insertAt, 0, step);
  return { session: withPipeline(session, steps, insertAt), stepId: step.id };
}

/** Appends several steps in one shot (each in order), used by the code drawer's "convert SQL to
 *  steps". Returns the ids in the same order. */
export function addSteps(
  session: TransformSession,
  specs: StepSpec[],
): { session: TransformSession; stepIds: string[] } {
  let next = session;
  const stepIds: string[] = [];
  for (const spec of specs) {
    const res = addStep(next, spec.transformId, spec.params, { label: spec.label });
    next = res.session;
    stepIds.push(res.stepId);
  }
  return { session: next, stepIds };
}

/** Swaps the whole step list for a fresh set — the code drawer's "replace pipeline from edited
 *  SQL". Every fitted state is dropped (none of the old steps survive) and previewAtStep resets
 *  to null (last enabled). Dirty from 0 — the entire pipeline is new. */
export function replaceSteps(
  session: TransformSession,
  specs: StepSpec[],
): { session: TransformSession; stepIds: string[] } {
  const steps: PipelineStep[] = specs.map((spec) => ({
    id: genStepId(),
    transformId: spec.transformId,
    params: spec.params,
    enabled: true,
    ...(spec.label ? { label: spec.label } : {}),
  }));
  return {
    session: {
      ...session,
      pipeline: { ...session.pipeline, steps, fittedStates: {}, version: session.pipeline.version + 1, updatedAt: now() },
      previewAtStep: null,
      dirtyFromStep: 0,
    },
    stepIds: steps.map((s) => s.id),
  };
}

export function removeStep(session: TransformSession, stepId: string): TransformSession {
  const idx = findIndex(session.pipeline.steps, stepId);
  if (idx < 0) return session;
  const steps = session.pipeline.steps.filter((s) => s.id !== stepId);
  const fittedStates = { ...session.pipeline.fittedStates };
  delete fittedStates[stepId];
  const withoutStep = withPipeline(session, steps, idx);
  // previewAtStep is a plain index into the (now-shorter) array; clamp so it never points past
  // the end, and falls back to "last enabled step" (null) if the array is now empty.
  const clampedPreview = withoutStep.previewAtStep === null ? null : Math.min(withoutStep.previewAtStep, steps.length - 1);
  const previewAtStep = clampedPreview !== null && clampedPreview < 0 ? null : clampedPreview;
  return { ...withoutStep, pipeline: { ...withoutStep.pipeline, fittedStates }, previewAtStep };
}

/** Removes the step at `index` and every step after it: the way back to how the recipe was before that step, in one change. */
export function removeStepsFrom(session: TransformSession, index: number): TransformSession {
  if (index < 0 || index >= session.pipeline.steps.length) return session;
  const steps = session.pipeline.steps.slice(0, index);
  const fittedStates = { ...session.pipeline.fittedStates };
  for (const step of session.pipeline.steps.slice(index)) delete fittedStates[step.id];
  const shortened = withPipeline(session, steps, index);
  const previewAtStep = shortened.previewAtStep === null ? null : Math.min(shortened.previewAtStep, steps.length - 1);
  return { ...shortened, pipeline: { ...shortened.pipeline, fittedStates }, previewAtStep: previewAtStep !== null && previewAtStep < 0 ? null : previewAtStep };
}

/** Moves the step to `toIndex` (clamped to the valid range). Dirty-marks from the earlier of the
 *  two positions, since everything between them changes its upstream input. */
export function moveStep(session: TransformSession, stepId: string, toIndex: number): TransformSession {
  const steps = [...session.pipeline.steps];
  const fromIndex = findIndex(steps, stepId);
  if (fromIndex < 0) return session;
  const clamped = Math.max(0, Math.min(toIndex, steps.length - 1));
  if (clamped === fromIndex) return session;
  const [moved] = steps.splice(fromIndex, 1);
  steps.splice(clamped, 0, moved);
  return withPipeline(session, steps, Math.min(fromIndex, clamped));
}

export function toggleStepEnabled(session: TransformSession, stepId: string): TransformSession {
  const idx = findIndex(session.pipeline.steps, stepId);
  if (idx < 0) return session;
  const steps = session.pipeline.steps.map((s) => (s.id === stepId ? { ...s, enabled: !s.enabled } : s));
  return withPipeline(session, steps, idx);
}

export function updateStepParams(session: TransformSession, stepId: string, params: Record<string, unknown>): TransformSession {
  const idx = findIndex(session.pipeline.steps, stepId);
  if (idx < 0) return session;
  const steps = session.pipeline.steps.map((s) => (s.id === stepId ? { ...s, params: { ...s.params, ...params }, changedAt: Date.now() } : s));
  return withPipeline(session, steps, idx);
}

export function renameStep(session: TransformSession, stepId: string, label: string): TransformSession {
  const idx = findIndex(session.pipeline.steps, stepId);
  if (idx < 0) return session;
  const steps = session.pipeline.steps.map((s) => (s.id === stepId ? { ...s, label } : s));
  // A label is display-only — it doesn't change what any step computes, so this alone doesn't
  // need a re-fit.
  return { ...session, pipeline: { ...session.pipeline, steps, version: session.pipeline.version + 1, updatedAt: now() } };
}

/** Sets the time-travel cursor. Clamped into range; null (the default) always means "last
 *  enabled step", which stays correct automatically as steps are added/removed. */
export function setPreviewAtStep(session: TransformSession, index: number | null): TransformSession {
  if (index === null) return { ...session, previewAtStep: null };
  const clamped = Math.max(0, Math.min(index, session.pipeline.steps.length - 1));
  return { ...session, previewAtStep: clamped };
}

export function setPreviewMode(session: TransformSession, mode: TransformSession["previewMode"]): TransformSession {
  return { ...session, previewMode: mode };
}

export function setSampleRows(session: TransformSession, sampleRows: number): TransformSession {
  return { ...session, sampleRows: Math.max(1, Math.trunc(sampleRows)) };
}

/** The step prefix to actually run for the current preview position — steps.slice(0, idx + 1),
 *  per the plan ("no extra machinery"). Disabled steps stay in the prefix (PipelineRunner itself
 *  skips them) so their position in the list is preserved for re-enabling. */
export function pipelineUpToPreview(session: TransformSession): PipelineStep[] {
  const idx = session.previewAtStep ?? lastEnabledIndex(session.pipeline.steps);
  if (idx < 0) return [];
  return session.pipeline.steps.slice(0, idx + 1);
}

/** Call after a successful re-fit (PipelineRunner.fitTransform resolved) to clear the dirty
 *  marker for the steps it covered. This trusts the caller to have already checked the fit is
 *  still current — compare `session.pipeline.version` at fit-start vs. fit-resolution time, and
 *  discard (don't call this) a result computed against a version that's since changed. Baking
 *  that check in here would need the fit's *own* starting version threaded through, which the
 *  caller already has for free and this function doesn't. */
export function markClean(session: TransformSession, fittedThroughStepCount: number): TransformSession {
  if (session.dirtyFromStep === fittedThroughStepCount) return session;
  return { ...session, dirtyFromStep: fittedThroughStepCount };
}

/** Replaces the parameter list. `renames` (old → new) rewrites every {{old}} reference in the
 *  steps and carries the session value across. Everything re-fits: any step may use a parameter. */
export function setParameters(
  session: TransformSession,
  parameters: RecipeParameter[],
  renames: Record<string, string> = {},
): TransformSession {
  let steps = session.pipeline.steps;
  const parameterValues = { ...session.parameterValues };
  for (const [from, to] of Object.entries(renames)) {
    if (from === to) continue;
    steps = renameParameterReferences(steps, from, to);
    if (from in parameterValues) {
      parameterValues[to] = parameterValues[from];
      delete parameterValues[from];
    }
  }
  const kept = new Set(parameters.map((p) => p.name));
  for (const name of Object.keys(parameterValues)) if (!kept.has(name)) delete parameterValues[name];
  return {
    ...session,
    pipeline: { ...session.pipeline, steps, parameters, version: session.pipeline.version + 1, updatedAt: now() },
    parameterValues,
    dirtyFromStep: 0,
  };
}

export function setParameterValue(session: TransformSession, name: string, value: unknown): TransformSession {
  const parameterValues = { ...session.parameterValues };
  if (value === undefined) delete parameterValues[name];
  else parameterValues[name] = value;
  return {
    ...session,
    parameterValues,
    // A value change alters what the steps compute, so it bumps the version like a params edit.
    pipeline: { ...session.pipeline, version: session.pipeline.version + 1, updatedAt: now() },
    dirtyFromStep: 0,
  };
}

/** Starts from a saved template: its steps (fresh ids) and parameters; values reset to defaults. */
export function loadTemplate(session: TransformSession, template: PreprocessingPipeline): TransformSession {
  const idMap = new Map<string, string>();
  const steps = template.steps.map((s) => {
    const id = genStepId();
    idMap.set(s.id, id);
    return { ...s, id, validationErrors: undefined };
  });
  return {
    ...session,
    pipeline: {
      ...session.pipeline,
      name: template.name,
      steps,
      parameters: template.parameters ? template.parameters.map((p) => ({ ...p })) : undefined,
      targetColumns: template.targetColumns,
      fittedStates: {},
      version: session.pipeline.version + 1,
      updatedAt: now(),
    },
    parameterValues: {},
    previewAtStep: null,
    dirtyFromStep: 0,
  };
}

export function isDirty(session: TransformSession): boolean {
  return session.dirtyFromStep < session.pipeline.steps.length;
}

// ---- undo and redo ----------------------------------------------------------------------------------------------------------------------

const snapshot = (session: TransformSession): HistoryEntry => ({
  steps: session.pipeline.steps,
  parameters: session.pipeline.parameters,
  parameterValues: session.parameterValues,
  previewAtStep: session.previewAtStep,
});

const emptyHistory = (): History => ({ past: [], future: [] });

/** Records `next` as a change made to `prev`, so Undo can come back to `prev`. A change that leaves the steps and parameters as they were (moving the
 *  preview cursor) is not recorded. `key` names the kind of change and what it touched ("params:step-3"): a second change with the same key within a
 *  moment replaces the first instead of adding another undo step. A new change clears Redo. */
export function recordHistory(prev: TransformSession, next: TransformSession, key?: string, at: number = now()): TransformSession {
  if (prev.pipeline.steps === next.pipeline.steps && prev.pipeline.parameters === next.pipeline.parameters && prev.parameterValues === next.parameterValues) return next;
  const history = prev.history ?? emptyHistory();
  if (key && history.last?.key === key && at - history.last.at < HISTORY_COALESCE_MS && history.past.length > 0) {
    return { ...next, history: { past: history.past, future: [], last: { key, at } } };
  }
  const past = [...history.past, snapshot(prev)].slice(-HISTORY_LIMIT);
  return { ...next, history: { past, future: [], ...(key ? { last: { key, at } } : {}) } };
}

export const canUndo = (session: TransformSession): boolean => (session.history?.past.length ?? 0) > 0;
export const canRedo = (session: TransformSession): boolean => (session.history?.future.length ?? 0) > 0;

function restore(session: TransformSession, entry: HistoryEntry, history: History): TransformSession {
  const steps = entry.steps;
  const kept = new Set(steps.map((st) => st.id));
  const fittedStates = Object.fromEntries(Object.entries(session.pipeline.fittedStates).filter(([id]) => kept.has(id)));
  return {
    ...session,
    pipeline: { ...session.pipeline, steps, parameters: entry.parameters, fittedStates, version: session.pipeline.version + 1, updatedAt: now() },
    parameterValues: entry.parameterValues,
    previewAtStep: entry.previewAtStep === null ? null : Math.max(0, Math.min(entry.previewAtStep, steps.length - 1)),
    // Everything after the change is stale; the steps may have changed anywhere.
    dirtyFromStep: 0,
    history,
  };
}

/** Goes back to how the steps were before the last change. */
export function undo(session: TransformSession): TransformSession {
  const history = session.history;
  if (!history || history.past.length === 0) return session;
  const past = history.past.slice(0, -1);
  const entry = history.past[history.past.length - 1];
  return restore(session, entry, { past, future: [snapshot(session), ...history.future].slice(0, HISTORY_LIMIT) });
}

/** Does again what Undo took back. */
export function redo(session: TransformSession): TransformSession {
  const history = session.history;
  if (!history || history.future.length === 0) return session;
  const [entry, ...future] = history.future;
  return restore(session, entry, { past: [...history.past, snapshot(session)].slice(-HISTORY_LIMIT), future });
}
