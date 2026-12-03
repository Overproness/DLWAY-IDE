// "A newer version of this model exists": a later model of the same line as the one a deployment is built from. The same line means it was trained from the
// same model design, or it is a fine-tune of this model (or of a later one in that chain). Nothing is guessed from a name: a model with a similar name that
// came from somewhere else is not offered, because publishing it over a live page is not a small thing.

import { getAsset, getProjectAssets, type ProjectAsset } from "@/lib/project-store";
import { isBrowserModelAsset } from "@/lib/ml/browserModels";

export interface NewerModel {
  assetId: string;
  name: string;
  savedAt: string;
  /** What the model's training run recorded of its last epoch, for putting the two side by side. */
  metrics?: { accuracy?: number; valAccuracy?: number; loss?: number; valLoss?: number };
  /** Why it counts as the same line, in words. */
  why: string;
}

const savedAtOf = (asset: ProjectAsset): number => {
  const saved = asset.metadata?.savedAt;
  return typeof saved === "string" && Number.isFinite(Date.parse(saved)) ? Date.parse(saved) : asset.updatedAt;
};

function designOf(projectId: string, model: ProjectAsset): string | null {
  const direct = model.metadata?.modelGraphId;
  if (typeof direct === "string") return direct;
  const run = typeof model.metadata?.trainingRunId === "string" ? getAsset(model.metadata.trainingRunId, projectId) : undefined;
  return typeof run?.metadata?.modelGraphId === "string" ? run.metadata.modelGraphId : null;
}

function metricsOf(projectId: string, model: ProjectAsset): NewerModel["metrics"] {
  const run = typeof model.metadata?.trainingRunId === "string" ? getAsset(model.metadata.trainingRunId, projectId) : undefined;
  const metrics = (run?.metadata?.metrics ?? model.metadata?.metrics) as NewerModel["metrics"] | undefined;
  return metrics && typeof metrics === "object" ? metrics : undefined;
}

/** The newest model of the same line as `modelAssetId` that was saved after it, or null. */
export function findNewerModel(projectId: string, modelAssetId: string): NewerModel | null {
  const current = getAsset(modelAssetId, projectId);
  if (!current) return null;
  const since = savedAtOf(current);
  const design = designOf(projectId, current);
  const models = getProjectAssets(projectId).filter((a) => a.id !== modelAssetId && isBrowserModelAsset(a) && savedAtOf(a) > since);

  // Descendants by fine-tuning: a model tuned from this one, and one tuned from that.
  const chain = new Set<string>([modelAssetId]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const model of models) {
      const from = model.metadata?.fineTunedFrom;
      if (typeof from === "string" && chain.has(from) && !chain.has(model.id)) {
        chain.add(model.id);
        grew = true;
      }
    }
  }

  const candidates = models
    .map((model) => ({ model, why: chain.has(model.id) ? "tuned from this model" : design && designOf(projectId, model) === design ? "trained again from the same design" : null }))
    .filter((c): c is { model: ProjectAsset; why: string } => c.why !== null)
    .sort((a, b) => savedAtOf(b.model) - savedAtOf(a.model));
  const best = candidates[0];
  if (!best) return null;
  const saved = best.model.metadata?.savedAt;
  return { assetId: best.model.id, name: best.model.name, savedAt: typeof saved === "string" ? saved : new Date(best.model.updatedAt).toISOString(), metrics: metricsOf(projectId, best.model), why: best.why };
}

export { metricsOf as metricsOfModel };
