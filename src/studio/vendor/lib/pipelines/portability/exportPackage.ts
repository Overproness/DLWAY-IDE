"use client";

// Export of a pipeline as a self-contained package (plan §13.3, "packaged"). A package is a .dlway dataset bundle — so the
// Data Hub can open it too — plus the pipeline itself and what its steps read that a dataset bundle doesn't hold:
//
//   manifest.json                     the bundle's manifest, plus `pipelinePackage` (this file's own description)
//   pipeline.json                     the same file "Export…" writes (steps, settings, connections)
//   datasets/…, blobs/…               every dataset the steps read, with the versions they use
//   models/<assetId>.json             each model a step reads (browser-stored, or read from the connected project folder)
//   fitted/<assetId>.json             each fitted preprocessing a step reads
//   recipes/<assetId>.json            each saved Data Hub recipe a step applies (its join partners' datasets come too)
//   workflows/<assetId>.json          each Model Builder graph / PrepFlow workflow a step reads
//
// What is NOT included is listed, with the reason, in the manifest and in what the person sees before saving: a model whose file
// is in a project folder that isn't connected, and anything already missing from the project. Like the definition file, a
// package never holds the project's id, the trust given to code, a schedule or run history.

import { getAsset, type ProjectAsset } from "@/lib/project-store";
import { useDatasetStore } from "@/lib/dataHub/store/datasetStore";
import { planExport, writeBundle, type ExportPlan, type ExportSelection } from "@/lib/dataHub/bundle/exportBundle";
import { getBlobByHash } from "@/lib/dataHub/storage/opfs";
import { isBrowserModelAsset } from "@/lib/ml/browserModels";
import { isFittedPreprocessingAsset } from "@/lib/ml/fittedPreprocessing";
import { isValidModelArtifactFile } from "@/lib/ml/modelArtifact";
import { getRecipe, type TransformRecipeRecord } from "@/lib/dataHub/transform/recipeStore";
import type { ZipSink } from "@/lib/dataHub/bundle/zip";
import { listAssetSlots, type AssetSlot } from "../assets/references";
import { ensureDatasetStoreLoaded } from "../assets/ensureDatasetStoreLoaded";
import { currentGraph } from "../definitions/currentGraph";
import type { PipelineDefinition } from "../types";
import { buildPipelineExport, serializePipelineExport, type PipelineExportFile } from "./exportDefinition";
import { accessProjectFolder, readTextFrom } from "./projectFolder";

export const PACKAGE_FORMAT = "dlway-pipeline-package";
export const PACKAGE_FORMAT_VERSION = 1;
export const PACKAGE_EXTENSION = ".dlway-package";
export const PIPELINE_ENTRY = "pipeline.json";

export const PACKAGE_NOTICE =
  "Package: this file carries the datasets, models, fitted preprocessing, recipes and workflows the pipeline's steps read, so it can be imported somewhere else and work there. " +
  "Code steps are never trusted on import, schedules are not exported, and nothing here runs until it is imported, reviewed and published.";

export const PACKAGE_README = `This is a DLWAY pipeline package (${PACKAGE_EXTENSION}).

It holds a pipeline and what its steps read: datasets (with their files), models, fitted preprocessing, recipes and saved workflows.
Open DLWAY, go to Pipelines, choose Import, and pick this file. It is imported as a new draft, nothing is published,
scheduled or run, and the datasets, models and workflows are added to the project as copies.

It is a zip archive, and its datasets are a standard .dlway bundle, so the Data Hub can open it too:
manifest.json describes the contents, pipeline.json is the pipeline, datasets/ and blobs/ hold the data,
models/ the trained models, fitted/ fitted preprocessing, recipes/ saved Data Hub recipes and workflows/ the saved Model
Builder and PrepFlow graphs.
`;

export const modelEntryPath = (assetId: string) => `models/${assetId}.json`;
export const workflowEntryPath = (assetId: string) => `workflows/${assetId}.json`;
export const fittedEntryPath = (assetId: string) => `fitted/${assetId}.json`;
export const recipeEntryPath = (assetId: string) => `recipes/${assetId}.json`;

/** Asset ids become file names inside the package, so only plain ones are accepted (on export and on import). */
export const SAFE_ASSET_ID = /^[A-Za-z0-9_-]{1,120}$/;

export interface PackageFittedInfo {
  assetId: string;
  name: string;
  metadata: Record<string, unknown>;
  size: number;
}

export interface PackageRecipeInfo {
  assetId: string;
  name: string;
  size: number;
}

export interface PackageModelInfo {
  assetId: string;
  name: string;
  /** Where the model was when it was packaged: browser storage, or a file in the project folder. */
  origin?: "browser" | "disk";
  /** What was known about the model — enough to list it and to be picked from Deploy and Fine-Tune. */
  metadata: Record<string, unknown>;
  size: number;
}

