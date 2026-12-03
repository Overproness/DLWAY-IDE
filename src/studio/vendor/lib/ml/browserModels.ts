// Models kept in browser storage (the project's OPFS blob store, keyed by content hash) rather than
// as files in a project folder — what a pipeline's training step or an in-browser fine-tune produces
// when no folder is open. Each is registered as a `modelArtifact` project asset carrying the blob's
// hash, so it survives reloads and shows up in the same model pickers as models saved to disk.
//
// A model is addressed by its asset (`browser:<assetId>`), never by its display name: two runs of a
// model called "my-model" are two assets and neither overwrites the other.
//
// Deliberately imports no TF.js — modelArtifact.ts only loads it lazily, and these lists are read
// from views that must stay light.

import { clearBlobReferences, gcProject, getBlobByHash } from "@/lib/dataHub/storage/opfs";
import { getAsset, getProjectAssets, removeAsset, upsertAsset, type ProjectAsset, type ProjectAssetModule } from "@/lib/project-store";
import { isModelEncoderRef, type ModelArtifactFile, type ModelArtifactModality } from "./modelArtifact";
import { loadModelArtifact, saveModelArtifact } from "./modelArtifactStore";
import type { ModelRegistryEntry } from "./modelRegistry";

export const BROWSER_MODEL_PREFIX = "browser:";

export function browserModelPath(assetId: string): string {
  return `${BROWSER_MODEL_PREFIX}${assetId}`;
}

export function isBrowserModelPath(path: string): boolean {
  return path.startsWith(BROWSER_MODEL_PREFIX);
}

export function browserModelAssetId(path: string): string {
  return path.slice(BROWSER_MODEL_PREFIX.length);
}

/** What the model was trained to predict — `taskType` is "classification", "binary" or "regression". */
function modalityOf(metadata: Record<string, unknown>): ModelArtifactModality {
  const stored = metadata.modality as ModelArtifactModality | undefined;
  if (stored?.input && stored.output) return stored;
  return { input: "tabular", output: metadata.taskType === "regression" ? "regression" : "classification" };
}

export function isBrowserModelAsset(asset: ProjectAsset): boolean {
  return asset.type === "modelArtifact" && asset.metadata?.storage === "browser" && typeof asset.metadata?.hash === "string";
}

function toEntry(asset: ProjectAsset): ModelRegistryEntry {
  const metadata = asset.metadata ?? {};
  return {
    name: asset.name,
    path: browserModelPath(asset.id),
    kind: "model",
    modality: modalityOf(metadata),
    framework: "tfjs",
    savedAt: typeof metadata.savedAt === "string" ? metadata.savedAt : new Date(asset.updatedAt).toISOString(),
    sizeBytes: typeof metadata.size === "number" ? metadata.size : 0,
    storage: "browser",
    assetId: asset.id,
    encoder: isModelEncoderRef(metadata.encoder) ? metadata.encoder : undefined,
  };
}

/** The browser-stored models of a project, newest first. A model a verification made (lib/repro/verify) is left out unless asked for: it repeats a model the person made and must never pass for the newest one. */
export function listBrowserModels(projectId: string | null, options: { includeVerification?: boolean } = {}): ModelRegistryEntry[] {
  if (!projectId) return [];
  return getProjectAssets(projectId)
    .filter((asset) => isBrowserModelAsset(asset) && (options.includeVerification === true || asset.metadata?.role !== "verification"))
    .map(toEntry)
    .sort((a, b) => b.savedAt.localeCompare(a.savedAt));
}

/** Loads the stored artifact behind a `browser:<assetId>` path; null when the asset or its blob is gone. */
export async function readBrowserModelArtifact(projectId: string | null, path: string): Promise<ModelArtifactFile | null> {
  if (!projectId || !isBrowserModelPath(path)) return null;
  const asset = getAsset(browserModelAssetId(path), projectId);
  const hash = asset?.metadata?.hash;
  if (!asset || typeof hash !== "string") return null;
  return loadModelArtifact(projectId, hash);
}

export interface RegisterBrowserModelOptions {
  /** Use this id for the model's asset (registering again with it updates that asset instead of adding another). */
  assetId?: string;
  /** Return the model's existing asset when one with identical stored content is already registered,
   *  instead of adding a duplicate (importing the same file twice). */
  reuseExisting?: boolean;
  module?: ProjectAssetModule;
  /** Assets this model derives from (a training run, usually). */
  inputs?: string[];
  /** Extra metadata to record — the target column, metrics, the model it was fine-tuned from. */
  metadata?: Record<string, unknown>;
}

