// A search over a neural network built in Model Builder: the settings come from the graph (the optimizer's learning rate, each hidden Dense layer's units,
// each Dropout's rate) and the training settings (epochs, batch size). Each trial trains the graph in the TF.js worker with those settings, on the train
// rows, and is scored by the validation loss or accuracy after its last epoch. The test rows are never given to the worker.
//
// A trial reports its score after every epoch, so a trial that is clearly behind the others is stopped (median pruning) and its time goes to a new one.
// Trials run one at a time: a network takes the GPU for itself.

import type { BuilderNodeData, Connection } from "@/components/studio/builder/types";
import type { DatasetMLSchema } from "@/lib/dataHub/schema/mlSchema";
import { checkGraphTrainable, planTraining, type SavedModelGraph } from "@/lib/pipelines/ml/trainingPlan";
import { isTransientTfjsFailure, runInTfjsWorker, TfjsRunCancelled } from "@/lib/pipelines/ml/tfjsRun";
import type { TfjsWorkerLike } from "@/lib/runtime/tfjsClient";
import { overfittingWarning, prepareTestFit, prepareTrialData, smallestClassInValidation, type Fit, type ValidationPlan } from "./data";
import { metricInfo, type TuneMetric } from "./metrics";
import { newStudyId, saveStudy, type StudyRecord } from "./record";
import type { PauseGate } from "@/lib/jobs/pauseGate";
import type { PrunerKind } from "./pruner";
import { bestTrial, describeStop, runStudy, type TrialContext, type TrialOutcome } from "./study";
import type { ParamSpec, Params, SearchSpace, Trial, TuneMethod } from "./types";
import { createOptunaSampler } from "./optuna";
import type { PythonSessionFactory, PythonWorkerFactory } from "./pythonSession";

type Row = Record<string, unknown>;

const OPTIMIZERS = new Set(["adam", "adamw", "sgd", "rmsprop"]);
const BATCH_SIZES = [16, 32, 64, 128, 256];

/** The key of a setting that belongs to a node: `<node id>.<config key>`. Training settings are `training.epochs` and `training.batchSize`. */
export const nodeKey = (nodeId: string, key: string): string => `${nodeId}.${key}`;

export interface NeuralGraph {
  nodes: BuilderNodeData[];
  connections: Connection[];
  training: { epochs?: number; batchSize?: number; modelName?: string; shuffle?: boolean; earlyStoppingEnabled?: boolean; earlyStoppingPatience?: number };
}

/** The settings worth searching in a graph. The last Dense layer is left alone: its size is the number of classes. */
export function neuralSpace(graph: NeuralGraph): SearchSpace {
  const params: ParamSpec[] = [];
  const optimizer = graph.nodes.find((n) => OPTIMIZERS.has(n.type));
  if (optimizer) params.push({ kind: "float", name: nodeKey(optimizer.id, "lr"), label: "Learning rate", min: 1e-5, max: 0.1, log: true });
  params.push({ kind: "categorical", name: "training.batchSize", label: "Batch size", choices: BATCH_SIZES });
  params.push({ kind: "int", name: "training.epochs", label: "Epochs", min: 3, max: 40 });
  // Hidden layers in the order they sit in the graph: those with a successor Dense are hidden.
  const dense = graph.nodes.filter((n) => n.type === "dense");
  const lastDense = lastLayerId(graph);
  dense.filter((n) => n.id !== lastDense).forEach((n, i) => params.push({ kind: "int", name: nodeKey(n.id, "units"), label: `Dense ${i + 1} units`, min: 4, max: 256, log: true }));
  graph.nodes.filter((n) => n.type === "dropout").forEach((n, i) => params.push({ kind: "float", name: nodeKey(n.id, "p"), label: `Dropout ${i + 1} rate`, min: 0, max: 0.6 }));
  return { params };
}