export interface PackageWorkflowInfo {
  assetId: string;
  type: "prepFlow" | "modelGraph";
  name: string;
  size: number;
}

export interface PackageNotIncluded {
  name: string;
  assetType: string;
  reason: string;
}

/** The `pipelinePackage` field of the manifest. */
export interface PackageInfo {
  format: typeof PACKAGE_FORMAT;
  formatVersion: number;
  pipelineName: string;
  pipelineFile: typeof PIPELINE_ENTRY;
  models: PackageModelInfo[];
  workflows: PackageWorkflowInfo[];
  fitted: PackageFittedInfo[];
  recipes: PackageRecipeInfo[];
  notIncluded: PackageNotIncluded[];
}

/** The model settings that mean something in another project (ids of runs and datasets in this one do not). */
export const MODEL_METADATA_KEYS = ["targetColumn", "taskType", "epochs", "metrics"] as const;

export interface PackagePlan {
  file: PipelineExportFile;
  bundle: ExportPlan;
  info: PackageInfo;
  /** Model assets: the hash of the browser-stored file each was found under, or the text of a file read from the project folder. */
  models: { asset: ProjectAsset; hash?: string; text?: string }[];
  fitted: { asset: ProjectAsset; hash: string }[];
  recipes: { asset: ProjectAsset; record: TransformRecipeRecord }[];
  workflows: ProjectAsset[];
  datasets: { id: string; name: string; versions: number }[];
  totalBytes: number;
}

export type PackagePlanResult = { ok: true; plan: PackagePlan } | { ok: false; message: string };

const WORKFLOW_TYPES = ["prepFlow", "modelGraph"] as const;
const byteLength = (text: string) => new TextEncoder().encode(text).length;

/** What a recipe carries that isn't its own steps: the id of the dataset it was built on is not a package matter, but the
 *  datasets its join and union steps read are — they must be in the package for the recipe to run anywhere else. */
function recipeSecondaryDatasetIds(record: TransformRecipeRecord): string[] {
  const ids = new Set<string>();
  for (const step of record.pipeline.steps) {
    const id = (step.params as Record<string, unknown> | undefined)?.secondaryDatasetId;
    if (typeof id === "string" && id !== "") ids.add(id);
  }
  return [...ids];
}

/** The recipe as it travels: without the project it was made in. */
export function packagedRecipe(record: TransformRecipeRecord): Omit<TransformRecipeRecord, "projectId"> {
  const { projectId: _projectId, ...rest } = record;
  void _projectId;
  return rest;
}

/** A model file that lives in the project folder (a `modelArtifact` asset that has a `path`), read from the connected folder. */
async function readDiskModel(projectId: string, path: string): Promise<{ ok: true; text: string } | { ok: false; reason: string }> {
  const access = await accessProjectFolder(projectId, { prompt: false });
  if (!access.ok) return { ok: false, reason: `its file is in the project folder, which isn't connected right now (${access.reason})` };
  const segments = path.split("/").filter(Boolean);
  const fileName = segments.pop();
  if (!fileName || segments.some((s) => s === ".." || s === ".")) return { ok: false, reason: "its file path isn't usable" };
  let text: string | null = null;
  try {
    text = await readTextFrom(access.root, segments, fileName);
  } catch {
    text = null;
  }
  if (text === null) return { ok: false, reason: "its file is no longer in the project folder" };
  try {
    if (!isValidModelArtifactFile(JSON.parse(text))) return { ok: false, reason: "its file isn't a DLWAY model file" };
  } catch {
    return { ok: false, reason: "its file isn't readable" };
  }
  return { ok: true, text };
}

function workflowJson(asset: ProjectAsset): string {
  return JSON.stringify({ type: asset.type, name: asset.name, module: asset.module, metadata: asset.metadata });
}

