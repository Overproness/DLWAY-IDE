// The training runs a project has kept, read back from its `trainingRun` assets.
//
// Every run of the Model Builder (lib/ml/modelSaving.ts) and every training step of a pipeline leaves
// one of these: what it ran with, which version of which dataset it read, how each epoch went, and the
// model it made. This is the reader for them — the Builder's Runs tab and anything else that wants
// "what has been trained here, and on what" — so the shape of the records is interpreted in one place.
//
// Read-only. A run's record is never changed from here.

import { createModelDesign } from "./modelDesigns";
import { getAsset, getProjectAssets, peekProject, type ProjectAsset } from "@/lib/project-store";
import { browserModelPath } from "./browserModels";
import { describeRunPlace } from "@/lib/portable/place";
import type { ModelGraph, TrainingSettings } from "@/components/studio/builder/types";

export interface RunEpochRecord {
  epoch: number;
  loss?: number;
  accuracy?: number;
  valLoss?: number;
  valAccuracy?: number;
}

export interface RunSummary {
  id: string;
  /** The run's record name, e.g. "iris-net, training". */
  name: string;
  /** The model it made, by name. */
  modelName: string | null;
  ranAt: number;
  /** Where it was trained: the Model Builder's Train button, or a pipeline's training step. */
  source: "builder" | "pipeline";
  modelGraphId: string | null;
  /** The design's name now, when the design still exists. */
  designName: string | null;
  /** The design has been edited since this run, so opening it is not opening what the run used. */
  designChangedSince: boolean;
  /** The run kept the design it used, so it can be restored even if the graph was edited or deleted. */
  hasDesignSnapshot: boolean;
  datasetName: string | null;
  dataVersionId: string | null;
  datasetVersionNumber: number | null;
  epochsCompleted: number;
  totalEpochs: number | null;
  /** The last epoch's figures; a classical model's are those of its scoring (RMSE for a regression, and the test rows' where it had them). */
  metrics: { loss?: number; accuracy?: number; valLoss?: number; valAccuracy?: number; testAccuracy?: number; rmse?: number; valRmse?: number; testRmse?: number } | null;
  /** A classical model, fitted in one go: no epochs and no curves. */
  classical: boolean;
  algorithm: string | null;
  history: RunEpochRecord[];
  durationMs: number | null;
  /** `browser:<assetId>` or `models/<name>.json`; where the model pickers find what it made. */
  modelPath: string | null;
  location: "browser" | "folder" | null;
  /** Where it ran: the browser's TensorFlow.js, or the PyTorch runner, on this computer's GPU or another machine. A record made before this was kept reads as the browser. */
  runtime: "browser-tfjs" | "native-pytorch";
  /** The seed the run was started with. Null when the run did not record one (the browser does not seed). */
  seed: number | null;
  hardware: { device: string; name?: string; memoryGB?: number; cuda?: string } | null;
  /** The run's place in words: "Browser", "RTX 3050 Laptop GPU · Desktop", "CPU · Python runner". */
  ranOn: string;
  /** The run's folder in the project (`dlway/runs/<id>`), when it has one: a native run always does; a browser run has one when the project was exported. */
  portableRunPath: string | null;
  /** How it ended. A run without a record of this completed. */
  runStatus: "completed" | "stopped" | "failed";
  /** Why a run that failed failed. */
  failure: { code: string; message: string } | null;
  /** Why a run read from the project folder has no model, when it has none. */
  modelNote: string | null;
  /** The design has a layer the browser has no TF.js layer for: PyTorch trained it, and only the ONNX file the run wrote can be deployed. */
  onnxOnly: boolean;
  /** The run this one was made to check (lib/repro/verify): it repeats that run and is not a model of its own. */
  verifyOf: string | null;
}

const num = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) ? value : undefined);
const str = (value: unknown): string | null => (typeof value === "string" && value ? value : null);

function metricsOf(raw: unknown): RunSummary["metrics"] {
  if (!raw || typeof raw !== "object") return null;
  const m = raw as Record<string, unknown>;
  const out = { loss: num(m.loss), accuracy: num(m.accuracy), valLoss: num(m.valLoss), valAccuracy: num(m.valAccuracy), testAccuracy: num(m.testAccuracy), rmse: num(m.rmse), valRmse: num(m.valRmse), testRmse: num(m.testRmse) };
  return Object.values(out).some((value) => value !== undefined) ? out : null;
}

function historyOf(raw: unknown): RunEpochRecord[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry) => {
    const e = entry as Record<string, unknown> | null;
    const epoch = num(e?.epoch);
    return epoch === undefined ? [] : [{ epoch, loss: num(e?.loss), accuracy: num(e?.accuracy), valLoss: num(e?.valLoss), valAccuracy: num(e?.valAccuracy) }];
  });
}

/** Whether a record is a run of a Model Builder graph (as opposed to a fine-tune, which has its own list). */
function isBuilderTraining(asset: ProjectAsset): boolean {
  return asset.type === "trainingRun" && asset.module === "modelBuilder" && (asset.metadata.kind === "train" || asset.metadata.source === "pipeline");
}

