// Real version-to-version diff computation — design artboard 12b ("timeline as a graph · diff as
// a ledger, not boxes"; 12a itself marked superseded in the design file, `<!-- old 12a removed -->`
// — built against 12b, matching this arc's own established precedent for every other
// superseded-artboard case (5a→5b, 14a→14b, 15a→15b)).
//
// Every section here is computed from data this app's model already has, reused rather than
// invented:
//  - Files: a real content-addressed diff (path + blob hash) between the two versions' own trees
//    (datasetStore.listAllAssets) — added/removed/changed, exactly the same "unchanged files are
//    shared across versions, nothing duplicated" fact the design's own footer note states.
//  - Schema: a real column-NAME diff (added/removed) from each version's primary asset's own
//    `headers` field. Deliberately narrower than the mockup's own "age: int64 → int8" example —
//    this app has no per-column TYPE model at all yet (that's M4's schema editor's own job, a
//    different milestone), so a type-level diff isn't real data to show, only guessed data.
//  - Stats drift: real per-column mean/missing deltas, but ONLY when BOTH versions already have a
//    cached profile (profileStore.ts) — computing a fresh profile for an arbitrary HISTORICAL
//    version live would need resolving a live DuckDB source for a version that isn't necessarily
//    `dataset.currentVersionId` (loadDatasetSource.ts's own real scope today), a genuinely bigger
//    piece of work than this diff view's own job. `statsDriftAvailable: false` is a real, honest
//    signal for "open each version's own Profile view to compute one," not silently omitted.
//  - Recipe: the real steps of whichever recipe produced the "to" version (DatasetVersion.
//    recipeRef → recipeStore.getRecipe) — not a diff of two recipes (a transform-produced version
//    has exactly one recipe, the one that made it from its own parent), matching the mockup's own
//    "Recipe changes" section, which is genuinely just "here's what this transform did."

import { useDatasetStore } from "./store/datasetStore";
import { getCachedProfile } from "./profile/profileStore";
import { getRecipe } from "./transform/recipeStore";
import type { DatasetVersion, DatasetAsset } from "./model/types";
import type { PipelineStep } from "@/lib/ml/preprocessing/types";

export interface FileDiffEntry {
  path: string;
  kind: "added" | "removed" | "changed";
  sizeBytes: number;
}

export interface SchemaDiffEntry {
  column: string;
  kind: "added" | "removed";
}

export interface StatsDriftEntry {
  column: string;
  meanBefore?: number;
  meanAfter?: number;
  missingPctBefore: number;
  missingPctAfter: number;
}

export interface RecipeStepEntry {
  step: PipelineStep;
}

export interface VersionDiff {
  from: DatasetVersion;
  to: DatasetVersion;
  rowsBefore: number | null;
  rowsAfter: number | null;
  sizeBeforeBytes: number;
  sizeAfterBytes: number;
  qualityBefore: number | null;
  qualityAfter: number | null;
  files: FileDiffEntry[];
  schema: SchemaDiffEntry[];
  statsDrift: StatsDriftEntry[];
  /** false when either version lacks a cached profile — statsDrift is then always []. A real,
   *  honest "can't compute this yet" signal, not silently indistinguishable from "no drift." */
  statsDriftAvailable: boolean;
  /** The steps of the recipe that produced `to` — null when `to` wasn't produced by a transform
   *  (an import, a manual edit, etc. all leave recipeRef unset). */
  recipeSteps: RecipeStepEntry[] | null;
}

function primaryAssetOf(assets: DatasetAsset[], version: DatasetVersion): DatasetAsset | undefined {
  return version.primaryAssetPath ? assets.find((a) => a.path === version.primaryAssetPath) : undefined;
}

function qualityPct(profiles: { count: number; missing: number }[]): number | null {
  if (profiles.length === 0) return null;
  const totalCount = profiles.reduce((sum, p) => sum + p.count, 0);
  const totalMissing = profiles.reduce((sum, p) => sum + p.missing, 0);
  return totalCount > 0 ? Math.round(100 * (1 - totalMissing / totalCount)) : null;
}

/** A version that is much smaller than the one it is compared with, holding the same number of rows and every column it had: the table was saved as compressed Parquet, not the CSV text it came
 *  from. Said outright in the Versions screen, because a size that drops to a fraction of the upload looks like lost data. */
