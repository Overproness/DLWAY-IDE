// Keeping a model a run has trained. A trained model is always kept: when the project has a folder
// the run saves it there itself (dlway.saveModel in the TF.js worker); when it has none, the worker
// hands the model back and it is stored here, in the browser, as a `modelArtifact` asset — the same
// place a pipeline's training step and an in-browser fine-tune keep theirs (lib/ml/browserModels.ts),
// so it shows up in every model picker and survives a reload.
//
// A run of the Model Builder's generated code also leaves a `trainingRun` asset, whichever place the
// model went: the settings it ran with, how it ended, and the model graph and dataset it came from.
// That record is the link from a model back to its design — "Open its design" follows it — and the
// model graph it names is the one that was active when the run started, which may have been edited
// since (the record says when it ran, so a view can say so).
//
// What was kept last is announced through a small store, so the builder's run panel can say what was
// kept and offer the next step without owning any of this.

import { useSyncExternalStore } from "react";
import { track } from "@/lib/analytics/track";
import { getActiveProject, getActiveProjectId, getAsset, getProjectAssets, setActiveAsset, subscribeProject, upsertAsset, type ProjectAsset, type ProjectAssetModule } from "@/lib/project-store";
import { getRunConsole, type RunEpoch } from "@/lib/studio/runConsole";
import { requestOpenView } from "@/lib/studioNavigation";
import { browserModelAssetId, browserModelPath, isBrowserModelPath, registerBrowserModel } from "./browserModels";
import { isValidModelArtifactFile } from "./modelArtifact";
import type { DesignSnapshot, RunContext } from "./runContext";
import type { ModelArtifactFile } from "./modelArtifact";
import type { ClassificationMetrics, RegressionMetrics } from "./metrics";
import { classicalRunMetrics } from "./classical/runMetrics";

export interface KeepModelOptions {
  /** The file the run was started from. A run of the builder's generated code is linked to its graph. */
  filename?: string;
  /** The name of the dataset the run trained on, when it trained on one. */
  datasetName?: string | null;
  module?: ProjectAssetModule;
  /** What the run reported, when it is not the shared run console's (tests; a run read back later). */
  run?: { runId: number; epochs: RunEpoch[]; startedAt: number | null; result?: Record<string, unknown> | null; runInfo?: Record<string, unknown> | null };
  /** What the run belongs to, fixed when it started (lib/ml/runContext.ts). Without it the run is filed
   *  under whichever project and graph are active when it ends, which is only right if nothing changed meanwhile. */
  context?: RunContext | null;
}

/** The project a finished run is filed under: the one it started in, else the open one. */
function projectOf(options: KeepModelOptions): string | null {
  return options.context?.projectId ?? getActiveProject()?.id ?? null;
}

/** The nodes and training settings a run used: the copy taken when it started, else the stored graph's. */
function designOf(graph: ProjectAsset | null, options: KeepModelOptions): { nodes?: { type?: unknown; config?: Record<string, unknown> }[]; training?: Record<string, unknown> } | undefined {
  const snapshot: DesignSnapshot | null | undefined = options.context?.design;
  if (snapshot) return snapshot as { nodes?: { type?: unknown; config?: Record<string, unknown> }[]; training?: Record<string, unknown> };
  return graph?.metadata?.graph as { nodes?: { type?: unknown; config?: Record<string, unknown> }[]; training?: Record<string, unknown> } | undefined;
}

/** The target column of the graph's one Output layer; null when there is none or several. */
function graphTarget(graph: ProjectAsset | null, options: KeepModelOptions): string | null {
  const nodes = designOf(graph, options)?.nodes;
  if (!Array.isArray(nodes)) return null;
  const targets = nodes.filter((node) => node?.type === "output").map((node) => String(node.config?.targetColumn ?? "").trim()).filter(Boolean);
  return targets.length === 1 ? targets[0] : null;
}

/** The text column (or, for a picture encoder, the column naming each picture's file) a head drawn on an encoder reads, for the model to
 *  remember: the steps that score a model on a table need it. */