/** What each setting of the space is in the graph now (the settings a search has to beat). A setting the graph does not state is left out. */
export function currentSettings(graph: NeuralGraph, space: SearchSpace): Params {
  const out: Params = {};
  for (const spec of space.params) {
    if (spec.name === "training.epochs") out[spec.name] = graph.training.epochs ?? 10;
    else if (spec.name === "training.batchSize") out[spec.name] = graph.training.batchSize ?? 32;
    else {
      const dot = spec.name.lastIndexOf(".");
      const value = graph.nodes.find((n) => n.id === spec.name.slice(0, dot))?.config[spec.name.slice(dot + 1)];
      if (value !== undefined) out[spec.name] = typeof value === "number" ? value : Number(value);
    }
  }
  return out;
}

/** The id of the layer the graph ends with, following the connections from the node nothing leads out of. */
function lastLayerId(graph: NeuralGraph): string | null {
  const layers = graph.nodes.filter((n) => n.type !== "input" && n.type !== "output" && !OPTIMIZERS.has(n.type) && !/_loss$|^cross_entropy$|^comment$|^group_box$/.test(n.type));
  const hasSuccessor = new Set(graph.connections.filter((c) => layers.some((l) => l.id === c.toNode)).map((c) => c.fromNode));
  const tails = layers.filter((n) => !hasSuccessor.has(n.id));
  return (tails[tails.length - 1] ?? layers[layers.length - 1])?.id ?? null;
}

export type NeuralCheck = { ok: true; space: SearchSpace } | { ok: false; message: string };

export async function checkNeuralTune(graph: NeuralGraph): Promise<NeuralCheck> {
  if (graph.nodes.length === 0) return { ok: false, message: "The canvas is empty." };
  const trainable = await checkGraphTrainable({ nodes: graph.nodes, connections: graph.connections, training: graph.training } as SavedModelGraph);
  if (!trainable.ok) return { ok: false, message: trainable.message };
  return { ok: true, space: neuralSpace(graph) };
}

/** What a trial's settings change in the graph: each node's configuration, and the training settings. */
export function splitParams(params: Params): { nodes: Record<string, Record<string, string | number>>; training: { epochs?: number; batchSize?: number } } {
  const nodes: Record<string, Record<string, string | number>> = {};
  const training: { epochs?: number; batchSize?: number } = {};
  for (const [name, value] of Object.entries(params)) {
    if (name === "training.epochs") training.epochs = Number(value);
    else if (name === "training.batchSize") training.batchSize = Number(value);
    else {
      const dot = name.lastIndexOf(".");
      if (dot <= 0) continue;
      (nodes[name.slice(0, dot)] ??= {})[name.slice(dot + 1)] = typeof value === "boolean" ? String(value) : value;
    }
  }
  return { nodes, training };
}

/** The graph with a trial's settings applied; the original is untouched. */
export function applyNeuralParams(graph: NeuralGraph, params: Params): SavedModelGraph {
  const patch = splitParams(params);
  return {
    nodes: graph.nodes.map((n) => (patch.nodes[n.id] ? { ...n, config: { ...n.config, ...patch.nodes[n.id] } } : n)),
    connections: graph.connections,
    training: { ...graph.training, ...patch.training },
  };
}

export interface NeuralTrialSetup {
  graph: NeuralGraph;
  data: ReturnType<typeof prepareTrialData>;
  metric: TuneMetric;
  name: string;
  projectId?: string;
  mlSchema?: DatasetMLSchema;
  workerFactory?: () => TfjsWorkerLike;
  onWaiting?: (message: string) => void;
}

interface EpochReport {
  kind?: string;
  epoch?: number;
  totalEpochs?: number;
  valLoss?: number;
  valAccuracy?: number;
}

/** Trains the graph with a trial's settings and returns its score: the validation loss or accuracy after the last epoch. A trial stopped by the pruner
 *  returns the score it had. */
