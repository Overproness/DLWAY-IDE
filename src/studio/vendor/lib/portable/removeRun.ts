// Removing a run that was read back from the project folder: its record, its model, and the scores Compare holds for that model. The id is remembered
// (lib/portable/dismissed.ts, through removeAsset) so looking in the folder again does not bring it back. The folder itself is never touched: the run's
// files are still there for anyone who wants them, and "Bring them back" in the Runs tab imports them again.

import { deleteBrowserModel } from "@/lib/ml/browserModels";
import { getAsset, getProjectAssets, removeAsset } from "@/lib/project-store";
import { portableRunIdOf } from "./dismissed";

/** Whether a run's record says it came from a project folder, so the folder, not the Studio, is where it lives. */
export const isFolderRun = (record: { metadata?: Record<string, unknown> } | null | undefined): boolean => portableRunIdOf(record?.metadata) !== null;

export async function removeFolderRun(projectId: string, runAssetId: string): Promise<boolean> {
  const run = getAsset(runAssetId, projectId);
  if (!run || run.type !== "trainingRun" || !isFolderRun(run)) return false;
  const modelId = typeof run.metadata.modelAssetId === "string" ? run.metadata.modelAssetId : null;
  if (modelId) {
    // The scores Compare holds for the model go with it; a score for a model that is gone would be a row with no model.
    for (const asset of getProjectAssets(projectId)) if (asset.type === "evaluationRun" && asset.metadata.modelAssetId === modelId) removeAsset(asset.id, projectId);
    await deleteBrowserModel(projectId, modelId);
  }
  return removeAsset(runAssetId, projectId);
}