function graphTextColumn(graph: ProjectAsset | null): string | null {
  const nodes = (graph?.metadata?.graph as { nodes?: { type?: unknown; config?: Record<string, unknown> }[] } | undefined)?.nodes;
  if (!Array.isArray(nodes)) return null;
  const column = nodes.find((node) => node?.type === "hf_text" || node?.type === "hf_image")?.config?.column;
  return typeof column === "string" && column.trim() ? column.trim() : null;
}

const isBuilderRun = (filename: string | undefined) => !!filename && /^generated_model\./.test(filename);

/** What a run's model is linked to: the graph it was generated from, the dataset it trained on and,
 *  when the run says which, the version of that dataset. */
export function modelSources(options: KeepModelOptions): { graph: ProjectAsset | null; dataset: ProjectAsset | null; version: ProjectAsset | null; targetColumn: string | null } {
  const projectId = projectOf(options);
  const context = options.context;
  if (context?.source === "builder" && projectId) {
    // The builder named the graph and dataset itself when it started the run; nothing is guessed from what is active now.
    const graph = isBuilderRun(options.filename) && context.modelGraphId ? (getAsset(context.modelGraphId, projectId) ?? null) : null;
    const dataset = context.datasetId ? (getAsset(context.datasetId, projectId) ?? null) : null;
    const version = context.datasetVersionId ? (getAsset(context.datasetVersionId, projectId) ?? null) : null;
    return { graph, dataset, version, targetColumn: graphTarget(graph, options) };
  }
  // A run that did not name them. Only the open project's active graph and dataset can be told apart from
  // another project's, so a run that ended in a different project than it began in is linked to neither.
  const project = getActiveProject();
  const same = !!project && project.id === projectId;
  const graph = same && isBuilderRun(options.filename) && project.active.modelGraphId ? getAsset(project.active.modelGraphId) : null;
  const active = same && project.active.datasetId ? getAsset(project.active.datasetId) : null;
  // The editor and the builder each keep their own dataset choice; only the one the run really used is a source.
  const dataset = active && options.datasetName && active.name === options.datasetName ? active : null;
  return { graph, dataset, version: null, targetColumn: graphTarget(graph, options) };
}

// ── What was kept last ──────────────────────────────────────────────────────

export interface KeptModel {
  /** The run console's run that produced it, so a view can tell this run's model from an older one. */
  runId: number;
  /** The project it was kept in; another project's views don't offer it. */
  projectId: string;
  name: string;
  location: "browser" | "folder";
  /** Where the model pickers find it: `browser:<assetId>`, or `models/<name>.json` in the folder. */
  path: string;
  /** The model's project asset — a browser model only; a model on disk has none. */
  assetId: string | null;
  trainingRunId: string | null;
  modelGraphId: string | null;
}

let lastKept: KeptModel | null = null;
const keptListeners = new Set<() => void>();

function noteKept(next: KeptModel): void {
  lastKept = next;
  keptListeners.forEach((listener) => listener());
}

export const getKeptModel = (): KeptModel | null => lastKept;

export function subscribeKeptModel(listener: () => void): () => void {
  keptListeners.add(listener);
  return () => keptListeners.delete(listener);
}

/** The last kept model, only while the project it was kept in is the open one. */
const getKeptModelHere = (): KeptModel | null => (lastKept && lastKept.projectId === getActiveProjectId() ? lastKept : null);

/** Hears of a newly kept model, and of the open project changing (which can hide or show it). */
function subscribeKeptModelHere(listener: () => void): () => void {
  const stopKept = subscribeKeptModel(listener);
  const stopProject = subscribeProject(() => listener());
  return () => {
    stopKept();
    stopProject();
  };
}

/** The model the last run kept, for a view that reports it. Another project's is not shown. */
export function useKeptModel(): KeptModel | null {
  return useSyncExternalStore(subscribeKeptModelHere, getKeptModelHere, () => null);
}

// ── The run's record ────────────────────────────────────────────────────────