/** What packaging this pipeline would include and leave out — nothing is read in full or written yet. */
export async function planPackage(projectId: string, definition: PipelineDefinition, now = new Date()): Promise<PackagePlanResult> {
  const built = await buildPipelineExport(projectId, definition, now);
  if (!built.ok) return built;
  const graph = await currentGraph(definition);
  if (!graph) return { ok: false, message: "This pipeline has nothing saved yet, so there is nothing to package." };

  try {
    await ensureDatasetStoreLoaded(projectId);
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : "The project's datasets couldn't be read." };
  }

  const slots = listAssetSlots(graph.nodes);
  const notIncluded: PackageNotIncluded[] = [];
  const skip = (slot: AssetSlot, assetType: string, reason: string) => {
    const name = getAsset(slot.assetId, projectId)?.name ?? slot.label;
    if (!notIncluded.some((n) => n.name === name && n.assetType === assetType && n.reason === reason)) notIncluded.push({ name, assetType, reason });
  };

  const store = useDatasetStore.getState();
  const datasetVersions = new Map<string, Set<string>>();
  const models = new Map<string, { asset: ProjectAsset; hash?: string; text?: string }>();
  const fitted = new Map<string, { asset: ProjectAsset; hash: string }>();
  const recipes = new Map<string, { asset: ProjectAsset; record: TransformRecipeRecord }>();
  const workflows = new Map<string, ProjectAsset>();
  /** Datasets a recipe's join partners need, with the version a step pinned for them (if it did). */
  const partnerDatasets: { slot: AssetSlot; datasetId: string; pinnedVersionId?: string }[] = [];

  const addDataset = (slot: AssetSlot, datasetId: string, pinnedVersionId?: string): boolean => {
    const dataset = store.datasets[datasetId];
    if (!dataset) return false;
    if (dataset.archive) {
      skip(slot, "dataset", `"${dataset.name}" is archived to disk, restore it first`);
      return false;
    }
    const versions = datasetVersions.get(dataset.id) ?? new Set<string>([dataset.currentVersionId]);
    if (pinnedVersionId) versions.add(pinnedVersionId);
    datasetVersions.set(dataset.id, versions);
    return true;
  };

  for (const slot of slots) {
    if (!SAFE_ASSET_ID.test(slot.assetId)) {
      skip(slot, slot.types[0], "its id can't be used as a file name");
      continue;
    }
    const asset = getAsset(slot.assetId, projectId);
    if (!asset) {
      skip(slot, slot.types[0], "it is already missing from this project");
      continue;
    }
    if (asset.type === "dataSource") {
      if (!store.datasets[asset.id]) skip(slot, "dataset", "it isn't a dataset the Data Hub holds");
      else addDataset(slot, asset.id, slot.pinnedVersionId);
    } else if (asset.type === "modelArtifact") {
      const hash = asset.metadata?.hash;
      const path = asset.metadata?.path;
      if (isBrowserModelAsset(asset) && typeof hash === "string") {
        if (!(await getBlobByHash(projectId, hash))) skip(slot, "model", "its file is missing from browser storage");
        else models.set(asset.id, { asset, hash });
      } else if (typeof path === "string") {
        const read = await readDiskModel(projectId, path);
        if (!read.ok) skip(slot, "model", read.reason);
        else models.set(asset.id, { asset, text: read.text });
      } else {
        skip(slot, "model", "it has no stored file");
      }
    } else if (asset.type === "fittedPreprocessing") {
      if (!isFittedPreprocessingAsset(asset)) skip(slot, "fitted preprocessing", "it isn't stored in this browser");
      else if (!(await getBlobByHash(projectId, asset.metadata.hash as string))) skip(slot, "fitted preprocessing", "its file is missing from browser storage");
      else fitted.set(asset.id, { asset, hash: asset.metadata.hash as string });
    } else if (asset.type === "transformRecipe") {
      const record = await getRecipe(asset.id);
      if (!record) {
        skip(slot, "recipe", "the recipe's steps are missing from this browser");
      } else {
        recipes.set(asset.id, { asset, record });
        for (const partner of recipeSecondaryDatasetIds(record)) {
          const pinned = (graph.nodes.find((n) => n.id === slot.nodeId)?.config as { secondary?: Record<string, { policy?: string; versionId?: string }> } | undefined)?.secondary;
          const pinnedVersionId = Object.values(pinned ?? {}).find((p) => p?.policy === "pinned" && typeof p.versionId === "string")?.versionId;
          partnerDatasets.push({ slot, datasetId: partner, pinnedVersionId });
        }
      }
    } else if ((WORKFLOW_TYPES as readonly string[]).includes(asset.type)) {
      if (!asset.metadata?.graph) skip(slot, asset.type, "it has no saved graph yet");
      else workflows.set(asset.id, asset);
    } else {
      skip(slot, asset.type, "this kind of asset can't be packaged");
    }
  }

  // The datasets a recipe's join and union steps read must travel with it.
  for (const { slot, datasetId, pinnedVersionId } of partnerDatasets) {
    if (!SAFE_ASSET_ID.test(datasetId) || !store.datasets[datasetId]) skip(slot, "dataset", `a dataset a recipe joins with ("${getAsset(datasetId, projectId)?.name ?? datasetId}") isn't in this project`);
    else addDataset(slot, datasetId, pinnedVersionId);
  }

  const selections: ExportSelection[] = [];
  const datasets: PackagePlan["datasets"] = [];
  for (const [datasetId, wanted] of datasetVersions) {
    const history = await store.loadVersionHistory(datasetId);
    const existing = history.filter((v) => wanted.has(v.id));
    // A pin to a version that is gone can't be carried; the imported step falls back to the latest one.
    if (existing.length === 0) {
      notIncluded.push({ name: store.datasets[datasetId].name, assetType: "dataset", reason: "none of the versions it uses could be found" });
      continue;
    }
    selections.push({ datasetId, versionIds: existing.map((v) => v.id) });
    datasets.push({ id: datasetId, name: store.datasets[datasetId].name, versions: existing.length });
  }

  let bundle: ExportPlan;
  try {
    bundle = selections.length > 0 ? await planExport(selections) : { entries: [], blobs: [], totalBytes: 0 };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : "The datasets couldn't be prepared for a package." };
  }

  const modelList = [...models.values()];
  const fittedList = [...fitted.values()];
  const recipeList = [...recipes.values()];
  const workflowList = [...workflows.values()];
  const info: PackageInfo = {
    format: PACKAGE_FORMAT,
    formatVersion: PACKAGE_FORMAT_VERSION,
    pipelineName: definition.name,
    pipelineFile: PIPELINE_ENTRY,
    models: modelList.map(({ asset, text }) => ({
      assetId: asset.id,
      name: asset.name,
      origin: text !== undefined ? ("disk" as const) : ("browser" as const),
      size: text !== undefined ? byteLength(text) : typeof asset.metadata.size === "number" ? asset.metadata.size : 0,
      metadata: Object.fromEntries(
        [...MODEL_METADATA_KEYS, "featureNames", "classNames", "modality", "savedAt"].filter((k) => asset.metadata[k] !== undefined).map((k) => [k, asset.metadata[k]]),
      ),
    })),
    workflows: workflowList.map((asset) => ({ assetId: asset.id, type: asset.type as "prepFlow" | "modelGraph", name: asset.name, size: byteLength(workflowJson(asset)) })),
    fitted: fittedList.map(({ asset }) => ({
      assetId: asset.id,
      name: asset.name,
      size: typeof asset.metadata.size === "number" ? asset.metadata.size : 0,
      metadata: Object.fromEntries(["stepCount", "rowsFitted", "inputColumns", "outputColumns", "fittedAt"].filter((k) => asset.metadata[k] !== undefined).map((k) => [k, asset.metadata[k]])),
    })),
    recipes: recipeList.map(({ asset, record }) => ({ assetId: asset.id, name: asset.name, size: byteLength(JSON.stringify(packagedRecipe(record))) })),
    notIncluded,
  };

  const file: PipelineExportFile = { ...built.file, contents: "package", notice: PACKAGE_NOTICE };
  const totalBytes = bundle.totalBytes + [...info.models, ...info.workflows, ...info.fitted, ...info.recipes].reduce((s, m) => s + m.size, 0);
  return { ok: true, plan: { file, bundle, info, models: modelList, fitted: fittedList, recipes: recipeList, workflows: workflowList, datasets, totalBytes } };
}