/** Stores `artifact` in browser storage and registers it as a new `modelArtifact` asset. */
export async function registerBrowserModel(
  projectId: string,
  artifact: ModelArtifactFile,
  options: RegisterBrowserModelOptions = {},
): Promise<{ asset: ProjectAsset; hash: string; size: number } | null> {
  const saved = await saveModelArtifact(projectId, artifact);
  if (options.reuseExisting) {
    const existing = getProjectAssets(projectId).find((a) => isBrowserModelAsset(a) && a.metadata.hash === saved.hash);
    if (existing) return { asset: existing, hash: saved.hash, size: saved.size };
  }
  const asset = upsertAsset(
    {
      ...(options.assetId ? { id: options.assetId } : {}),
      type: "modelArtifact",
      name: artifact.modelName,
      status: "ready",
      module: options.module ?? "modelBuilder",
      inputs: options.inputs ?? [],
      metadata: {
        framework: artifact.framework,
        storage: "browser",
        hash: saved.hash,
        size: saved.size,
        featureNames: artifact.featureNames,
        classNames: artifact.classNames,
        modality: artifact.modality,
        ...(artifact.encoder ? { encoder: artifact.encoder } : {}),
        savedAt: artifact.savedAt,
        ...options.metadata,
      },
    },
    projectId,
  );
  return asset ? { asset, hash: saved.hash, size: saved.size } : null;
}

export interface DeleteBrowserModelResult {
  removed: boolean;
  /** Bytes given back; 0 when another asset in the project still holds the same stored content. */
  freedBytes: number;
  /** The other assets that name the same stored content, which is why its bytes stayed. */
  sharedWith: string[];
}

/** Deletes a model kept in browser storage: its asset, and its bytes unless another asset in the project names the same
 *  stored content. The blob's reference count cannot decide that: registering identical content again bumps the count and, with
 *  `reuseExisting`, adds no asset, so a count above zero may be only stale references. A record that names the model by id (a
 *  training run) is left as it is; it is history, and a view can see the asset is gone. */
export async function deleteBrowserModel(projectId: string, assetId: string): Promise<DeleteBrowserModelResult> {
  const asset = getAsset(assetId, projectId);
  if (!asset || !isBrowserModelAsset(asset)) return { removed: false, freedBytes: 0, sharedWith: [] };
  const hash = asset.metadata.hash as string;
  removeAsset(assetId, projectId);
  const sharedWith = getProjectAssets(projectId).filter((other) => JSON.stringify(other).includes(hash)).map((other) => other.id);
  if (sharedWith.length > 0) return { removed: true, freedBytes: 0, sharedWith };
  const freedBytes = (await getBlobByHash(projectId, hash))?.size ?? 0;
  await clearBlobReferences(projectId, hash);
  await gcProject(projectId).catch(() => {});
  return { removed: true, freedBytes, sharedWith: [] };
}

/** True once a model saved on disk has been imported into browser storage (matched by its path and
 *  save time, so a model re-saved under the same name counts as a new one). */
export function isImportedFromDisk(projectId: string | null, entry: ModelRegistryEntry): boolean {
  if (!projectId) return false;
  return getProjectAssets(projectId).some(
    (a) => isBrowserModelAsset(a) && a.metadata.sourcePath === entry.path && a.metadata.sourceSavedAt === entry.savedAt,
  );
}

/** Copies a model saved under the project folder into browser storage so pipelines can use it. The
 *  same content is never registered twice. */
export async function importDiskModel(
  projectId: string,
  entry: Pick<ModelRegistryEntry, "path" | "savedAt">,
  artifact: ModelArtifactFile,
  /** What the caller knows of the model that the file does not say: the column it predicts, the graph and dataset it was trained from. */
  extra: { inputs?: string[]; metadata?: Record<string, unknown> } = {},
) {
  const source = { source: "disk", sourcePath: entry.path, sourceSavedAt: entry.savedAt };
  const known = extra.metadata ?? {};
  const registered = await registerBrowserModel(projectId, artifact, {
    reuseExisting: true,
    inputs: extra.inputs,
    metadata: { ...source, taskType: artifact.modality.output === "regression" ? "regression" : "classification", ...known },
  });
  // The same content may already be registered (trained here, or imported before): note where this
  // copy came from so the file no longer offers to be imported again, and add what is known of it now.
  if (registered && (registered.asset.metadata.sourcePath !== entry.path || Object.entries(known).some(([key, value]) => registered.asset.metadata[key] !== value))) {
    upsertAsset({ ...registered.asset, metadata: { ...source, ...known } }, projectId);
  }
  return registered;
}