export async function evaluateNeuralTrial(setup: NeuralTrialSetup, params: Params, ctx: TrialContext): Promise<TrialOutcome> {
  const fit = setup.data.fits[0];
  const planned = await planTraining({
    graph: applyNeuralParams(setup.graph, params),
    dataset: { name: setup.name, headers: fit.headers, rows: [], records: fit.records as Record<string, string | number>[], mlSchema: setup.mlSchema },
    projectId: setup.projectId,
  });
  if (!planned.ok) throw new Error(planned.message);
  const info = metricInfo(setup.metric);
  const pick = (m: EpochReport): number | undefined => (setup.metric === "val_accuracy" ? m.valAccuracy : m.valLoss);

  const local = new AbortController();
  const onOuterAbort = () => local.abort();
  ctx.signal.addEventListener("abort", onOuterAbort, { once: true });
  let last: number | null = null;
  let pruned = false;
  try {
    await runInTfjsWorker({
      code: planned.plan.code,
      payload: { hubData: fit.records, dataHeaders: fit.headers },
      signal: local.signal,
      workerFactory: setup.workerFactory,
      label: "A tuning trial",
      onWaiting: setup.onWaiting,
      onMetrics: (raw) => {
        const m = raw as EpochReport | null;
        if (m?.kind !== "epoch" || typeof m.epoch !== "number") return;
        const value = pick(m);
        if (value === undefined || !Number.isFinite(value)) return;
        last = value;
        if (ctx.report(m.epoch - 1, value)) {
          pruned = true;
          local.abort();
        }
      },
    });
  } catch (err) {
    if (!(pruned && err instanceof TfjsRunCancelled)) {
      if (ctx.signal.aborted) throw err;
      if (err instanceof TfjsRunCancelled) throw err;
      throw new Error(`Training failed: ${err instanceof Error ? err.message : String(err)}${isTransientTfjsFailure(err) ? " (the worker could not start)" : ""}`);
    }
  } finally {
    ctx.signal.removeEventListener("abort", onOuterAbort);
  }
  if (last === null) throw new Error(`The training did not report a validation ${info.label.toLowerCase()}. Check that the data has validation rows.`);
  return pruned ? { value: last, pruned: true } : last;
}

/** The best settings scored ONCE on the test rows, which no trial was given: train the network on the train rows with these settings and read the one evaluation on the test rows the generated code makes. The
 *  validation loss or accuracy is what the search improved, and the test loss or accuracy is the same number on rows nothing chose by. Throws a message when it cannot. */
export async function scoreNeuralOnTest(setup: NeuralTrialSetup, fit: Fit, params: Params, signal?: AbortSignal): Promise<number> {
  const planned = await planTraining({
    graph: applyNeuralParams(setup.graph, params),
    dataset: { name: setup.name, headers: fit.headers, rows: [], records: fit.records as Record<string, string | number>[], mlSchema: setup.mlSchema },
    projectId: setup.projectId,
  });
  if (!planned.ok) throw new Error(planned.message);
  if (planned.plan.heads.length > 1) throw new Error("A network with several outputs is not scored on the test rows here.");
  let reported: { loss?: number; accuracy?: number } | null = null;
  try {
    await runInTfjsWorker({
      code: planned.plan.code,
      payload: { hubData: fit.records, dataHeaders: fit.headers },
      signal,
      workerFactory: setup.workerFactory,
      label: "The test score",
      onWaiting: setup.onWaiting,
      onMetrics: (raw) => {
        const m = raw as { kind?: string; loss?: number; accuracy?: number } | null;
        if (m?.kind === "test") reported = m;
      },
    });
  } catch (err) {
    if (signal?.aborted || err instanceof TfjsRunCancelled) throw err;
    throw new Error(`Training failed: ${err instanceof Error ? err.message : String(err)}`);
  }
  const value = setup.metric === "val_accuracy" ? (reported as { accuracy?: number } | null)?.accuracy : (reported as { loss?: number } | null)?.loss;
  if (value === undefined || !Number.isFinite(value)) throw new Error("The training did not report a score on the test rows.");
  return value;
}

export interface NeuralTuneJob {
  projectId: string;
  graph: NeuralGraph;
  target: string;
  /** Whether the target is a class (accuracy is on offer) or a number. */
  regression: boolean;
  dataset: { name: string; headers: readonly string[]; records: readonly Row[] };
  method: TuneMethod;
  metric: TuneMetric;
  maxTrials: number;
  timeBudgetMs?: number;
  patience?: number;
  seed: number;
  space?: SearchSpace;
  prune?: boolean;
  /** How a poor trial is chosen to be stopped: below the median of the earlier trials (the default), or successive halving. */
  pruner?: PrunerKind;
  /** Lets the person pause the search between trials (the job centre's Pause button). */
  pause?: PauseGate;
  resume?: StudyRecord;
  modelGraphId?: string;
  mlSchema?: DatasetMLSchema;
  signal?: AbortSignal;
  onUpdate?: (study: StudyRecord) => void;
  onStatus?: (message: string) => void;
  workerFactory?: () => TfjsWorkerLike;
  pythonWorkerFactory?: PythonWorkerFactory;
  /** Optuna only: where its Python runs when not in the browser (the connected kernel). */
  pythonSession?: PythonSessionFactory;
  keep?: boolean;
}

