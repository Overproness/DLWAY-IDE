// What a step starts with when it is made from an existing asset — the same answer whether the asset
// was dragged onto the canvas or named by the Copilot, so both build identical nodes.

import { getRecipe } from "@/lib/dataHub/transform/recipeStore";
import { readFineTuneRecipe } from "@/lib/ml/fineTuneRecipes";
import { getAsset } from "@/lib/project-store";
import type { FineTuneModelAdapterConfig } from "../adapters/fineTuneModelAdapter";
import type { PrepFlowGraphAdapterConfig } from "../adapters/prepFlowGraphAdapter";
import type { ReadDatasetAdapterConfig } from "../adapters/readDatasetAdapter";
import type { ReadFittedAdapterConfig } from "../adapters/readFittedAdapter";
import type { ReadModelAdapterConfig } from "../adapters/readModelAdapter";
import type { RecipeAdapterConfig } from "../adapters/recipeAdapter";
import type { TrainClassicalAdapterConfig } from "../adapters/trainClassicalAdapter";
import type { TrainModelGraphAdapterConfig } from "../adapters/trainModelGraphAdapter";
import { listPrepFlowSources } from "../assets/prepFlowSources";
import type { DatasetVersionPolicy } from "../assets/resolveDatasetVersion";

const LATEST: DatasetVersionPolicy = { policy: "latestReady" };

/** The asset kinds that can become a step. */
export const ASSET_NODE_TYPES = ["dataSource", "datasetVersion", "transformRecipe", "prepFlow", "fittedPreprocessing", "modelArtifact", "fineTuneRecipe", "modelGraph"] as const;
export type AssetNodeType = (typeof ASSET_NODE_TYPES)[number];

export type NodeFromAsset = {
  operationId: string;
  config: ReadDatasetAdapterConfig | RecipeAdapterConfig | PrepFlowGraphAdapterConfig | TrainModelGraphAdapterConfig | TrainClassicalAdapterConfig | ReadModelAdapterConfig | ReadFittedAdapterConfig | FineTuneModelAdapterConfig;
};

/** The operation and starting config for an asset, or null when the asset is gone or can't be used
 *  (a removed recipe, a workflow saved before multi-source graphs, a recipe with no readable settings). */
export async function nodeFromAsset(projectId: string, type: string, assetId: string): Promise<NodeFromAsset | null> {
  if (type === "dataSource") {
    return { operationId: "dataHub.readDataset", config: { projectId, datasetId: assetId, policy: LATEST } };
  }
  if (type === "datasetVersion") {
    // A datasetVersion asset's own id is the DatasetVersion's id, not the parent Dataset's — the real
    // dataset id lives in its metadata (see datasetStore.ts's versionAsset upserts). Choosing one is
    // a deliberate "pin to this exact version" action, not "latest."
    const datasetId = getAsset(assetId, projectId)?.metadata?.datasetId as string | undefined;
    if (!datasetId) return null;
    return { operationId: "dataHub.readDataset", config: { projectId, datasetId, policy: { policy: "pinned", versionId: assetId } } };
  }
  if (type === "transformRecipe") {
    const recipe = await getRecipe(assetId);
    if (!recipe) return null;
    return { operationId: "dataHub.applyRecipe", config: { projectId, datasetId: recipe.datasetId, primary: LATEST, recipeAssetId: assetId } };
  }
  if (type === "prepFlow") {
    const sources = listPrepFlowSources(getAsset(assetId, projectId)?.metadata?.graph);
    if (!sources) return null;
    return {
      operationId: "prepFlow.runGraph",
      config: { projectId, prepFlowAssetId: assetId, sources: Object.fromEntries(sources.map((s) => [s.nodeId, { datasetId: s.datasetId, policy: LATEST }])) },
    };
  }
  if (type === "fittedPreprocessing") return { operationId: "ml.readFitted", config: { projectId, fittedAssetId: assetId } };
  if (type === "modelArtifact") return { operationId: "ml.readModel", config: { projectId, modelAssetId: assetId } };
  if (type === "fineTuneRecipe") {
    const settings = readFineTuneRecipe(projectId, assetId);
    if (!settings) return null;
    return { operationId: "ml.fineTuneModel", config: { projectId, ...settings, recipeAssetId: assetId } };
  }
  if (type === "modelGraph") {
    // A graph built around a classical-ML node (a tree, a forest, logistic regression…) is scored, not trained into a model.
    const nodes = (getAsset(assetId, projectId)?.metadata?.graph as { nodes?: { type?: string }[] } | undefined)?.nodes;
    const { CLASSICAL_ALGORITHM_TYPES } = await import("@/components/studio/builder/classicalCodeGenerator");
    if (Array.isArray(nodes) && nodes.some((n) => n.type && CLASSICAL_ALGORITHM_TYPES.has(n.type))) return { operationId: "ml.trainClassical", config: { projectId, modelGraphAssetId: assetId, evaluateOn: "test" } };
    return { operationId: "ml.trainModelGraph", config: { projectId, modelGraphAssetId: assetId } };
  }
  return null;
}
