"use client";

// Reads a dataset's versions, their tabular columns and the recipes that produced them, and hands
// them to columnLineage.ts. Recipe parameters are resolved with the values stored on each version,
// so a column bound to {{target_col}} traces to the column that run actually used.

import { useDatasetStore } from "../store/datasetStore";
import { getRecipe } from "../transform/recipeStore";
import { resolvePipeline } from "../transform/parameters";
import { getCachedProfile } from "../profile/profileStore";
import type { ColumnType } from "@/lib/ml/preprocessing/types";
import type { DatasetVersion } from "../model/types";
import type { ColumnKind } from "../eda";
import { buildColumnLineage, type ColumnLineage, type LineageVersionInput } from "./columnLineage";

const KIND_TO_TYPE: Record<ColumnKind, ColumnType> = { numeric: "float64", boolean: "boolean", categorical: "string", empty: "string" };

async function versionColumns(version: DatasetVersion): Promise<{ name: string; type: ColumnType }[] | null> {
  if (!version.primaryAssetPath) return null;
  const asset = await useDatasetStore.getState().getAsset(version.treeId, version.primaryAssetPath);
  if (asset?.schema?.columns?.length) return asset.schema.columns.map((c) => ({ name: c.name, type: c.type }));
  if (version.schema?.columns?.length) return version.schema.columns.map((c) => ({ name: c.name, type: c.type }));
  // Types matter to some transforms (an encoder only touches string columns), so a cached profile's
  // column kinds are preferred over bare header names.
  const profile = await getCachedProfile(version.id, version.primaryAssetPath).catch(() => null);
  if (profile?.profiles.length) return profile.profiles.map((p) => ({ name: p.header, type: KIND_TO_TYPE[p.kind] ?? "string" }));
  if (asset?.headers?.length) return asset.headers.map((name) => ({ name, type: "string" as ColumnType }));
  return null;
}

export async function loadColumnLineage(datasetId: string): Promise<ColumnLineage> {
  await import("@/lib/ml/preprocessing/transforms"); // registers transforms the trace runs
  const history = await useDatasetStore.getState().loadVersionHistory(datasetId);
  const inputs: LineageVersionInput[] = [];
  for (const version of history) {
    const input: LineageVersionInput = {
      id: version.id,
      versionNumber: version.versionNumber,
      label: version.label ?? (version.recipeRef ? "transform" : version.createdBy),
      parentVersionId: version.parentVersionId,
      columns: await versionColumns(version),
    };
    if (version.recipeRef) {
      const record = await getRecipe(version.recipeRef.assetId).catch(() => null);
      if (record) {
        const { pipeline } = resolvePipeline(record.pipeline, version.recipeRef.parameterValues);
        input.recipe = { steps: pipeline.steps, baseVersionId: record.baseVersionId, name: record.pipeline.name || "recipe" };
      }
    }
    inputs.push(input);
  }
  return buildColumnLineage(inputs);
}