export function isSameContentSmaller(diff: Pick<VersionDiff, "rowsBefore" | "rowsAfter" | "sizeBeforeBytes" | "sizeAfterBytes" | "schema">): boolean {
  return diff.rowsBefore != null && diff.rowsBefore === diff.rowsAfter && diff.sizeAfterBytes < diff.sizeBeforeBytes * 0.7 && !diff.schema.some((s) => s.kind === "removed");
}

/** `from`/`to` must be two real versions of the SAME dataset — a caller comparing versions across
 *  different datasets is a real misuse this function doesn't try to guess its way around. */
export async function computeVersionDiff(from: DatasetVersion, to: DatasetVersion): Promise<VersionDiff> {
  const store = useDatasetStore.getState();
  const [fromAssets, toAssets] = await Promise.all([store.listAllAssets(from.treeId), store.listAllAssets(to.treeId)]);

  const fromFiles = fromAssets.filter((a) => a.kind === "file");
  const toFiles = toAssets.filter((a) => a.kind === "file");
  const fromByPath = new Map(fromFiles.map((a) => [a.path, a]));
  const toByPath = new Map(toFiles.map((a) => [a.path, a]));

  const files: FileDiffEntry[] = [];
  for (const asset of toFiles) {
    const prior = fromByPath.get(asset.path);
    if (!prior) files.push({ path: asset.path, kind: "added", sizeBytes: asset.blob?.size ?? 0 });
    else if (prior.blob?.hash !== asset.blob?.hash) files.push({ path: asset.path, kind: "changed", sizeBytes: asset.blob?.size ?? 0 });
  }
  for (const asset of fromFiles) {
    if (!toByPath.has(asset.path)) files.push({ path: asset.path, kind: "removed", sizeBytes: asset.blob?.size ?? 0 });
  }

  const fromPrimary = primaryAssetOf(fromAssets, from);
  const toPrimary = primaryAssetOf(toAssets, to);
  const fromHeaders = new Set(fromPrimary?.headers ?? []);
  const toHeaders = new Set(toPrimary?.headers ?? []);
  const schema: SchemaDiffEntry[] = [];
  for (const h of toHeaders) if (!fromHeaders.has(h)) schema.push({ column: h, kind: "added" });
  for (const h of fromHeaders) if (!toHeaders.has(h)) schema.push({ column: h, kind: "removed" });

  const statsDrift: StatsDriftEntry[] = [];
  let statsDriftAvailable = false;
  let qualityBefore: number | null = null;
  let qualityAfter: number | null = null;
  if (from.primaryAssetPath && to.primaryAssetPath) {
    const [fromCached, toCached] = await Promise.all([
      getCachedProfile(from.id, from.primaryAssetPath),
      getCachedProfile(to.id, to.primaryAssetPath),
    ]);
    if (fromCached && toCached) {
      statsDriftAvailable = true;
      qualityBefore = qualityPct(fromCached.profiles);
      qualityAfter = qualityPct(toCached.profiles);
      const fromByHeader = new Map(fromCached.profiles.map((p) => [p.header, p]));
      for (const toP of toCached.profiles) {
        const fromP = fromByHeader.get(toP.header);
        if (!fromP) continue;
        const missingPctBefore = fromP.count > 0 ? Math.round((fromP.missing / fromP.count) * 1000) / 10 : 0;
        const missingPctAfter = toP.count > 0 ? Math.round((toP.missing / toP.count) * 1000) / 10 : 0;
        const meanBefore = fromP.numeric?.mean;
        const meanAfter = toP.numeric?.mean;
        const meanChanged = meanBefore !== undefined && meanAfter !== undefined && meanBefore !== meanAfter;
        if (meanChanged || missingPctBefore !== missingPctAfter) {
          statsDrift.push({ column: toP.header, meanBefore, meanAfter, missingPctBefore, missingPctAfter });
        }
      }
    }
  }

  let recipeSteps: RecipeStepEntry[] | null = null;
  if (to.recipeRef) {
    const record = await getRecipe(to.recipeRef.assetId);
    if (record) recipeSteps = record.pipeline.steps.map((step) => ({ step }));
  }

  return {
    from,
    to,
    rowsBefore: from.stats.rowCount,
    rowsAfter: to.stats.rowCount,
    sizeBeforeBytes: from.stats.totalBytes,
    sizeAfterBytes: to.stats.totalBytes,
    qualityBefore,
    qualityAfter,
    files,
    schema,
    statsDrift,
    statsDriftAvailable,
    recipeSteps,
  };
}
