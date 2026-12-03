// A search over a classical model from start to finish: check the graph, split the rows (never touching the test rows), score the settings the model
// has now as the number to beat, run the search in a pool of workers, and keep the study in the project after every trial.

import { CLASSICAL_ALGORITHM_TYPES } from "@/components/studio/builder/classicalCodeGenerator";
import type { BuilderNodeData } from "@/components/studio/builder/types";
import type { DatasetMLSchema } from "@/lib/dataHub/schema/mlSchema";
import { overfittingWarning, prepareTestFit, prepareTrialData, smallestClassInValidation, type ValidationPlan } from "./data";
import { ClassicalPool, defaultPoolSize, webWorkerFactory, type ClassicalWorkerFactory } from "./classicalWorker";
import { crossValidate, evaluateClassicalTrial, evaluateClassicalTrialWithStops, scoreOnTest } from "./classicalTrial";
import type { PauseGate } from "@/lib/jobs/pauseGate";
import type { PrunerKind } from "./pruner";
import { metricInfo, type TuneMetric } from "./metrics";
import { createOptunaSampler } from "./optuna";
import type { PythonSessionFactory, PythonWorkerFactory } from "./pythonSession";
import { newStudyId, saveStudy, type StudyRecord } from "./record";
import { classicalSpace, nothingToTune } from "./spaces";
import { bestTrial, describeStop, runStudy } from "./study";
import type { SearchSpace, Trial, TuneMethod } from "./types";

type Row = Record<string, unknown>;

/** Algorithms with no target to score a search against. */
const UNSUPERVISED = new Set(["kmeans", "density_estimation"]);

export interface ClassicalTuneJob {
  projectId: string;
  nodes: BuilderNodeData[];
  /** The algorithm node to tune; the only classical node when omitted. */
  nodeId?: string;
  target: string;
  dataset: { name: string; headers: readonly string[]; records: readonly Row[] };
  method: TuneMethod;
  metric: TuneMetric;
  maxTrials: number;
  timeBudgetMs?: number;
  patience?: number;
  plan: ValidationPlan;
  seed: number;
  /** What to search over; the algorithm's usual ranges when omitted. */
  space?: SearchSpace;
  concurrency?: number;
  /** Stop a trial that is clearly behind after a ninth, then a third, of the train rows: "median" (below the median of the earlier trials at that point) or "halving" (only the best
   *  third goes on). Off by default: a trial that goes the whole way costs 1.44 times as much for the extra looks. */
  stopEarly?: PrunerKind | "off";
  /** Lets the person pause the search between trials (the job centre's Pause button). */
  pause?: PauseGate;
  /** A study to go on with: its trials are kept and the search continues from them. */
  resume?: StudyRecord;
  modelGraphId?: string;
  mlSchema?: DatasetMLSchema;
  signal?: AbortSignal;
  /** Called with the study as it changes (after every trial). */
  onUpdate?: (study: StudyRecord) => void;
  workerFactory?: ClassicalWorkerFactory;
  /** Optuna only: where Python runs (the app's Pyodide worker unless a test supplies one). */
  pythonWorkerFactory?: PythonWorkerFactory;
  /** Optuna only: where its Python runs when not in the browser (the connected kernel). */
  pythonSession?: PythonSessionFactory;
  /** Said while a slow step starts (Python, the Optuna install). */
  onStatus?: (message: string) => void;
  /** Do not write the study to the project (a test without one). */
  keep?: boolean;
}

export type ClassicalTuneCheck = { ok: true; node: BuilderNodeData; space: SearchSpace } | { ok: false; message: string };

/** Whether the graph holds one classical algorithm that can be tuned, and the search space for it. */
export function checkClassicalTune(nodes: readonly BuilderNodeData[], nodeId?: string): ClassicalTuneCheck {
  const candidates = nodes.filter((n) => CLASSICAL_ALGORITHM_TYPES.has(n.type));
  if (candidates.length === 0) return { ok: false, message: "The graph has no classical-ML node to tune." };
  const node = nodeId ? candidates.find((n) => n.id === nodeId) : candidates[0];
  if (!node) return { ok: false, message: "That node is not a classical-ML algorithm." };
  if (!nodeId && candidates.length > 1) return { ok: false, message: `The graph has ${candidates.length} classical-ML nodes; only one can be tuned at a time.` };
  if (UNSUPERVISED.has(node.type)) return { ok: false, message: `"${node.type}" has no target column to score a search against.` };
  const nothing = nothingToTune(node.type, node.config);
  if (nothing) return { ok: false, message: nothing };
  return { ok: true, node, space: classicalSpace(node.type, node.config) };
}

