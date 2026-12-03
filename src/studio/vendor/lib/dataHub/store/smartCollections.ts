// Smart collections — a named, saved FILTER (kind/origin/name-contains), re-evaluated live against
// current datasets, rather than a fixed set of member ids. This is the concrete difference from the
// existing flat/manual collections (Dataset.tags, DatasetLibrary.tsx's own addDatasetsToCollection):
// a manual collection's membership is written once and stays fixed until someone edits it; a smart
// collection's membership is never stored at all — matchesSmartCollectionFilter is called fresh
// against the live dataset list every render, so e.g. "everything imported from Kaggle" always
// reflects reality, including a dataset imported after the collection was created.
//
// Not a Zustand store — a plain IDB kv-backed CRUD module, the same shape findDuplicateDatasets.ts
// already established for a one-shot-query-not-a-reactive-subscription need. Persisted under the
// existing, general-purpose `kv` store (lib/idb/schema.ts, keyPath "key") rather than a new
// dedicated object store — the same store diskHandles.ts/migrateProjectsFromLocalStorage.ts already
// use for small, per-project or singleton settings-shaped values, and a genuinely proportionate
// reuse for "one small array of definitions per project" rather than a new schema version.

import { openStudioDb } from "@/lib/idb/schema";
import { get as idbGet, put as idbPut } from "@/lib/idb/db";
import type { Dataset } from "../model/types";

export interface SmartCollectionFilter {
  kind?: Dataset["kind"];
  origin?: Dataset["origin"];
  /** Case-insensitive substring match against Dataset.name. */
  nameContains?: string;
}

export interface SmartCollectionDef {
  id: string;
  name: string;
  filter: SmartCollectionFilter;
  createdAt: number;
}

interface KvRow {
  key: string;
  value: SmartCollectionDef[];
}

function kvKey(projectId: string): string {
  return `smartCollections:${projectId}`;
}

export async function listSmartCollections(projectId: string): Promise<SmartCollectionDef[]> {
  const db = await openStudioDb();
  const row = await idbGet<KvRow>(db, "kv", kvKey(projectId));
  return row?.value ?? [];
}

export async function saveSmartCollection(projectId: string, def: SmartCollectionDef): Promise<void> {
  const db = await openStudioDb();
  const existing = await listSmartCollections(projectId);
  const next = [...existing.filter((d) => d.id !== def.id), def];
  await idbPut(db, "kv", { key: kvKey(projectId), value: next });
}

export async function deleteSmartCollection(projectId: string, id: string): Promise<void> {
  const db = await openStudioDb();
  const existing = await listSmartCollections(projectId);
  await idbPut(db, "kv", { key: kvKey(projectId), value: existing.filter((d) => d.id !== id) });
}

/** A filter with every field empty matches nothing — a caller-side guard (the "New smart
 *  collection" form) should refuse to save one, but this function itself stays a pure, honest
 *  predicate rather than special-casing "empty means match everything," which would silently turn
 *  a misconfigured form into a collection containing the whole library. */
export function matchesSmartCollectionFilter(dataset: Dataset, filter: SmartCollectionFilter): boolean {
  if (filter.kind && dataset.kind !== filter.kind) return false;
  if (filter.origin && dataset.origin !== filter.origin) return false;
  if (filter.nameContains && !dataset.name.toLowerCase().includes(filter.nameContains.toLowerCase())) return false;
  return !!(filter.kind || filter.origin || filter.nameContains);
}