const SAVE_EVERY_MS = 1500;
const VALIDATION: ValidationPlan = { kind: "validation" };

export async function runNeuralTune(job: NeuralTuneJob): Promise<StudyRecord> {
  const checked = await checkNeuralTune(job.graph);
  if (!checked.ok) throw new Error(checked.message);
  const space = job.space ?? checked.space;
  if (space.params.length === 0) throw new Error("There is nothing to search over: choose at least one setting.");
  const info = metricInfo(job.metric);
  const data = prepareTrialData({ records: job.dataset.records, headers: job.dataset.headers, target: job.target, regression: job.regression, seed: job.seed, plan: VALIDATION });
  const setup: NeuralTrialSetup = { graph: job.graph, data, metric: job.metric, name: job.dataset.name, projectId: job.projectId, mlSchema: job.mlSchema, workerFactory: job.workerFactory, onWaiting: job.onStatus };

  let study: StudyRecord = job.resume
    ? { ...job.resume, status: "running", stopped: undefined, finishedAt: undefined, message: undefined, maxTrials: job.maxTrials, space }
    : {
        id: newStudyId(),
        name: `neural network: ${job.method} search`,
        algorithm: "neural_network",
        engine: "neural",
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
    // The number to beat: the network as it is now.
    if (!study.baseline) {
      try {
        job.onStatus?.("Training the network as it is now, as the number to beat…");
        const value = await evaluateNeuralTrial(setup, {}, { number: -1, signal: job.signal ?? new AbortController().signal, report: () => false }).then((o) => (typeof o === "number" ? o : o.value));
        study = { ...study, baseline: { value, params: currentSettings(job.graph, space) } };
        publish();
      } catch (err) {
        if (job.signal?.aborted) throw err;
        // A network that cannot be trained as it is will fail in every trial too; the search reports that.
      }
    }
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
      concurrency: 1,
      prune: job.prune ?? true,
      pruner: job.pruner,
      rungs: "geometric",
      previous: study.trials,
      signal: job.signal,
      pause: job.pause,
      evaluate: (params, ctx) => evaluateNeuralTrial(setup, params, ctx),
      onTrial: (_trial, all: readonly Trial[]) => {
        const best = bestTrial(all, info.direction);
        study = { ...study, trials: [...all], best: best ? { number: best.number, value: best.value as number, params: best.params } : null };
        publish();
      },
    });
    const best = result.best;
    // The best settings, scored once on the test rows no trial was given.
    let testScore: StudyRecord["testScore"];
    let testNote: string | undefined;
    if (best && result.stopped !== "cancelled" && result.stopped !== "failing") {
      const testFit = prepareTestFit({ records: job.dataset.records, headers: job.dataset.headers, target: job.target, regression: job.regression });
      if (!testFit) testNote = "The data has no test rows, so there is no score on rows the search never saw.";
      else {
        try {
          job.onStatus?.("Training once more with the best settings, to score them on the test rows…");
          testScore = { value: await scoreNeuralOnTest(setup, testFit, best.params, job.signal), rows: testFit.testRows, params: best.params };
        } catch (err) {
          if (job.signal?.aborted) throw err;
          testNote = `The best settings could not be scored on the test rows: ${err instanceof Error ? err.message : String(err)}`;
        } finally {
          job.onStatus?.("");
        }
      }
    }
    const warning = overfittingWarning(result.trials.length, job.regression ? null : smallestClassInValidation(data, job.target));
    study = {
      ...study,
      trials: result.trials,
      best: best ? { number: best.number, value: best.value as number, params: best.params } : null,
      ...(testScore ? { testScore } : {}),
      ...(testNote ? { testNote } : {}),
      ...(warning ? { warning } : {}),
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
  }
}
