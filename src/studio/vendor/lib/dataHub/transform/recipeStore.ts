// Formal recipe persistence — the plan's "transformRecipe asset": the PreprocessingPipeline JSON
// that produced a DatasetVersion is stored as its own IDB `recipes` record (the store was already
// defined in lib/idb/schema.ts since chunk 1; this is its first CRUD layer) and represented in the
// ProjectAsset DAG as a `transformRecipe` asset, so lineage can answer "which recipe produced this
// version" the same way it already answers "which version produced this version" — completing the
// plan's own lineage table row (`transformRecipe: inputs = [baseVersionId]`).

import { get as idbGet, getAllByIndex, put as idbPut } from "@/lib/idb/db";
import { openStudioDb } from "@/lib/idb/schema";
import { upsertAsset, recordLineage, getAsset } from "@/lib/project-store";
import { stableStringify } from "@/lib/stableStringify";
import { hashBlob } from "../storage/hash";
import type { ContentHash } from "../model/types";
import type { PreprocessingPipeline } from "@/lib/ml/preprocessing/types";

export interface TransformRecipeRecord {
  id: string;
  projectId: string;
  datasetId: string;
  baseVersionId: string;
  pipeline: PreprocessingPipeline;
  hash: ContentHash;
  createdAt: number;
}

export async function getRecipe(id: string): Promise<TransformRecipeRecord | null> {
  const db = await openStudioDb();
  const row = await idbGet<TransformRecipeRecord>(db, "recipes", id);
  return row ?? null;
}

export async function listRecipesForProject(projectId: string): Promise<TransformRecipeRecord[]> {
  const db = await openStudioDb();
  return getAllByIndex<TransformRecipeRecord>(db, "recipes", "by_project", projectId);
}

/** Writes a recipe read from a .dlway bundle under its (already remapped) id. Lineage to its base
 *  version is recorded separately, once that version exists. */
export async function putImportedRecipe(record: TransformRecipeRecord): Promise<void> {
  upsertAsset(
    {
      id: record.id,
      type: "transformRecipe",
      name: `${record.pipeline.name || "Recipe"}, recipe`,
      module: "dataHub",
      status: "ready",
      metadata: { datasetId: record.datasetId, baseVersionId: record.baseVersionId, stepCount: record.pipeline.steps.length },
    },
    record.projectId,
  );
  const db = await openStudioDb();
  await idbPut(db, "recipes", record);
}

/** What makes two recipes "the same": each step's transform, params and enabled flag (in order),
 *  plus the parameter declarations — key order inside params doesn't matter. */
function recipeContentKey(pipeline: PreprocessingPipeline): string {
  return stableStringify({
    steps: pipeline.steps.map((s) => ({ transformId: s.transformId, params: s.params, enabled: s.enabled })),
    parameters: pipeline.parameters ?? [],
  });
}

export interface SaveTransformRecipeInput {
  projectId: string;
  datasetId: string;
  baseVersionId: string;
  pipeline: PreprocessingPipeline;
}

/** Persists `pipeline` as a real transformRecipe asset: hashes its JSON (the same content-
 *  addressing scheme chunk 3's blob storage uses, via hashBlob — cheap here, a recipe is a few KB,
 *  well under the single-chunk 8MB threshold, so this always takes the sha256- single-shot path),
 *  writes the IDB `recipes` record, creates the ProjectAsset, and records the lineage edge back to
 *  the version the recipe was built against. Returns exactly the shape
 *  DatasetVersion.recipeRef expects, so callers just assign it straight through. */
export async function saveTransformRecipe(input: SaveTransformRecipeInput): Promise<{ assetId: string; recipeHash: ContentHash }> {
  const json = JSON.stringify(input.pipeline);
  const hash = await hashBlob(new Blob([json], { type: "application/json" }));

  // Applying the same steps to the same dataset again reuses the recipe it already saved, rather
  // than adding another identical recipe asset on every apply. Only the recipe's content counts:
  // step ids, the pipeline's name and its timestamps are regenerated per Transform session.
  const contentKey = recipeContentKey(input.pipeline);
  const sameRecipe = (await listRecipesForProject(input.projectId)).find(
    (r) => r.datasetId === input.datasetId && recipeContentKey(r.pipeline) === contentKey && getAsset(r.id, input.projectId) !== null,
  );
  if (sameRecipe) {
    // This apply's base version feeds the shared recipe too (recordLineage never duplicates an edge).
    recordLineage([input.baseVersionId], sameRecipe.id, input.projectId);
    return { assetId: sameRecipe.id, recipeHash: sameRecipe.hash };
  }

  const asset = upsertAsset(
    {
      type: "transformRecipe",
      name: `${input.pipeline.name || "Recipe"}, recipe`,
      module: "dataHub",
      status: "ready",
      metadata: { datasetId: input.datasetId, baseVersionId: input.baseVersionId, stepCount: input.pipeline.steps.length },
    },
    input.projectId,
  );
  if (!asset) throw new Error("saveTransformRecipe: failed to create the transformRecipe project asset, is a project loaded?");
  recordLineage([input.baseVersionId], asset.id, input.projectId);

  const record: TransformRecipeRecord = {
    id: asset.id,
    projectId: input.projectId,
    datasetId: input.datasetId,
    baseVersionId: input.baseVersionId,
    pipeline: input.pipeline,
    hash,
    createdAt: Date.now(),
  };
  const db = await openStudioDb();
  await idbPut(db, "recipes", record);

  return { assetId: asset.id, recipeHash: hash };
}
