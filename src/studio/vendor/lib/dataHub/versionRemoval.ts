// Deleting versions a person picked in Data Hub (one, or everything after the one they went back to). Unlike compaction
// (lib/pipelines/catalogue/compaction.ts), which removes only versions nothing refers to, this removes what was asked for and says first
// what still refers to it. The pinned version is never removed. When the current version is one of them, the dataset moves back to the
// nearest version it was built from that stays.

import { findVersionReferences } from "@/lib/pipelines/catalogue/compaction";
import type { DatasetVersion } from "./model/types";
import { useDatasetStore } from "./store/datasetStore";

export interface VersionRemovalPlan {
  datasetId: string;
  /** Oldest first. */
  remove: DatasetVersion[];
  /** A version that was asked for but is pinned, so it stays. */
  pinned: DatasetVersion | null;
  /** Where the dataset moves first, when its current version is being removed. */
  moveTo: DatasetVersion | null;
  /** What names each removed version (a model, a pipeline, a dashboard), by version id. */
  references: Map<string, string[]>;
}

/** The version to stand on once `removed` are gone: the nearest one the current version was built from, else the newest that stays. */
export function survivorOf(history: readonly DatasetVersion[], currentId: string, removed: ReadonlySet<string>): DatasetVersion | null {
  const byId = new Map(history.map((v) => [v.id, v]));
  const seen = new Set<string>();
  for (let v = byId.get(currentId); v && !seen.has(v.id); v = v.parentVersionId ? byId.get(v.parentVersionId) : undefined) {
    if (!removed.has(v.id) && v.status === "ready") return v;
    seen.add(v.id);
  }
  return [...history].sort((a, b) => b.versionNumber - a.versionNumber).find((v) => !removed.has(v.id) && v.status === "ready") ?? null;
}

export async function planVersionRemoval(projectId: string, datasetId: string, versionIds: readonly string[]): Promise<VersionRemovalPlan> {
  const store = useDatasetStore.getState();
  const dataset = store.datasets[datasetId];
  if (!dataset) throw new Error("That dataset isn't in this project.");
  const history = await store.loadVersionHistory(datasetId);
  const asked = new Set(versionIds);
  const pinned = history.find((v) => v.id === dataset.pinnedVersionId && asked.has(v.id)) ?? null;
  const remove = history.filter((v) => asked.has(v.id) && v.id !== pinned?.id).sort((a, b) => a.versionNumber - b.versionNumber);
  const removed = new Set(remove.map((v) => v.id));
  const moveTo = removed.has(dataset.currentVersionId) ? survivorOf(history, dataset.currentVersionId, removed) : null;
  if (removed.has(dataset.currentVersionId) && !moveTo) throw new Error("A dataset needs at least one version. To remove all of it, delete the dataset.");
  // A saved recipe names the version it was written against; that alone is no reason to warn, as the recipe keeps its steps.
  const references = await findVersionReferences(projectId, datasetId, removed, { ignore: ["transformRecipe"] });
  return { datasetId, remove, pinned, moveTo, references };
}

/** Permanent. Returns the bytes given back. */
export async function applyVersionRemoval(plan: VersionRemovalPlan): Promise<{ removed: number; freedBytes: number }> {
  if (plan.moveTo) await useDatasetStore.getState().promoteVersion(plan.datasetId, plan.moveTo);
  const result = await useDatasetStore.getState().removeVersions(plan.datasetId, plan.remove.map((v) => v.id));
  return { removed: result.removed.length, freedBytes: result.freedBytes };
}
