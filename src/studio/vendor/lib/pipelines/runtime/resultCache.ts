// Reusing the result of a step whose inputs and settings haven't changed (plan §9.7). Only steps that
// opt in (`OperationAdapter.cacheResult`) are eligible — deterministic ones that write a dataset or
// artifact from connected inputs — and never anything that runs user code, trains a model or talks to
// the outside world. One entry is kept per pipeline step (replaced when its key changes), so a copy of a
// pipeline never reuses the original's outputs and the cache can't grow without bound.
//
// A hit is only honoured while every artifact it points at still exists in the project; a deleted
// dataset or model is a miss, and the step runs again.

import { get as idbGet, getAll as idbGetAll, put as idbPut, del as idbDel } from "@/lib/idb/db";
import { openStudioDb } from "@/lib/idb/schema";
import { hashBlob } from "@/lib/dataHub/storage/hash";
import { getAsset } from "@/lib/project-store";
import { stableStringify } from "@/lib/stableStringify";
import { getDatasetRow } from "../assets/outputDataset";
import type { ArtifactReference, PipelineNode } from "../types";

interface CacheRow {
  key: string;
  value: { keyHash: string; outputs: Record<string, ArtifactReference>; runId: string; storedAt: number };
}

const rowKey = (projectId: string, definitionId: string, nodeId: string) => `pipelineCache:${projectId}:${definitionId}:${nodeId}`;

export interface CacheKeyInput {
  definitionId: string;
  node: PipelineNode;
  /** The exact artifacts connected to the step, by port. */
  inputs: Record<string, ArtifactReference>;
  /** The graphs the revision pinned, by asset id — only the ones this step reads matter. */
  pinned: Record<string, unknown>;
  pinnedIds: string[];
  /** What the step's result depends on beyond its settings and connected inputs (see OperationAdapter.cacheIdentity). */
  identity?: unknown;
}

/** Identifies what a step's result depends on: the operation and its version, its settings, the exact
 *  input artifacts, and the pinned graphs it reads. */
export async function computeCacheKey(input: CacheKeyInput): Promise<string> {
  const inputs = Object.fromEntries(
    Object.entries(input.inputs)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([port, ref]) => [port, { kind: ref.kind, assetId: ref.assetId, versionId: ref.versionId, contentHash: ref.contentHash }]),
  );
  const pinned = Object.fromEntries(input.pinnedIds.filter((id) => id in input.pinned).map((id) => [id, input.pinned[id]]));
  return hashBlob(
    new Blob([stableStringify({ v: 1, definitionId: input.definitionId, nodeId: input.node.id, operationId: input.node.operationId, operationVersion: input.node.operationVersion, config: input.node.config, inputs, pinned, ...(input.identity !== undefined ? { identity: input.identity } : {}) })], {
      type: "application/json",
    }),
  );
}

const DATASET_KINDS = new Set(["Dataset", "DatasetPartitions", "PredictionDataset"]);

/** True when every artifact a cached result points at is still in the project. */
export async function outputsStillExist(projectId: string, outputs: Record<string, ArtifactReference>): Promise<boolean> {
  const refs = Object.values(outputs);
  if (refs.length === 0) return false;
  for (const ref of refs) {
    if (!ref.assetId || !getAsset(ref.assetId, projectId)) return false;
    if (ref.versionId && !getAsset(ref.versionId, projectId)) return false;
    if (DATASET_KINDS.has(ref.kind)) {
      const row = await getDatasetRow(projectId, ref.assetId);
      if (!row || row.deletedAt) return false;
    }
  }
  return true;
}

export interface CachedResult {
  outputs: Record<string, ArtifactReference>;
  /** The run that computed it. */
  runId: string;
}

export async function lookupCachedResult(projectId: string, definitionId: string, nodeId: string, keyHash: string): Promise<CachedResult | null> {
  const db = await openStudioDb();
  const row = await idbGet<CacheRow>(db, "kv", rowKey(projectId, definitionId, nodeId));
  if (!row || row.value.keyHash !== keyHash) return null;
  return (await outputsStillExist(projectId, row.value.outputs)) ? { outputs: row.value.outputs, runId: row.value.runId } : null;
}

export async function storeCachedResult(projectId: string, definitionId: string, nodeId: string, keyHash: string, outputs: Record<string, ArtifactReference>, runId: string): Promise<void> {
  const db = await openStudioDb();
  await idbPut(db, "kv", { key: rowKey(projectId, definitionId, nodeId), value: { keyHash, outputs, runId, storedAt: Date.now() } } satisfies CacheRow);
}

/** Forgets every cached result of one pipeline (used when the pipeline is deleted). */
export async function clearResultCache(projectId: string, definitionId: string): Promise<void> {
  const db = await openStudioDb();
  const prefix = `pipelineCache:${projectId}:${definitionId}:`;
  for (const row of await idbGetAll<CacheRow>(db, "kv")) {
    if (typeof row.key === "string" && row.key.startsWith(prefix)) await idbDel(db, "kv", row.key);
  }
}
