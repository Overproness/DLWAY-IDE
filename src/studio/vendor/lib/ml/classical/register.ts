// Registering a saved classical model in a project as a `modelArtifact` asset, so a pipeline's Evaluate step (and the Compare models page) can find
// it like any other model. The asset is tagged storage "classical" and NOT "browser": the browser-model lists feed pickers that load TF.js files
// (Deployment, Model Builder, Batch predict), and a classical model must not appear there.

import { getAsset, getProjectAssets, upsertAsset, type ProjectAsset, type ProjectAssetModule } from "@/lib/project-store";
import { saveClassicalModel, loadClassicalModel } from "./store";
import type { ClassicalModelFile } from "./types";

export interface RegisterClassicalModelOptions {
  /** Use this id for the model's asset (registering again with it updates that asset). */
  assetId?: string;
  module?: ProjectAssetModule;
  /** Assets this model derives from: the training run, the data version, the graph. */
  inputs?: string[];
  /** Return the model's existing asset when a classical model with identical stored content is already registered, instead of adding a copy: the
   *  same seed on the same rows gives the same file, so training again must not pile up duplicates. */
  reuseExisting?: boolean;
  /** Extra metadata to record (the step that made it, how it scored). */
  metadata?: Record<string, unknown>;
}

export function isClassicalModelAsset(asset: ProjectAsset | null | undefined): boolean {
  return !!asset && asset.type === "modelArtifact" && asset.metadata?.classical === true && typeof asset.metadata?.hash === "string";
}

/** Why a pipeline package, a publish step or the Copilot does not take a classical model, in words: they are built for networks and Hugging Face models. The Deployment screen deploys one as a web page. */
export function classicalDeploymentRefusal(name: string, algorithm?: unknown): string {
  const kind = typeof algorithm === "string" ? algorithm.replace(/_/g, " ") : "classical-ML";
  return `"${name}" is a ${kind} model. Pipeline packages, publish steps and the Copilot cover neural networks and Hugging Face models for now. Deploy it as a web page from the Deployment screen; in a pipeline it can be scored (Evaluate model, Batch predict), compared and explained.`;
}

/** The classical models of a project: the ones the model pickers for deployment leave out. */
export function listClassicalModelAssets(projectId: string): ProjectAsset[] {
  return getProjectAssets(projectId).filter((a) => isClassicalModelAsset(a));
}

/** Stores the model and registers its asset. */
export async function registerClassicalModel(projectId: string, file: ClassicalModelFile, options: RegisterClassicalModelOptions = {}): Promise<{ asset: ProjectAsset; hash: string; size: number } | null> {
  const saved = await saveClassicalModel(projectId, file);
  if (options.reuseExisting) {
    const existing = getProjectAssets(projectId).find((a) => isClassicalModelAsset(a) && a.metadata.hash === saved.hash);
    if (existing) return { asset: existing, hash: saved.hash, size: saved.size };
  }
  const asset = upsertAsset(
    {
      ...(options.assetId ? { id: options.assetId } : {}),
      type: "modelArtifact",
      name: file.name,
      status: "ready",
      module: options.module ?? "modelBuilder",
      inputs: options.inputs ?? [],
      metadata: {
        classical: true,
        storage: "classical",
        algorithm: file.algorithm,
        taskType: file.task,
        targetColumn: file.targetColumn,
        featureNames: file.encoding.headers,
        ...(file.classes ? { classNames: file.classes } : {}),
        seed: file.seed,
        trainRows: file.trainRows,
        savedAt: new Date().toISOString(),
        hash: saved.hash,
        size: saved.size,
        ...options.metadata,
      },
    },
    projectId,
  );
  return asset ? { asset, hash: saved.hash, size: saved.size } : null;
}

/** The saved model behind a classical model asset; null when the asset is not one or its stored copy is gone. */
export async function loadClassicalModelOfAsset(projectId: string, assetId: string): Promise<ClassicalModelFile | null> {
  const asset = getAsset(assetId, projectId);
  if (!asset || !isClassicalModelAsset(asset)) return null;
  return loadClassicalModel(projectId, asset.metadata.hash as string);
}