function hardwareOf(raw: unknown): RunSummary["hardware"] {
  if (!raw || typeof raw !== "object") return null;
  const h = raw as Record<string, unknown>;
  const device = str(h.device);
  if (!device) return null;
  return { device, ...(str(h.name) ? { name: str(h.name)! } : {}), ...(num(h.memoryGB) !== undefined ? { memoryGB: num(h.memoryGB) } : {}), ...(str(h.cuda) ? { cuda: str(h.cuda)! } : {}) };
}

function summarize(projectId: string, asset: ProjectAsset): RunSummary {
  const m = asset.metadata;
  const graphId = str(m.modelGraphId) ?? str(m.modelGraphAssetId);
  const graph = graphId ? getAsset(graphId, projectId) : null;
  const ranAt = num(m.ranAt) ?? asset.updatedAt;
  const dataVersionId = str(m.dataVersionId);
  const versionAsset = dataVersionId ? getAsset(dataVersionId, projectId) : null;
  const datasetAsset = getAsset(str(m.datasetAssetId) ?? str(versionAsset?.metadata.datasetId) ?? "", projectId);
  const metrics = metricsOf(m.metrics);
  const history = historyOf(m.history);
  const epochsCompleted = num(m.epochsCompleted) ?? history[history.length - 1]?.epoch ?? 0;
  const modelPath = str(m.modelPath) ?? (str(m.modelAssetId) ? browserModelPath(str(m.modelAssetId)!) : null);
  const runtime = m.runtime === "native-pytorch" ? "native-pytorch" : "browser-tfjs";
  const hardware = hardwareOf(m.hardware);
  const runner = m.runner && typeof m.runner === "object" ? str((m.runner as Record<string, unknown>).app) : null;
  const failure = m.runError && typeof m.runError === "object" ? { code: str((m.runError as Record<string, unknown>).code) ?? "ERROR", message: str((m.runError as Record<string, unknown>).message) ?? "" } : null;
  return {
    id: asset.id,
    name: asset.name,
    modelName: str(m.modelName),
    ranAt,
    source: m.source === "pipeline" ? "pipeline" : "builder",
    modelGraphId: graphId,
    designName: graph?.name ?? null,
    designChangedSince: !!graph && graph.updatedAt > ranAt + 1000,
    hasDesignSnapshot: !!m.design && typeof m.design === "object",
    datasetName: datasetAsset?.name ?? null,
    dataVersionId,
    datasetVersionNumber: num(m.datasetVersionNumber) ?? num(versionAsset?.metadata.versionNumber) ?? null,
    epochsCompleted,
    totalEpochs: num(m.totalEpochs) ?? null,
    metrics: metrics ?? (history.length > 0 ? metricsOf(history[history.length - 1]) : null),
    history,
    durationMs: num(m.durationMs) ?? null,
    modelPath,
    location: m.location === "folder" ? "folder" : m.location === "browser" || modelPath?.startsWith("browser:") ? "browser" : null,
    runtime,
    seed: num(m.seed) ?? null,
    hardware,
    ranOn: describeRunPlace({ runtime, hardware, writerApp: runner }),
    portableRunPath: str(m.portableRunPath),
    runStatus: m.runStatus === "failed" || m.runStatus === "stopped" ? m.runStatus : "completed",
    failure,
    modelNote: str(m.modelNote),
    onnxOnly: m.onnxOnly === true,
    verifyOf: str(m.verifyOf),
    classical: m.engine === "classical",
    algorithm: str(m.algorithm),
  };
}

/** The project's training runs, newest first. `modelGraphId` limits them to one design's. */
export function listTrainingRuns(projectId: string | null, filter: { modelGraphId?: string | null } = {}): RunSummary[] {
  if (!projectId || !peekProject(projectId)) return [];
  return getProjectAssets(projectId)
    .filter(isBuilderTraining)
    .map((asset) => summarize(projectId, asset))
    .filter((run) => !filter.modelGraphId || run.modelGraphId === filter.modelGraphId)
    .sort((a, b) => b.ranAt - a.ranAt);
}

/** A run's own record of the design it used, when it kept one. */
export function designOfRun(projectId: string, runId: string): { graph: ModelGraph; training: TrainingSettings } | null {
  const design = getAsset(runId, projectId)?.metadata.design as { nodes?: unknown; connections?: unknown; training?: unknown } | undefined;
  if (!design || !Array.isArray(design.nodes) || !Array.isArray(design.connections)) return null;
  return { graph: { nodes: design.nodes as ModelGraph["nodes"], connections: design.connections as ModelGraph["connections"] }, training: (design.training ?? {}) as TrainingSettings };
}

/** Puts the design a run used back in the project as a new model design, and opens it. This is how a run on an
 *  edited or deleted design is reproduced: the run's copy becomes a design of its own and the original is untouched. */
export function restoreDesignFromRun(projectId: string, runId: string): ProjectAsset | null {
  const design = designOfRun(projectId, runId);
  const run = getAsset(runId, projectId);
  if (!design || !run) return null;
  const version = num(run.metadata.datasetVersionNumber);
  const base = str(run.metadata.modelName) ?? design.training.modelName ?? "Restored model";
  return createModelDesign(projectId, { name: `${base} (run${version ? `, v${version}` : ""})`, from: { graph: design.graph, training: { ...design.training, modelName: base } } });
}
