// Finding a model a board's live signal can drive: the project's own trained models that read numbers (not text or pictures), loaded and ready to run.

import { isBrowserModelAsset } from "@/lib/ml/browserModels";
import { loadModelArtifact } from "@/lib/ml/modelArtifactStore";
import { modelReadsImages, resolveModelHead } from "@/lib/ml/modelHeads";
import { getAsset, getProjectAssets } from "@/lib/project-store";
import type { LiveModel } from "./livePredictor";

export interface LiveModelChoice {
  id: string;
  name: string;
  /** What it reads, when the model recorded it. */
  inputs: string[];
}

/** The models in the project that are kept in this browser and read columns of numbers. */
export function listLiveModels(projectId: string): LiveModelChoice[] {
  return getProjectAssets(projectId)
    .filter((asset) => asset.type === "modelArtifact" && isBrowserModelAsset(asset) && asset.metadata?.role !== "verification")
    .map((asset) => ({ id: asset.id, name: asset.name, inputs: Array.isArray(asset.metadata?.featureNames) ? (asset.metadata!.featureNames as string[]) : [] }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export async function resolveLiveModel(projectId: string, modelAssetId: string): Promise<{ ok: true; model: LiveModel } | { ok: false; message: string }> {
  const asset = getAsset(modelAssetId, projectId);
  if (!asset) return { ok: false, message: "That model is no longer in the project." };
  if (!isBrowserModelAsset(asset)) return { ok: false, message: `The model "${asset.name}" is saved on disk, not in this browser. Import it into the project first.` };
  const artifact = await loadModelArtifact(projectId, asset.metadata.hash as string);
  if (!artifact) return { ok: false, message: `The stored copy of "${asset.name}" is missing or damaged. Train or import it again.` };
  if (artifact.encoder || modelReadsImages(artifact)) return { ok: false, message: `"${asset.name}" reads ${artifact.encoder?.kind === "text" ? "text" : "pictures"}, not the numbers a board prints.` };
  const featureNames = artifact.featureNames ?? (asset.metadata.featureNames as string[] | undefined);
  if (!featureNames?.length) return { ok: false, message: `"${asset.name}" does not record which inputs it reads, so it cannot be fed from a board.` };
  const resolved = resolveModelHead({ artifact, metadata: asset.metadata, modelName: asset.name });
  if (!resolved.ok) return { ok: false, message: resolved.message };
  return { ok: true, model: { name: asset.name, artifact, head: resolved.head, featureNames } };
}
