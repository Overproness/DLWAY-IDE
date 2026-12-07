// Bringing the runs in a project's folder into the Web Studio: the runs that were made somewhere else (the Python runner on a GPU, the Desktop app)
// become `trainingRun` records and, when their weights can be used, `modelArtifact` assets, the same two kinds of record a browser run leaves. From then
// on the Runs tab, Compare, Explain, Evaluate and Deployment treat them like any other run, because nothing about them is special except where they ran.
//
// lib/portable/read.ts decides what each run folder is and what a finished run says; this file is the Web Studio's side: the folder it is read through, the
// project store it is recorded in, and the small store the Runs tab reads to show runs that are still going, stopped halfway or broken.
//
// An import is idempotent. A run is known by its id: the record is `trainingRun_portable_<id>` and the model `modelArtifact_portable_<id>`, and a run
// that already has a record (a browser run that was kept in the folder, or one imported before) is skipped without being read again. The folder is
// never written to.

import { putBlob } from "@/lib/dataHub/storage/opfs";
import { readOnnxFile } from "@/lib/deploy/import/onnxReader";
import { registerBrowserModel, browserModelPath } from "@/lib/ml/browserModels";
import { serializeModelArtifact } from "@/lib/ml/modelArtifact";
import { accessProjectFolder, listFolders, modifiedAtIn, readBytesFrom } from "@/lib/pipelines/portability/projectFolder";
import { getAsset, getProjectAssets, upsertAsset } from "@/lib/project-store";
import type { ImportedRun, ModelOutcome, ProjectFiles, RunFolder, WaitingRun } from "./read";
import { classesOfRun, readFinishedRun, scanRuns } from "./read";
import { sha256 } from "./hash";
import { dismissedRunIds, portableRunIdOf } from "./dismissed";
import { setRunFolders } from "./runFolders";
import { scoreImportedRun } from "./scoreImport";
import { PortableWriteError, readProjectIndex } from "./write";
import type { Project } from "./schema";
import type { ShapExplanation } from "@/lib/ml/explain/types";
import type { ExplainedImage } from "@/lib/ml/explain/image/run";

/** The project's folder as `ProjectFiles` reads it. */
export function folderFiles(root: FileSystemDirectoryHandle): ProjectFiles {
  const parts = (path: string) => path.split("/").filter(Boolean);
  const split = (path: string): [string[], string] => {
    const all = parts(path);
    return [all.slice(0, -1), all[all.length - 1] ?? ""];
  };
  return {
    folders: (dir) => listFolders(root, parts(dir)),
    bytes: (path) => {
      const [segments, name] = split(path);
      return readBytesFrom(root, segments, name);
    },
    modifiedAt: (path) => {
      const [segments, name] = split(path);
      return modifiedAtIn(root, segments, name);
    },
  };
}

const runAssetId = (runId: string) => `trainingRun_portable_${runId}`;
const modelAssetId = (runId: string) => `modelArtifact_portable_${runId}`;

/** The ids of the runs this project already has a record of, whether the Web Studio imported them or kept them from a browser run. */
export function knownRunIds(projectId: string): Set<string> {
  const known = new Set<string>();
  for (const asset of getProjectAssets(projectId)) {
    if (asset.type !== "trainingRun") continue;
    const id = portableRunIdOf(asset.metadata);
    if (id) known.add(id);
  }
  return known;
}

export interface ImportedSummary {
  runId: string;
  name: string;
  /** The run now has a model the Studio can use. */
  hasModel: boolean;
  /** Why it has none (or what is worth knowing), when it has none. */
  note: string | null;
  status: ImportedRun["status"];
  /** Whether the imported model was scored on the folder's own data, so Compare lists it, and what was said. Null when there is no model to score. */
  scoring: { ok: boolean; message: string } | null;
}

export type CheckResult =
  | { ok: true; imported: ImportedSummary[]; waiting: WaitingRun[]; known: number; /** Finished runs in the folder that were removed from the project and so were left alone. */ dismissed: number }
  | { ok: false; reason: string; /** Nothing to report: the project has no portable folder. */ quiet: boolean };

// ── Recording a run ─────────────────────────────────────────────────────────