const SAVE_EVERY_MS = 1500;

export async function runClassicalTune(job: ClassicalTuneJob): Promise<StudyRecord> {
  const checked = checkClassicalTune(job.nodes, job.nodeId);
  if (!checked.ok) throw new Error(checked.message);
  const { node } = checked;
  const space = job.space ?? checked.space;
  if (space.params.length === 0) throw new Error("There is nothing to search over: choose at least one setting.");
  const info = metricInfo(job.metric);
  const regression = info.task === "regression";
  // Cross-validation keeps the rows of a group together when the Schema editor says which column groups them.
  const groupColumn = job.mlSchema?.roles.find((r) => r.role === "group" && job.dataset.headers.includes(r.name))?.name;
  const data = prepareTrialData({ records: job.dataset.records, headers: job.dataset.headers, target: job.target, regression, seed: job.seed, plan: job.plan, groupColumn });

  const concurrency = Math.max(1, job.concurrency ?? defaultPoolSize());
  const pool = new ClassicalPool(concurrency, job.workerFactory ?? webWorkerFactory);
  const setup = { nodes: job.nodes, nodeId: node.id, target: job.target, metric: job.metric, seed: job.seed, data, pool, name: node.type, mlSchema: job.mlSchema, regression };
  const stopEarly = job.stopEarly && job.stopEarly !== "off" ? job.stopEarly : null;

  let study: StudyRecord = job.resume
    ? { ...job.resume, status: "running", stopped: undefined, finishedAt: undefined, message: undefined, maxTrials: job.maxTrials, space }
    : {
        id: newStudyId(),
        name: `${node.type.replace(/_/g, " ")}: ${job.method} search`,
        algorithm: node.type,
        engine: "classical",
        method: job.method,
        metric: job.metric,
        direction: info.direction,
        validation: data.description,
        seed: job.seed,
        maxTrials: job.maxTrials,
        ...(job.timeBudgetMs !== undefined ? { timeBudgetMs: job.timeBudgetMs } : {}),
        ...(job.patience !== undefined ? { patience: job.patience } : {}),
        space,
        trials: [],
        status: "running",
        best: null,
        datasetName: job.dataset.name,
        targetColumn: job.target,
        nodeId: node.id,
        ...(job.modelGraphId ? { modelGraphId: job.modelGraphId } : {}),
        startedAt: Date.now(),
      };

  let lastSaved = 0;
  const publish = (force = false): void => {
    job.onUpdate?.(study);
    if (job.keep === false) return;
    if (force || Date.now() - lastSaved >= SAVE_EVERY_MS) {
      lastSaved = Date.now();
      saveStudy(job.projectId, study, job.modelGraphId ? [job.modelGraphId] : []);
    }
  };

  try {
    publish(true);
    // The number to beat: the model as it is now.
    if (!study.baseline) {
      try {
        const value = await evaluateClassicalTrial(setup, {}, job.signal);
        study = { ...study, baseline: { value, params: Object.fromEntries(space.params.filter((p) => node.config[p.name] !== undefined).map((p) => [p.name, node.config[p.name]])) } };
        publish();
      } catch (err) {
        if (job.signal?.aborted) throw err;
        // A model that cannot be scored as it is will fail in every trial too; the search reports that.
      }
    }

    // Optuna lives in Python: start it, replay any earlier trials, and let it choose the settings.
    const sampler =
      job.method === "optuna"
        ? await createOptunaSampler({ space, seed: job.seed, direction: info.direction, previous: study.trials, signal: job.signal, onStatus: job.onStatus, workerFactory: job.pythonWorkerFactory, session: job.pythonSession?.() })
        : undefined;
    job.onStatus?.("");

    const result = await runStudy({
      sampler,
      space,
      method: job.method,
      direction: info.direction,
      seed: job.seed,
      maxTrials: job.maxTrials,
      timeBudgetMs: job.timeBudgetMs,
      patience: job.patience,
      concurrency,
      prune: stopEarly !== null,
      pruner: stopEarly ?? undefined,
      rungs: "every",
      previous: study.trials,
      signal: job.signal,
      pause: job.pause,
      evaluate: (params, ctx) => (stopEarly ? evaluateClassicalTrialWithStops(setup, params, ctx) : evaluateClassicalTrial(setup, params, ctx.signal)),
      onTrial: (_trial, all: readonly Trial[]) => {
        const best = bestTrial(all, info.direction);
        study = { ...study, trials: [...all], best: best ? { number: best.number, value: best.value as number, params: best.params } : null };
        publish();
      },
    });
    const best = result.best;
    // The best settings, scored once on the test rows no trial was scored on.
    let testScore: StudyRecord["testScore"];
    let testNote: string | undefined;
    if (best && result.stopped !== "cancelled" && result.stopped !== "failing") {
      const testFit = prepareTestFit({ records: job.dataset.records, headers: job.dataset.headers, target: job.target, regression });
      if (!testFit) testNote = "The data has no test rows, so there is no score on rows the search never saw.";
      else {
        try {
          testScore = { value: await scoreOnTest(setup, testFit, best.params, job.signal), rows: testFit.testRows, params: best.params };
        } catch (err) {
          if (job.signal?.aborted) throw err;
          testNote = `The best settings could not be scored on the test rows: ${err instanceof Error ? err.message : String(err)}`;
        }
      }
    }
    // With folds, the table of the best settings' score in each of them.
    let crossValidation: StudyRecord["crossValidation"];
    if (best && data.plan.kind !== "validation" && result.stopped !== "cancelled" && result.stopped !== "failing") {
      try {
        crossValidation = await crossValidate(setup, best.params, job.signal);
      } catch (err) {
        if (job.signal?.aborted) throw err;
      }
    }
    study = {
      ...study,
      trials: result.trials,
      best: best ? { number: best.number, value: best.value as number, params: best.params } : null,
      ...(crossValidation ? { crossValidation } : {}),
      ...(testScore ? { testScore } : {}),
      ...(testNote ? { testNote } : {}),
      ...(() => {
        const warning = overfittingWarning(result.trials.length, regression ? null : smallestClassInValidation(data, job.target));
        return warning ? { warning } : {};
      })(),
      status: result.stopped === "cancelled" || result.stopped === "failing" ? "stopped" : "done",
      stopped: result.stopped,
      finishedAt: Date.now(),
      message: result.stopped === "failing" ? `${describeStop(result.stopped, result.trials.length)} ${result.trials.find((t) => t.state === "failed")?.error ?? ""}`.trim() : describeStop(result.stopped, result.trials.length),
    };
    publish(true);
    return study;
  } catch (err) {
    study = { ...study, status: job.signal?.aborted ? "stopped" : "failed", stopped: job.signal?.aborted ? "cancelled" : undefined, finishedAt: Date.now(), message: err instanceof Error ? err.message : String(err) };
    publish(true);
    if (job.signal?.aborted) return study;
    throw err;
  } finally {
    pool.terminate();
  }
}

