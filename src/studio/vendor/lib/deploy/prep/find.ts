// Finding the preprocessing a model was trained behind. The model remembers which dataset version it learned from; that version, when a pipeline made it, has the fitted preprocessing among its
// inputs (the pipeline's Fit preprocessing step records it). So the way back is lineage: from the model's data, up through what the data was made from, to the nearest fitted preprocessing.
// A model saved with its own preprocessing (the artifact's prepFlow) is read from there first.

import type { ColumnProfile } from "@/lib/dataHub/eda";
import type { ModelArtifactFile } from "@/lib/ml/modelArtifact";
import { isFittedPreprocessingAsset, loadFittedPreprocessing, type FittedPreprocessingFile } from "@/lib/ml/fittedPreprocessing";
import { getAsset, type ProjectAsset } from "@/lib/project-store";
import { trainedOn } from "../lineage";
import { profileForVersion } from "../profile";
import type { PrepSource } from "./lower";

export interface FoundPrep {
  source: PrepSource;
  /** Where it came from, in words: "Churn flow, fitted". */
  name: string;
  /** The profile of the raw table the pipeline was fitted on, where the Data Hub has one. */
  rawProfile?: ColumnProfile[];
  rawSource?: string;
  /** The dataset version the preprocessing was fitted on, whose rows are the data's own values: where held-out rows are read from. */
  rawVersionId?: string;
}

/** The fitted preprocessing assets upstream of `startIds`, nearest first. */
export function fittedAncestors(projectId: string, startIds: string[]): ProjectAsset[] {
  const seen = new Set<string>(startIds);
  const found: ProjectAsset[] = [];
  let frontier = startIds;
  while (frontier.length > 0) {
    const next: string[] = [];
    for (const id of frontier) {
      const asset = getAsset(id, projectId);
      if (!asset) continue;
      for (const input of asset.inputs) {
        if (seen.has(input)) continue;
        seen.add(input);
        const parent = getAsset(input, projectId);
        if (!parent || parent.status === "archived") continue;
        if (parent.type === "fittedPreprocessing" && isFittedPreprocessingAsset(parent)) found.push(parent);
        next.push(input);
      }
    }
    frontier = next;
  }
  return found;
}

const toSource = (file: FittedPreprocessingFile, extraTargets: string[]): PrepSource => ({
  pipeline: file.pipeline,
  inputColumns: file.inputColumns,
  targetColumns: [...new Set([...(file.pipeline.targetColumns ?? []), ...(file.fit.targetColumn ? [file.fit.targetColumn] : []), ...extraTargets])],
});

/** The preprocessing a model was trained behind, or null when nothing in the project says (an imported model, data that was never prepared by a pipeline). */
export async function findPrep(projectId: string, modelAssetId: string, artifact: ModelArtifactFile): Promise<FoundPrep | null> {
  const model = getAsset(modelAssetId, projectId);
  const extraTargets = typeof model?.metadata?.targetColumn === "string" ? [model.metadata.targetColumn] : (artifact.heads ?? []).map((h) => h.targetColumn).filter((t): t is string => typeof t === "string");

  // A model that carries its own preprocessing.
  const own = artifact.prepFlow;
  if (own && own.pipeline.steps.length > 0 && Object.keys(own.pipeline.fittedStates ?? {}).length > 0) {
    return {
      source: { pipeline: own.pipeline, inputColumns: own.inputSchema.columns.map((c) => ({ name: c.name, type: c.type })), targetColumns: [...new Set([...(own.pipeline.targetColumns ?? []), ...extraTargets])] },
      name: `${own.inputDatasetName}, preparation saved with the model`,
    };
  }

  // From the model itself: a model a pipeline trained does not name its data, but the training run behind it does, and the version that run read has the fitted preprocessing among its inputs.
  const trained = trainedOn(projectId, modelAssetId);
  const starts = [modelAssetId, trained.versionId, trained.datasetId].filter((id): id is string => typeof id === "string");
  for (const asset of fittedAncestors(projectId, starts)) {
    const file = await loadFittedPreprocessing(projectId, asset.metadata.hash as string);
    if (!file) continue;
    const raw = file.fit.sourceVersionId ? await profileForVersion(projectId, file.fit.sourceVersionId).catch(() => null) : null;
    return { source: toSource(file, extraTargets), name: asset.name, rawProfile: raw?.profile, rawSource: raw?.source, rawVersionId: file.fit.sourceVersionId };
  }
  return null;
}