/** The training settings the run was generated from: the copy taken when it started, else what the graph asset holds. */
function settingsOf(graph: ProjectAsset | null, options: KeepModelOptions): Record<string, unknown> {
  const training = designOf(graph, options)?.training ?? {};
  const pick = ["epochs", "batchSize", "shuffle", "earlyStoppingEnabled", "earlyStoppingPatience", "startFrom", "seed", "runSeed", "splitSeed", "group", "repeats"] as const;
  return Object.fromEntries(pick.filter((key) => training[key] !== undefined).map((key) => [key, training[key]]));
}

function runMetadata(options: KeepModelOptions, graph: ProjectAsset | null, dataset: ProjectAsset | null, modelName: string, modelPath: string, location: KeptModel["location"]): Record<string, unknown> {
  const run = options.run ?? getRunConsole();
  const last = run.epochs[run.epochs.length - 1];
  const settings = settingsOf(graph, options);
  const context = options.context?.source === "builder" ? options.context : null;
  // A run that began from a saved model reports which layers took its weights.
  const warm = run.result?.kind === "warmStart" ? run.result : null;
  return {
    engine: "tfjs",
    kind: "train",
    method: warm ? "warm-start" : "from-scratch",
    ...(warm ? { startedFrom: { path: settings.startFrom, name: warm.from }, warmStart: { warm: warm.warm, cold: warm.cold } } : null),
    modelGraphId: graph?.id,
    datasetAssetId: dataset?.id,
    // The same key a pipeline's training step records, so one reader sees both and a version a model was trained on is protected from clean-up.
    ...(context?.datasetVersionId ? { dataVersionId: context.datasetVersionId, datasetVersionNumber: context.datasetVersionNumber ?? undefined } : null),
    // The design as it was when the run began; the graph asset may have been edited since.
    ...(context?.design ? { design: context.design } : null),
    modelName,
    modelPath,
    location,
    hyperparams: settings,
    epochsCompleted: last?.epoch ?? 0,
    totalEpochs: last?.totalEpochs,
    metrics: last ? { loss: last.loss, accuracy: last.accuracy, valLoss: last.valLoss, valAccuracy: last.valAccuracy } : undefined,
    history: run.epochs.map(({ epoch, loss, accuracy, valLoss, valAccuracy }) => ({ epoch, loss, accuracy, valLoss, valAccuracy })),
    durationMs: run.startedAt ? Date.now() - run.startedAt : undefined,
    ranAt: Date.now(),
  };
}

/** The saved model a run began from, when it is one of this project's browser models. */
function startingModelAsset(graph: ProjectAsset | null, projectId: string, options: KeepModelOptions): ProjectAsset | null {
  const path = settingsOf(graph, options).startFrom;
  return typeof path === "string" && isBrowserModelPath(path) ? (getAsset(browserModelAssetId(path), projectId) ?? null) : null;
}

/** A short stable key, so a model saved again under the same name in the folder updates one record. */
function keyOf(text: string): string {
  let hash = 5381;
  for (let i = 0; i < text.length; i++) hash = ((hash << 5) + hash + text.charCodeAt(i)) | 0;
  return (hash >>> 0).toString(36);
}

/** Stores a model the worker handed back. Null when it cannot be kept (no project open, or the
 *  worker's result is not a model). */
