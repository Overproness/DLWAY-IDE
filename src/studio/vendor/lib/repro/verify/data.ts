// The hash of the rows a dataset version holds now, taken the way a run takes it when it starts (lib/repro/capsule/capture.ts), so the two can be compared.

import { assertDatasetAvailable } from "@/lib/dataHub/dependencies";
import type { EngineHandle } from "@/lib/dataHub/engine/types";
import { readDatasetVersionSource } from "@/lib/dataHub/versionSource";
import { toBuilderDataset } from "@/lib/ml/builderDataset";
import { rowsHash } from "../capsule/capture";

export type CurrentData = { ok: true; contentHash: string; rows: number } | { ok: false; reason: string };

/** The rows a dataset version holds now. `engine` is one the caller already has open. */
export async function currentDataRows(projectId: string, datasetId: string, versionId: string, engine?: EngineHandle): Promise<{ ok: true; headers: string[]; records: Record<string, unknown>[] } | { ok: false; reason: string }> {
  try {
    await assertDatasetAvailable(projectId, datasetId, versionId);
    const source = await readDatasetVersionSource(projectId, datasetId, versionId, engine);
    if (!source) return { ok: false, reason: "The dataset version could not be read." };
    if (source.access !== "inline") return { ok: false, reason: "That version of the dataset is read in pages, so its rows cannot be hashed in one piece." };
    const dataset = toBuilderDataset(source);
    return { ok: true, headers: dataset.headers, records: dataset.records as Record<string, unknown>[] };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
}

/** The rows a dataset version holds now, and their hash: only for what compares the hash, since hashing a big table takes a while. */
export async function currentDataRowsHashed(projectId: string, datasetId: string, versionId: string, engine?: EngineHandle): Promise<{ ok: true; headers: string[]; records: Record<string, unknown>[]; contentHash: string } | { ok: false; reason: string }> {
  const now = await currentDataRows(projectId, datasetId, versionId, engine);
  if (!now.ok) return now;
  try {
    return { ...now, contentHash: await rowsHash(now.headers, now.records) };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
}

export async function currentDataHash(projectId: string, datasetId: string, versionId: string): Promise<CurrentData> {
  const now = await currentDataRowsHashed(projectId, datasetId, versionId);
  return now.ok ? { ok: true, contentHash: now.contentHash, rows: now.records.length } : now;
}