/** The score on the test rows of one set of settings (the model trained on the train rows); null when the data has no test rows. */
export async function scoreSettingsOnTest(job: Pick<ClassicalTuneJob, "nodes" | "target" | "dataset" | "metric" | "seed" | "plan" | "mlSchema" | "workerFactory" | "signal">, nodeId: string, params: Record<string, string | number | boolean>): Promise<number | null> {
  const regression = metricInfo(job.metric).task === "regression";
  const testFit = prepareTestFit({ records: job.dataset.records, headers: job.dataset.headers, target: job.target, regression });
  if (!testFit) return null;
  const data = prepareTrialData({ records: job.dataset.records, headers: job.dataset.headers, target: job.target, regression, seed: job.seed, plan: job.plan });
  const pool = new ClassicalPool(1, job.workerFactory ?? webWorkerFactory);
  try {
    return await scoreOnTest({ nodes: job.nodes, nodeId, target: job.target, metric: job.metric, seed: job.seed, data, pool, name: nodeId, mlSchema: job.mlSchema, regression }, testFit, params, job.signal);
  } finally {
    pool.terminate();
  }
}

/** The settings a person can apply to the node: the best trial's, as a patch for the node's configuration. */
export function bestPatch(study: Pick<StudyRecord, "best">): Record<string, string | number> | null {
  if (!study.best) return null;
  return Object.fromEntries(Object.entries(study.best.params).map(([k, v]) => [k, typeof v === "boolean" ? String(v) : v]));
}