export async function keepTrainedModel(artifact: unknown, options: KeepModelOptions = {}): Promise<ProjectAsset | null> {
  const projectId = projectOf(options);
  if (!projectId || !isValidModelArtifactFile(artifact)) return null;
  const { graph, dataset, version, targetColumn } = modelSources(options);
  const taskType = artifact.heads?.[0]?.taskType ?? (artifact.modality.output === "regression" ? "regression" : "classification");
  const fromBuilder = isBuilderRun(options.filename);
  const context = options.context?.source === "builder" ? options.context : null;
  const versionFacts = context?.datasetVersionId ? { dataVersionId: context.datasetVersionId, datasetVersionNumber: context.datasetVersionNumber ?? undefined } : null;

  // A builder run is recorded first, so the model it makes can name it as where it came from.
  const run = fromBuilder
    ? upsertAsset(
        {
          type: "trainingRun",
          name: `${artifact.modelName}, training`,
          status: "ready",
          module: "modelBuilder",
          inputs: [graph?.id, dataset?.id, version?.id, startingModelAsset(graph, projectId, options)?.id].filter((id): id is string => !!id),
          metadata: runMetadata(options, graph, dataset, artifact.modelName, "", "browser"),
        },
        projectId,
      )
    : null;

  const registered = await registerBrowserModel(projectId, artifact, {
    module: options.module ?? "modelBuilder",
    inputs: run ? [run.id] : [dataset?.id].filter((id): id is string => !!id),
    metadata: {
      source: "run",
      ...(targetColumn ? { targetColumn } : {}),
      ...(artifact.encoder && graphTextColumn(graph) ? { inputColumn: graphTextColumn(graph) } : {}),
      ...(graph ? { modelGraphId: graph.id } : {}),
      ...(run ? { trainingRunId: run.id } : {}),
      ...(dataset ? { datasetAssetId: dataset.id } : {}),
      ...versionFacts,
      taskType,
      // A model made by a verification (lib/repro/verify) is not "the newest model": model pickers leave it out unless they are asked for it.
      ...(context?.capsule?.verifyOf ? { role: "verification", verifyOf: context.capsule.verifyOf } : null),
    },
  });
  if (!registered) return null;

  // A model a verification made again is not a model someone trained.
  if (!context?.capsule?.verifyOf) track("model_trained", { kind: "neural" });
  const path = browserModelPath(registered.asset.id);
  if (run) upsertAsset({ ...(getAsset(run.id, projectId) ?? run), metadata: { modelPath: path, modelAssetId: registered.asset.id } }, projectId);
  if (run) await attachCapsule(run.id, projectId, options, { assetId: registered.asset.id, path, artifact });
  if (run) await attachXray(run.id, projectId, options);
  noteKept({ runId: (options.run ?? getRunConsole()).runId, projectId, name: artifact.modelName, location: "browser", path, assetId: registered.asset.id, trainingRunId: run?.id ?? null, modelGraphId: graph?.id ?? null });
  return registered.asset;
}

/** Records a run whose model went into the project folder (the worker wrote it; there is no asset
 *  for the model itself). A model saved again under the same name updates the same record. */
export function recordFolderModel(info: { name: string; path: string }, options: KeepModelOptions = {}): ProjectAsset | null {
  const projectId = projectOf(options);
  if (!projectId || !isBuilderRun(options.filename)) return null;
  const { graph, dataset, version } = modelSources(options);
  const run = upsertAsset(
    {
      id: `trainingRun_folder_${keyOf(`${info.path}|${graph?.id ?? ""}`)}`,
      type: "trainingRun",
      name: `${info.name}, training`,
      status: "ready",
      module: "modelBuilder",
      inputs: [graph?.id, dataset?.id, version?.id, startingModelAsset(graph, projectId, options)?.id].filter((id): id is string => !!id),
      metadata: runMetadata(options, graph, dataset, info.name, info.path, "folder"),
    },
    projectId,
  );
  noteKept({ runId: (options.run ?? getRunConsole()).runId, projectId, name: info.name, location: "folder", path: info.path, assetId: null, trainingRunId: run?.id ?? null, modelGraphId: graph?.id ?? null });
  // The model is read back from the folder, so the capsule has a hash of its weights (without one when the file cannot be read).
  if (run && options.context?.capsule)
    void (async () => {
      const { readSavedModel } = await import("./readSavedModel");
      const artifact = await readSavedModel(info.path, 5000).catch(() => null);
      await attachCapsule(run.id, projectId, options, { assetId: null, path: info.path, artifact });
    })();
  return run;
}

/** Records a classical model's run, so Runs and Experiments list it beside the networks. Only the Builder's own runs, as for a network. It has no epochs; its capsule holds the fitted
 *  model's hash and its figures, which a repeat is judged on. */