/** The Web Studio's record of a run read from the folder, and its model when it has one. Idempotent: the same run id is the same records. */
export async function recordImportedRun(projectId: string, imported: ImportedRun, model: ModelOutcome): Promise<ImportedSummary> {
  const graph = getAsset(imported.designId, projectId) ?? null;
  const versionAsset = getAsset(imported.datasetVersionId, projectId) ?? null;
  const datasetId = typeof versionAsset?.metadata.datasetId === "string" ? versionAsset.metadata.datasetId : null;
  const dataset = datasetId ? (getAsset(datasetId, projectId) ?? null) : null;
  const last = imported.history[imported.history.length - 1];
  const metrics = imported.metrics;
  const pick = (key: string) => (typeof metrics[key] === "number" ? metrics[key] : typeof last?.[key as keyof typeof last] === "number" ? (last[key as keyof typeof last] as number) : undefined);
  const id = runAssetId(imported.runId);

  upsertAsset(
    {
      id,
      type: "trainingRun",
      name: `${imported.modelName}, training`,
      status: imported.status === "failed" ? "failed" : "ready",
      module: "modelBuilder",
      inputs: [graph?.id, dataset?.id, versionAsset?.id].filter((x): x is string => !!x),
      metadata: {
        engine: imported.runtime === "native-pytorch" ? "pytorch" : "tfjs",
        kind: "train",
        method: imported.startFrom ? "warm-start" : "from-scratch",
        modelGraphId: graph?.id ?? imported.designId,
        datasetAssetId: dataset?.id,
        dataVersionId: imported.datasetVersionId,
        datasetVersionNumber: imported.datasetVersionNumber ?? undefined,
        ...(imported.designSnapshot ? { design: imported.designSnapshot } : {}),
        modelName: imported.modelName,
        hyperparams: { ...imported.settings, ...(imported.startFrom ? { startFrom: imported.startFrom } : {}) },
        epochsCompleted: imported.epochsCompleted,
        totalEpochs: imported.totalEpochs,
        metrics: {
          loss: pick("loss"),
          accuracy: pick("accuracy"),
          valLoss: pick("valLoss"),
          valAccuracy: pick("valAccuracy"),
          // The runner also scores the test rows; absent when the data has none.
          ...(pick("testLoss") !== undefined ? { testLoss: pick("testLoss") } : {}),
          ...(pick("testAccuracy") !== undefined ? { testAccuracy: pick("testAccuracy") } : {}),
        },
        history: imported.history,
        durationMs: imported.durationMs,
        ranAt: imported.finishedAt,
        // Where it ran, and what it ran with: what a run made somewhere else must say for itself.
        runtime: imported.runtime,
        seed: imported.seed,
        hardware: imported.hardware ?? undefined,
        runner: { app: imported.writer.app, version: imported.writer.version },
        runEnvironment: imported.environment,
        runStatus: imported.status,
        ...(imported.error ? { runError: imported.error } : {}),
        portableRunId: imported.runId,
        portableRunPath: imported.runPath,
        ...(imported.onnxPath ? { portableOnnxPath: imported.onnxPath } : {}),
        // What the run's own model answered for a few rows: Deployment holds a published copy to these.
        ...(imported.samples ? { nativeSamples: imported.samples } : {}),
        // Nothing is read twice: the record is settled, with a model or with the reason it has none.
        importState: model.ok ? "model" : "record",
        ...(model.ok ? {} : { modelNote: model.note, ...(model.onnxOnly ? { onnxOnly: true } : {}) }),
      },
    },
    projectId,
  );

  if (!model.ok) return { runId: imported.runId, name: imported.modelName, hasModel: false, note: model.note, status: imported.status, scoring: null };

  const artifact = model.artifact;
  const registered = await registerBrowserModel(projectId, artifact, {
    assetId: modelAssetId(imported.runId),
    module: "modelBuilder",
    inputs: [id],
    metadata: {
      source: "run",
      ...(imported.ir ? { targetColumn: imported.ir.data.target } : {}),
      ...(graph ? { modelGraphId: graph.id } : {}),
      trainingRunId: id,
      ...(dataset ? { datasetAssetId: dataset.id } : {}),
      dataVersionId: imported.datasetVersionId,
      ...(imported.datasetVersionNumber ? { datasetVersionNumber: imported.datasetVersionNumber } : {}),
      taskType: artifact.heads?.[0]?.taskType ?? (artifact.modality.output === "regression" ? "regression" : "classification"),
      runtime: imported.runtime,
      portableRunId: imported.runId,
    },
  });
  if (!registered) {
    upsertAsset({ ...(getAsset(id, projectId) as NonNullable<ReturnType<typeof getAsset>>), metadata: { importState: "record", modelNote: "the model could not be stored in this browser" } }, projectId);
    return { runId: imported.runId, name: imported.modelName, hasModel: false, note: "the model could not be stored in this browser", status: imported.status, scoring: null };
  }
  const path = browserModelPath(registered.asset.id);
  upsertAsset({ ...(getAsset(id, projectId) as NonNullable<ReturnType<typeof getAsset>>), metadata: { modelPath: path, modelAssetId: registered.asset.id, location: "browser" } }, projectId);
  return { runId: imported.runId, name: imported.modelName, hasModel: true, note: null, status: imported.status, scoring: null };
}