/** Streams the package into `sink`; returns the bytes written. */
export async function writePackage(
  projectId: string,
  plan: PackagePlan,
  sink: ZipSink,
  opts: { signal?: AbortSignal; onProgress?: (bytesDone: number, bytesTotal: number) => void } = {},
): Promise<number> {
  const encoder = new TextEncoder();
  return writeBundle(projectId, plan.bundle, sink, {
    ...opts,
    extras: {
      readme: PACKAGE_README,
      manifest: { pipelinePackage: plan.info },
      entries: async (writer) => {
        await writer.addBytes(PIPELINE_ENTRY, encoder.encode(serializePipelineExport(plan.file)));
        for (const { asset, hash, text } of plan.models) {
          opts.signal?.throwIfAborted();
          if (text !== undefined) {
            await writer.addBytes(modelEntryPath(asset.id), encoder.encode(text));
            continue;
          }
          const file = hash ? await getBlobByHash(projectId, hash) : null;
          if (!file) throw new Error(`The model "${asset.name}" is no longer in browser storage, so the package would be incomplete.`);
          await writer.addStream(modelEntryPath(asset.id), file.stream(), { signal: opts.signal });
        }
        for (const { asset, hash } of plan.fitted) {
          opts.signal?.throwIfAborted();
          const file = await getBlobByHash(projectId, hash);
          if (!file) throw new Error(`The fitted preprocessing "${asset.name}" is no longer in browser storage, so the package would be incomplete.`);
          await writer.addStream(fittedEntryPath(asset.id), file.stream(), { signal: opts.signal });
        }
        for (const { asset, record } of plan.recipes) await writer.addBytes(recipeEntryPath(asset.id), encoder.encode(JSON.stringify(packagedRecipe(record))));
        for (const asset of plan.workflows) await writer.addBytes(workflowEntryPath(asset.id), encoder.encode(workflowJson(asset)));
      },
    },
  });
}

/** A file name for the download, from the pipeline's name. */
export function packageFileName(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return `${slug || "pipeline"}${PACKAGE_EXTENSION}`;
}
