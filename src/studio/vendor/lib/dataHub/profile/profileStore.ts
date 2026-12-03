// The first CRUD layer over the IDB `profiles` store (defined in lib/idb/schema.ts since chunk 1,
// unused until now — the same situation recipeStore.ts found the `recipes` store in). Keyed
// [versionId, assetPath] exactly per the plan's own schema table. Versions are immutable, so
// there is no invalidation to build: a cached profile for a given version never goes stale.

import { get as idbGet, put as idbPut } from "@/lib/idb/db";
import { openStudioDb } from "@/lib/idb/schema";
import type { ColumnProfile } from "../eda";
import type { QualityIssue } from "./qualityIssues";
import type { CorrelationPair } from "./correlations";
import type { DataFrame } from "@/lib/ml/preprocessing/types";

export interface ProfileAnalysis {
  qualityIssues: QualityIssue[];
  correlations: CorrelationPair[];
  /** ANALYSIS_REVISION when computed. Missing or older means a check has been added since. */
  revision?: number;
}

const listeners = new Set<() => void>();
let revision = 0;
export const getProfileCacheRevision = () => revision;
export function subscribeProfileCache(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export interface CachedProfile {
  versionId: string;
  assetPath: string;
  profiles: ColumnProfile[];
  computedAt: number;
  analysis?: ProfileAnalysis;
  preview?: DataFrame;
}

export async function getCachedProfile(versionId: string, assetPath: string): Promise<CachedProfile | null> {
  const db = await openStudioDb();
  const row = await idbGet<CachedProfile>(db, "profiles", [versionId, assetPath]);
  return row ?? null;
}

export async function putCachedProfile(versionId: string, assetPath: string, profiles: ColumnProfile[], extras: { analysis?: ProfileAnalysis; preview?: DataFrame } = {}): Promise<void> {
  const db = await openStudioDb();
  const record: CachedProfile = { versionId, assetPath, profiles, computedAt: Date.now(), ...extras };
  await idbPut(db, "profiles", record);
  revision++;
  for (const listener of listeners) listener();
}
