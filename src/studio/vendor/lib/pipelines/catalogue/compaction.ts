// Compaction: removing OLD versions of a table a pipeline keeps up to date, so browser storage doesn't fill with every run's copy.
// Every run of a step that rewrites its table adds a whole new version; most of them are never looked at again. This works out
// which versions can go — and, for every one that stays, why — before anything is removed, and removes only what the person then
// confirms.
//
// A version stays when anything still points at it: it is the table's current or pinned version; it is one of the newest few; a
// pipeline (a draft or any published revision) names it; a run still in the history wrote it or reads from it; or another asset —
// a model trained on it, an evaluation, a dashboard pinned to it, a version of another dataset derived from it — lists it. What
// remains are versions nothing refers to, which is what makes removing them safe. Removal is permanent.

import { getProjectAssets, type ProjectAsset } from "@/lib/project-store";
import { useDatasetStore } from "@/lib/dataHub/store/datasetStore";
import type { DatasetVersion } from "@/lib/dataHub/model/types";
import { ensureDatasetStoreLoaded } from "../assets/ensureDatasetStoreLoaded";
import { getDefinition, listDefinitionsByProject, listRevisionsByDefinition } from "../definitions/revisionStore";
import { getNodeRuns, queryRunsByProject } from "../runs/store";

export const DEFAULT_KEEP_NEWEST = 5;
export const MAX_KEEP_NEWEST = 200;

export interface KeptVersion {
  version: DatasetVersion;
  /** Why it stays, in words (one or more). */
  reasons: string[];
}

export interface CompactionPlan {
  datasetId: string;
  datasetName: string;
  keepNewest: number;
  /** Newest first. */
  kept: KeptVersion[];
  /** Newest first: what can go. */
  removable: DatasetVersion[];
  /** What the removable versions' files add up to, not counting files a kept version shares. */
  reclaimableBytes: number;
}

function when(ms: number): string {
  return new Date(ms).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

/** Every version id that something else names, with what names it. The sources are read as text: a version id is unique enough
 *  that finding it anywhere in a definition, a run or an asset means that thing refers to the version. */
export async function findVersionReferences(projectId: string, datasetId: string, candidates: Set<string>, options: { ignore?: ProjectAsset["type"][] } = {}): Promise<Map<string, string[]>> {
  const found = new Map<string, string[]>();
  const note = (id: string, reason: string) => {
    const list = found.get(id) ?? [];
    if (!list.includes(reason)) list.push(reason);
    found.set(id, list);
  };
  const scan = (source: unknown, reason: string) => {
    const text = JSON.stringify(source);
    for (const id of candidates) if (text.includes(id)) note(id, reason);
  };

  const definitions = await listDefinitionsByProject(projectId);
  const nameOf = new Map(definitions.map((d) => [d.id, d.name]));
  for (const definition of definitions) {
    scan(definition.draft?.nodes ?? [], `named by the pipeline “${definition.name}”`);
    for (const revision of await listRevisionsByDefinition(definition.id)) scan(revision.nodes, `named by the pipeline “${definition.name}”`);
  }

  for (const run of await queryRunsByProject(projectId)) {
    const label = `used by a run of “${nameOf.get(run.definitionId) ?? (await getDefinition(run.definitionId))?.name ?? "a deleted pipeline"}” on ${when(run.createdAt)}`;
    for (const nodeRun of await getNodeRuns(run.id)) scan({ a: nodeRun.outputCommitRefs, b: nodeRun.outputsByPort, c: nodeRun.watermark }, label);
  }

  // Assets: this table's own entries (the table itself and its versions) are the versions' own bookkeeping, not a reference.
  const own = (asset: ProjectAsset) => asset.id === datasetId || (asset.type === "datasetVersion" && asset.metadata?.datasetId === datasetId);
  for (const asset of getProjectAssets(projectId)) {
    if (own(asset) || options.ignore?.includes(asset.type)) continue;
    const label = asset.id === "visual-report-main" ? "pinned by the dashboard" : `used by the ${asset.type.replace(/([A-Z])/g, " $1").toLowerCase()} “${asset.name}”`;
    for (const id of asset.inputs) if (candidates.has(id)) note(id, label);
    scan(asset.metadata, label);
  }
  return found;
}

/** What could be removed from a table's history, and why each other version stays. Reads only; removes nothing. */
export async function planCompaction(projectId: string, datasetId: string, options: { keepNewest?: number } = {}): Promise<CompactionPlan> {
  await ensureDatasetStoreLoaded(projectId);
  const store = useDatasetStore.getState();
  const dataset = store.datasets[datasetId];
  if (!dataset) throw new Error("That table isn't in this project.");
  const keepNewest = Math.max(1, Math.min(MAX_KEEP_NEWEST, Math.floor(options.keepNewest ?? DEFAULT_KEEP_NEWEST)));
  const history = (await store.loadVersionHistory(datasetId)).filter((v) => v.status === "ready");

  const candidates = new Set(history.map((v) => v.id));
  const references = await findVersionReferences(projectId, datasetId, candidates);
  const kept: KeptVersion[] = [];
  const removable: DatasetVersion[] = [];
  history.forEach((version, index) => {
    const reasons: string[] = [];
    if (version.id === dataset.currentVersionId) reasons.push("the table's current version");
    if (version.id === dataset.pinnedVersionId) reasons.push("pinned in Data Hub");
    if (index < keepNewest) reasons.push(keepNewest === 1 ? "the newest version" : `one of the newest ${keepNewest}`);
    reasons.push(...(references.get(version.id) ?? []));
    if (reasons.length > 0) kept.push({ version, reasons });
    else removable.push(version);
  });

  // Files two versions share are stored once: only what no kept version also uses is given back.
  const keptTrees = new Set(kept.map((k) => k.version.treeId));
  const seenTrees = new Set<string>();
  let reclaimableBytes = 0;
  for (const version of removable) {
    if (keptTrees.has(version.treeId) || seenTrees.has(version.treeId)) continue;
    seenTrees.add(version.treeId);
    reclaimableBytes += version.stats.totalBytes;
  }
  return { datasetId, datasetName: dataset.name, keepNewest, kept, removable, reclaimableBytes };
}

export interface CompactionResult {
  removed: number;
  freedBytes: number;
  /** Versions the person confirmed that are no longer removable (something now refers to them, or they are current). */
  spared: number;
}

/** Removes the versions of a plan the person confirmed — but only those that are STILL removable now: the plan is worked out again
 *  first, so a version something began to refer to since it was shown is spared, and nothing outside the confirmed list goes. */
export async function applyCompaction(projectId: string, datasetId: string, confirmedVersionIds: string[], options: { keepNewest?: number } = {}): Promise<CompactionResult> {
  const fresh = await planCompaction(projectId, datasetId, options);
  const stillRemovable = new Set(fresh.removable.map((v) => v.id));
  const toRemove = confirmedVersionIds.filter((id) => stillRemovable.has(id));
  if (toRemove.length === 0) return { removed: 0, freedBytes: 0, spared: confirmedVersionIds.length };
  const result = await useDatasetStore.getState().removeVersions(datasetId, toRemove);
  return { removed: result.removed.length, freedBytes: result.freedBytes, spared: confirmedVersionIds.length - result.removed.length };
}
