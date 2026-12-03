// Which data a model was trained on, from what the project records. A model saved from Model Builder says so itself (its dataset and the version of it); a model a pipeline's Train step made does
// not: the step records the version on the training run behind the model, and the version's dataset on the version. A classical model from the Builder records neither: its dataset version is one of
// the assets it was made from (its inputs). Everything that starts from "the data this model learned from" (its ranges, the preprocessing it was fitted behind, the held-out rows) asks here, so that a
// model from any of these places is found.

import { getAsset } from "@/lib/project-store";

export interface TrainedOn {
  /** The dataset version the model was trained on. */
  versionId?: string;
  /** The dataset it belongs to. */
  datasetId?: string;
}

const text = (value: unknown): string | undefined => (typeof value === "string" && value ? value : undefined);

/** The dataset version, and the dataset, a model was trained on; either may be unknown (a model from code, a file brought in). */
export function trainedOn(projectId: string, modelAssetId: string): TrainedOn {
  const model = getAsset(modelAssetId, projectId);
  if (!model) return {};
  let versionId = text(model.metadata?.dataVersionId);
  let datasetId = text(model.metadata?.datasetAssetId);
  if (!versionId || !datasetId) {
    // The training run behind the model, which a pipeline's step fills in where the model's own record does not.
    for (const id of model.inputs) {
      const run = getAsset(id, projectId);
      if (!run || run.type !== "trainingRun") continue;
      versionId ??= text(run.metadata?.dataVersionId);
      datasetId ??= text(run.metadata?.datasetAssetId);
      if (versionId && datasetId) break;
    }
  }
  // A classical model of the Builder: the dataset version it was made from.
  if (!versionId) versionId = model.inputs.find((id) => getAsset(id, projectId)?.type === "datasetVersion");
  datasetId ??= versionId ? text(getAsset(versionId, projectId)?.metadata?.datasetId) : undefined;
  return { versionId, datasetId };
}