export function recordClassicalTraining(
  fitted: { model: ProjectAsset; algorithm: string; seed: number | null; evaluations: readonly ProjectAsset[]; startedAt: number | null; endedAt: number },
  options: KeepModelOptions = {},
): ProjectAsset | null {
  const projectId = projectOf(options);
  if (!projectId || !isBuilderRun(options.filename)) return null;
  const { graph, dataset, version } = modelSources(options);
  const context = options.context?.source === "builder" ? options.context : null;
  const settings = settingsOf(graph, options);
  const parts = fitted.evaluations.flatMap((evaluation) => {
    const metrics = evaluation.metadata.metrics as ClassificationMetrics | RegressionMetrics | undefined;
    return metrics && typeof evaluation.metadata.partition === "string" ? [{ partition: evaluation.metadata.partition, metrics }] : [];
  });
  const record = upsertAsset(
    {
      type: "trainingRun",
      name: `${fitted.model.name}, training`,
      status: "ready",
      module: "modelBuilder",
      inputs: [graph?.id, dataset?.id, version?.id].filter((id): id is string => !!id),
      metadata: {
        engine: "classical",
        kind: "train",
        method: "from-scratch",
        algorithm: fitted.algorithm,
        modelGraphId: graph?.id,
        datasetAssetId: dataset?.id,
        ...(context?.datasetVersionId ? { dataVersionId: context.datasetVersionId, datasetVersionNumber: context.datasetVersionNumber ?? undefined } : null),
        ...(context?.design ? { design: context.design } : null),
        modelName: fitted.model.name,
        modelAssetId: fitted.model.id,
        location: "browser",
        // A network's settings (epochs, batch size) say nothing about a classical fit; what carries over is the seed and the group of several runs.
        hyperparams: Object.fromEntries((["seed", "runSeed", "group"] as const).filter((key) => settings[key] !== undefined).map((key) => [key, settings[key]])),
        ...(fitted.seed !== null ? { seed: fitted.seed } : null),
        metrics: classicalRunMetrics(parts),
        history: [],
        epochsCompleted: 0,
        durationMs: fitted.startedAt ? fitted.endedAt - fitted.startedAt : undefined,
        ranAt: fitted.endedAt,
      },
    },
    projectId,
  );
  const figures = Object.fromEntries(Object.entries(classicalRunMetrics(parts) ?? {}).filter((entry): entry is [string, number] => typeof entry[1] === "number" && Number.isFinite(entry[1])));
  if (record) void attachCapsule(record.id, projectId, options, { assetId: fitted.model.id, path: null, artifact: null, weightsHash: typeof fitted.model.metadata.hash === "string" ? fitted.model.metadata.hash : null }, figures);
  return record;
}

/** Finishes the capsule of a Builder run that ended, and keeps it on the run's record. A run that began without one (an older queue, a run from the Code editor) has none stored; the run's
 *  capsule is then built from what it kept when it is looked at (lib/repro/capsule/read.ts). Nothing here may fail the keeping of the model. */
async function attachCapsule(runAssetId: string, projectId: string, options: KeepModelOptions, model: { assetId: string | null; path: string | null; artifact: ModelArtifactFile | null; weightsHash?: string | null }, metrics?: Record<string, number>): Promise<void> {
  const start = options.context?.capsule;
  if (!start) return;
  try {
    const run = options.run ?? getRunConsole();
    const { finishFor } = await import("@/lib/repro/capsule/builder");
    const { readBrowserFacts } = await import("@/lib/repro/capsule/environment");
    const capsule = await finishFor({
      start,
      runId: runAssetId,
      projectId,
      startedAt: run.startedAt,
      finishedAt: Date.now(),
      epochs: run.epochs.map(({ epoch, loss, accuracy, valLoss, valAccuracy }) => ({ epoch, ...(loss !== undefined ? { loss } : null), ...(accuracy !== undefined ? { accuracy } : null), ...(valLoss !== undefined ? { valLoss } : null), ...(valAccuracy !== undefined ? { valAccuracy } : null) })),
      runInfo: ("runInfo" in run ? run.runInfo : null) ?? null,
      browser: await readBrowserFacts().catch(() => null),
      model,
      ...(metrics ? { metrics } : {}),
    });
    const current = getAsset(runAssetId, projectId);
    if (current) upsertAsset({ ...current, metadata: { capsule, ...(start.verifyOf ? { verifyOf: start.verifyOf } : null) } }, projectId);
    // A run that repeated another is judged against it, and the verdict is written on the original.
    if (start.verifyOf) await (await import("@/lib/repro/verify/record")).recordVerification(projectId, capsule);
  } catch {
    // The run and its model are kept without a capsule.
  }
}