async function modelTools() {
  const tf = await import("@tensorflow/tfjs");
  return { tf, serialize: serializeModelArtifact };
}

/** The X-ray frames a run's event log holds (the runner's --xray), kept with its record. */
export function xrayFramesIn(log: string): Record<string, unknown>[] {
  return log.split("\n").flatMap((line) => {
    if (!line.includes('"xray"')) return [];
    try {
      const event = JSON.parse(line) as { kind?: unknown; frame?: unknown };
      return event.kind === "xray" && event.frame ? [{ kind: "xray", ...(event.frame as Record<string, unknown>) }] : [];
    } catch {
      return [];
    }
  });
}

async function keepImportedXray(projectId: string, files: ReturnType<typeof folderFiles>, imported: ImportedRun): Promise<void> {
  try {
    const bytes = await files.bytes(`${imported.runPath}/events.jsonl`);
    const frames = bytes ? xrayFramesIn(new TextDecoder().decode(bytes)) : [];
    if (!frames.length) return;
    const design = imported.designSnapshot as { nodes?: never[]; connections?: never[] } | null | undefined;
    const { keepXray } = await import("@/lib/xray/store");
    await keepXray(runAssetId(imported.runId), projectId, { frames, epochs: imported.history, nodes: design?.nodes ?? [], connections: design?.connections ?? [], batchSize: imported.settings.batchSize, rows: null });
  } catch {
    // The run is imported without its X-ray.
  }
}

/**
 * The ONNX file a run's own runner exported (PyTorch's, when the `onnx` package was in the environment), kept in the project's storage and noted on the run's record
 * (`portableOnnx`), so that Deployment can build from the very file the run made, with no folder open (docs/native-port/19 E). Only the file `run.json` hashed is kept: one
 * that was changed or damaged afterwards is left. A run without a model (a layer the browser does not have) keeps its file too.
 */
export async function keepImportedOnnx(projectId: string, files: ReturnType<typeof folderFiles>, imported: Pick<ImportedRun, "runId" | "runPath" | "onnxPath" | "onnxSha256">, classNames?: readonly string[] | null): Promise<void> {
  if (!imported.onnxPath || !imported.onnxPath.startsWith(`${imported.runPath}/`)) return;
  const record = getAsset(runAssetId(imported.runId), projectId);
  if (!record) return;
  // The file is looked for once: a run whose file was changed or has gone is noted, and not read again at every look at the folder.
  const unusable = () => void upsertAsset({ ...record, metadata: { portableOnnxUnusable: true } }, projectId);
  try {
    const bytes = await files.bytes(imported.onnxPath);
    if (!bytes || (imported.onnxSha256 && `sha256:${await sha256(bytes)}` !== imported.onnxSha256)) return unusable();
    const info = readOnnxFile(bytes);
    const stored = await putBlob(projectId, new Blob([bytes as BlobPart], { type: "application/octet-stream" }));
    // The file does not say what its classes are called; the design the run was made from does. Only when there is a name for each score the file gives.
    const width = info.outputs[0]?.shape?.at(-1);
    const named = classNames && classNames.length > 0 && (typeof width !== "number" || width === classNames.length) ? [...classNames] : null;
    upsertAsset({ ...record, metadata: { portableOnnx: { fileName: imported.onnxPath.split("/").pop() ?? "model.onnx", hash: stored.hash, size: stored.size, info, ...(named ? { classNames: named } : {}) } } }, projectId);
  } catch {
    // The run is imported without it.
    unusable();
  }
}

/** A run imported before its ONNX file was kept (or whose file was not there then): looked at once more, from the folder's own record of the run. */
async function keepKnownOnnx(projectId: string, files: ReturnType<typeof folderFiles>, index: Project, folder: Extract<RunFolder, { state: "finished" }>): Promise<void> {
  const record = getAsset(runAssetId(folder.id), projectId);
  const onnx = folder.run.artifacts.onnx;
  if (!record || !onnx || record.metadata.portableOnnx || record.metadata.portableOnnxUnusable) return;
  await keepImportedOnnx(projectId, files, { runId: folder.id, runPath: folder.path, onnxPath: onnx.path, onnxSha256: onnx.sha256 }, await classesOfRun(files, index, folder.run));
}

