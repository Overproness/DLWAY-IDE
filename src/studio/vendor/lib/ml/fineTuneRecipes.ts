// A fine-tune recipe: the reusable settings of a fine-tuning run — epochs, batch size, learning rate,
// how many final layers stay trainable, and the target column — saved under a name so the same
// setup can be dropped into any pipeline. The base model and the data still come from what a
// pipeline connects to the step, so a recipe never pins a model or a dataset by itself.

import { getAsset, getProjectAssets, upsertAsset, type ProjectAsset } from "@/lib/project-store";

export interface FineTuneRecipeSettings {
  epochs: number;
  batchSize: number;
  learningRate: number;
  trainableLayers: number;
  targetColumn?: string;
}

export function isFineTuneRecipeAsset(asset: ProjectAsset): boolean {
  return asset.type === "fineTuneRecipe" && typeof asset.metadata?.settings === "object" && asset.metadata.settings !== null;
}

/** The settings a recipe asset holds, or null when it isn't a usable recipe. */
export function recipeSettingsOf(asset: ProjectAsset): FineTuneRecipeSettings | null {
  if (!isFineTuneRecipeAsset(asset)) return null;
  const s = asset.metadata.settings as Partial<FineTuneRecipeSettings>;
  if (![s.epochs, s.batchSize, s.learningRate, s.trainableLayers].every((n) => typeof n === "number" && Number.isFinite(n))) return null;
  return {
    epochs: s.epochs!,
    batchSize: s.batchSize!,
    learningRate: s.learningRate!,
    trainableLayers: s.trainableLayers!,
    targetColumn: typeof s.targetColumn === "string" && s.targetColumn ? s.targetColumn : undefined,
  };
}

export function readFineTuneRecipe(projectId: string, assetId: string): FineTuneRecipeSettings | null {
  const asset = getAsset(assetId, projectId);
  return asset ? recipeSettingsOf(asset) : null;
}

export function listFineTuneRecipes(projectId: string): ProjectAsset[] {
  return getProjectAssets(projectId).filter(isFineTuneRecipeAsset);
}

/** Saves the settings under `name`. A recipe with the same name and identical settings is reused, so
 *  pressing Save twice doesn't fill the list with copies; the same name with different settings is a
 *  new recipe (a name never overwrites an earlier recipe). */
export function saveFineTuneRecipe(projectId: string, name: string, settings: FineTuneRecipeSettings): ProjectAsset | null {
  const trimmed = name.trim();
  if (!trimmed) return null;
  const clean: FineTuneRecipeSettings = {
    epochs: settings.epochs,
    batchSize: settings.batchSize,
    learningRate: settings.learningRate,
    trainableLayers: settings.trainableLayers,
    ...(settings.targetColumn ? { targetColumn: settings.targetColumn } : {}),
  };
  const same = listFineTuneRecipes(projectId).find((a) => a.name === trimmed && JSON.stringify(a.metadata.settings) === JSON.stringify(clean));
  if (same) return same;
  return upsertAsset({ type: "fineTuneRecipe", name: trimmed, status: "ready", module: "fineTune", inputs: [], metadata: { settings: clean } }, projectId);
}

export function describeRecipe(settings: FineTuneRecipeSettings): string {
  const layers = settings.trainableLayers === 0 ? "all layers" : `last ${settings.trainableLayers} layer${settings.trainableLayers === 1 ? "" : "s"}`;
  return `${settings.epochs} epochs · lr ${settings.learningRate} · batch ${settings.batchSize} · trains ${layers}`;
}