/** The run's X-ray frames kept with its record (lib/xray/store). */
async function attachXray(runAssetId: string, projectId: string, options: KeepModelOptions): Promise<void> {
  const run = options.run ?? getRunConsole();
  const frames = (("xray" in run ? run.xray : null) ?? []) as Record<string, unknown>[];
  const context = options.context?.source === "builder" ? options.context : null;
  if (!frames.length || !context?.design) return;
  const design = context.design as unknown as { nodes: import("@/components/studio/builder/types").BuilderNodeData[]; connections: import("@/components/studio/builder/types").Connection[]; training?: { batchSize?: number } };
  const { keepXray } = await import("@/lib/xray/store");
  await keepXray(runAssetId, projectId, { frames, epochs: run.epochs, nodes: design.nodes, connections: design.connections, batchSize: Number(design.training?.batchSize ?? 32), rows: null });
}

// ── From a model back to its design ─────────────────────────────────────────

export interface ModelDesign {
  graphAssetId: string;
  graphName: string;
  /** The graph has been edited since this model was trained. */
  changedSince: boolean;
  trainingRunId: string;
  /** The model was tuned from one that was trained from this graph, not trained from it directly. */
  inherited: boolean;
}

/** The model graph a model was trained from, when the project still has it. A model tuned in
 *  Fine-Tune leads back through the model it was tuned from. A model that came from hand-written
 *  code, an import or a pipeline has none. */
export function designOfModel(path: string, projectId = getActiveProject()?.id): ModelDesign | null {
  if (!projectId) return null;
  const runs = getProjectAssets(projectId).filter((asset) => asset.type === "trainingRun" && asset.metadata?.kind === "train");
  let current = path;
  for (let hop = 0; hop < 8; hop++) {
    const run = runs.find((asset) => asset.metadata?.modelPath === current);
    const graphId = typeof run?.metadata?.modelGraphId === "string" ? run.metadata.modelGraphId : null;
    const graph = graphId ? getAsset(graphId, projectId) : null;
    if (run && graph) {
      const ranAt = typeof run.metadata.ranAt === "number" ? run.metadata.ranAt : run.updatedAt;
      return { graphAssetId: graph.id, graphName: graph.name, changedSince: graph.updatedAt > ranAt + 1000, trainingRunId: run.id, inherited: hop > 0 };
    }
    const model = isBrowserModelPath(current) ? getAsset(browserModelAssetId(current), projectId) : null;
    const from = model?.metadata?.fineTunedFrom;
    if (typeof from !== "string") return null;
    current = browserModelPath(from);
  }
  return null;
}

/** Makes the graph behind a model the active one in the Model Builder and opens it. */
export function openModelDesign(path: string): boolean {
  const design = designOfModel(path);
  if (!design) return false;
  setActiveAsset("modelGraphId", design.graphAssetId);
  requestOpenView({ view: "model" });
  return true;
}

/** Opens the design a model came from with the model as its starting weights — a fine-tune drawn as a
 *  graph, where what to freeze and what to replace are choices on the canvas. */
export function openModelAsGraph(path: string): boolean {
  const design = designOfModel(path);
  if (!design) return false;
  setActiveAsset("modelGraphId", design.graphAssetId);
  requestOpenView({ view: "model", target: { startFrom: path } });
  return true;
}

/** Opens Fine-Tune with the model already chosen. */
export function openFineTuneWith(path: string): void {
  requestOpenView({ view: "finetune", target: { modelPath: path } });
}

/** Opens Deployment on the trained models, with the model already chosen. */
export function openDeploymentWith(path: string): void {
  requestOpenView({ view: "deploy", tab: "trained", target: { modelPath: path } });
}