/** The explanations a run made with Captum (the runner's --explain), kept as the model's own: a table's as its SHAP values, pictures as a batch of picture explanations. */
export async function keepImportedExplanations(projectId: string, files: ReturnType<typeof folderFiles>, imported: ImportedRun): Promise<void> {
  try {
    const bytes = await files.bytes(`${imported.runPath}/explanations.json`);
    if (!bytes) return;
    const record = JSON.parse(new TextDecoder().decode(bytes)) as { format?: string; version?: number; tabular?: ShapExplanation | null; images?: ExplainedImage[] | null; labels?: string[] };
    if (record.format !== "dlway-run-explanations" || record.version !== 1) return;
    const id = modelAssetId(imported.runId);
    if (record.tabular?.rows?.length && Array.isArray(record.tabular.features)) {
      const { saveExplanation } = await import("@/lib/ml/explain/record");
      await saveExplanation(projectId, { model: { id, name: imported.modelName }, shap: record.tabular, inputs: [id] });
    }
    if (record.images?.length) {
      const { keepBatch } = await import("@/lib/ml/explain/image/store");
      await keepBatch(projectId, id, { at: imported.finishedAt, part: "test", methods: ["integrated", "gradcam"], steps: record.images[0].maps.integrated?.steps ?? 50, classIndex: null, images: record.images, sanity: [], labels: {} });
    }
  } catch {
    // The run is imported without its explanations.
  }
}

// ── Looking at the folder ───────────────────────────────────────────────────

const inFlight = new Map<string, Promise<CheckResult>>();

/**
 * Looks at the project folder's `dlway/runs/` and imports the finished runs the Studio does not know yet. `prompt` is only for a click handler (a browser
 * asks for permission to read a folder again only then). Looking twice at once is looking once.
 */
export function checkForNewRuns(projectId: string, options: { prompt: boolean; now?: number }): Promise<CheckResult> {
  const running = inFlight.get(projectId);
  if (running) return running;
  const job = look(projectId, options).finally(() => inFlight.delete(projectId));
  inFlight.set(projectId, job);
  return job;
}

async function look(projectId: string, options: { prompt: boolean; now?: number }): Promise<CheckResult> {
  setRunFolders(projectId, { checking: true });
  try {
    const access = await accessProjectFolder(projectId, { prompt: options.prompt });
    if (!access.ok) return finish(projectId, { ok: false, reason: access.reason, quiet: true });
    let index;
    try {
      index = await readProjectIndex(access.root);
    } catch (error) {
      return finish(projectId, { ok: false, reason: error instanceof PortableWriteError ? error.message : error instanceof Error ? error.message : String(error), quiet: false });
    }
    if (!index) return finish(projectId, { ok: false, reason: "This project's folder has no dlway.json yet. Export the project first (Export portable project).", quiet: true });

    const files = folderFiles(access.root);
    const folders = await scanRuns(files, options.now ?? Date.now());
    const known = knownRunIds(projectId);
    const removed = dismissedRunIds(projectId);
    const imported: ImportedSummary[] = [];
    let skipped = 0;
    let dismissed = 0;
    for (const folder of folders) {
      if (folder.state !== "finished") continue;
      if (known.has(folder.id)) {
        skipped++;
        await keepKnownOnnx(projectId, files, index, folder);
        continue;
      }
      if (removed.has(folder.id)) {
        dismissed++;
        continue;
      }
      const read = await readFinishedRun({ files, index, run: folder.run, runPath: folder.path, tools: modelTools });
      const summary = await recordImportedRun(projectId, read.imported, read.model);
      await keepImportedXray(projectId, files, read.imported);
      await keepImportedOnnx(projectId, files, read.imported, read.imported.ir?.data.classes ?? (await classesOfRun(files, index, folder.run)));
      if (summary.hasModel) await keepImportedExplanations(projectId, files, read.imported);
      // Scored on the folder's own data and split, so Compare lists it. An extra: whatever happens, the run is imported.
      if (summary.hasModel && read.model.ok) {
        const trainingRun = getAsset(runAssetId(read.imported.runId), projectId);
        summary.scoring = await scoreImportedRun({ projectId, files, index, imported: read.imported, artifact: read.model.artifact, modelAssetId: modelAssetId(read.imported.runId), inputs: trainingRun?.inputs ?? [] });
      }
      imported.push(summary);
    }
    const waiting = folders.filter((folder): folder is WaitingRun => folder.state !== "finished");
    return finish(projectId, { ok: true, imported, waiting, known: skipped, dismissed });
  } catch (error) {
    return finish(projectId, { ok: false, reason: error instanceof Error ? error.message : String(error), quiet: false });
  }
}

function finish(projectId: string, result: CheckResult): CheckResult {
  // A project with no folder or no portable project in it has nothing to say; a dlway.json that cannot be read does.
  setRunFolders(projectId, { checking: false, checkedAt: Date.now(), waiting: result.ok ? result.waiting : [], dismissed: result.ok ? result.dismissed : 0, message: result.ok || result.quiet ? null : result.reason });
  return result;
}
