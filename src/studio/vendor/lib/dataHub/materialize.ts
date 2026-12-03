import type { DataFrame } from "../ml/preprocessing/types";
import type { DataHubCell, InlineDataSource } from "./types";
import { INLINE_SPILL_PREVIEW_ROWS, shouldSpillInline } from "./inlineSpill";
import { storeBlob } from "./storage";
import { getActiveProjectId } from "../project-store";
import { getWorkspace } from "../workspace-store";

/**
 * Above this size, a materialized dataset is also mirrored to the project's real disk folder
 * (".dlway/datasets/<projectId>/<id>.json") rather than living only in OPFS. OPFS remains the
 * store every read goes through — the disk copy is a durable, user-visible backup so large
 * materializations survive things like OPFS quota eviction or the user copying the project
 * folder elsewhere. Only applies when the current project is disk-backed (see
 * getWorkspace().hasDiskAccess) — browser-only projects have no directory handle to write to.
 */
export const DATASET_DISK_PERSIST_THRESHOLD_BYTES = 5 * 1024 * 1024; // 5 MB

function dfToParsed(df: DataFrame): { headers: string[]; rows: DataHubCell[][] } {
  const headers = df.columns.map((c) => c.name);
  const rows: DataHubCell[][] = [];
  for (let i = 0; i < df.rowCount; i++) {
    rows.push(df.columns.map((c) => {
      const v = c.values[i];
      return v == null ? "" : typeof v === "number" ? v : String(v);
    }));
  }
  return { headers, rows };
}

function toRecords(headers: string[], rows: DataHubCell[][]): Record<string, DataHubCell>[] {
  return rows.map((row) => {
    const rec: Record<string, DataHubCell> = {};
    headers.forEach((h, i) => { rec[h] = row[i]; });
    return rec;
  });
}

/** Appends "_v1", "_v2", … the first time `base` collides with an existing name — keeps prior
 *  materializations around instead of silently overwriting (PLAN 4.4). */
export function nextVersionedName(base: string, existingNames: string[]): string {
  const existing = new Set(existingNames);
  if (!existing.has(base)) return base;
  let v = 1;
  while (existing.has(`${base}_v${v}`)) v++;
  return `${base}_v${v}`;
}

/** Fire-and-forget mirror of a materialized dataset blob to ".dlway/datasets/<projectId>/<id>.json"
 *  on the project's real disk folder, for datasets at/above DATASET_DISK_PERSIST_THRESHOLD_BYTES.
 *  CodeEditor.tsx is the sole owner of the File System Access directory handle, so — mirroring the
 *  existing "studio:writeVisualization"/"studio:writeProjectManifest" convention — this just
 *  dispatches an event for it to handle; there is no confirmation path back to the caller (same as
 *  those two), so the returned `diskPath` is optimistic, not a guarantee the write landed. Silently
 *  no-ops for browser-only (non-disk-backed) projects.
 */
function mirrorToDiskIfLarge(id: string, blob: Blob): string | undefined {
  if (typeof window === "undefined") return undefined;
  if (blob.size < DATASET_DISK_PERSIST_THRESHOLD_BYTES) return undefined;
  if (!getWorkspace().hasDiskAccess) return undefined;
  const projectId = getActiveProjectId();
  if (!projectId) return undefined;

  const fileName = `${id}.json`;
  window.dispatchEvent(
    new CustomEvent("studio:writeDataset", {
      detail: { projectId, fileName, blob },
    }),
  );
  return `.dlway/datasets/${projectId}/${fileName}`;
}

/** NOT how PrepFlow saves its result any more: that is lib/ml/preprocessing/saveFlowResult.ts (a new version of the dataset, or a new dataset, as typed Parquet). This writes the rows as an
 *  uncompressed JSON copy (about 10 times the size of the same table as Parquet) and makes a dataset with no version history; nothing in the app calls it.
 *
 *  Converts a preprocessing step's output DataFrame into a new Data Hub DataSource, persisting
 *  the full rows to OPFS the same way DataHub's own file-ingest path does (blobKey + inlineSpill
 *  for large outputs) — see DataHub.tsx::emitToRegistry for the pattern this mirrors. Tags the
 *  result `origin: "preprocessing_output"` (PLAN 4.2) so Data Hub / Model Builder can tell it
 *  apart from a directly-ingested source. Snapshot semantics: this is a one-time materialization
 *  of the step's current output, not a live view (PLAN 4.2 Option A — the recommended MVP).
 *  Datasets at/above DATASET_DISK_PERSIST_THRESHOLD_BYTES are additionally mirrored to disk —
 *  see mirrorToDiskIfLarge above.
 */
export async function materializeStepOutput(
  df: DataFrame,
  name: string,
  targetColumns?: string[],
): Promise<InlineDataSource> {
  const { headers, rows } = dfToParsed(df);
  const id = `prepflow-output-${crypto.randomUUID()}`;
  const blobKey = `dataset-${id}`;
  const blob = new Blob([JSON.stringify({ headers, rows })], { type: "application/json" });
  await storeBlob(blobKey, blob);
  const records = toRecords(headers, rows);
  const diskPath = mirrorToDiskIfLarge(id, blob);

  // Rides df.metadata (set by transforms like imageResize.ts) plus the PrepFlow toolbar's target
  // selection through into the new dataset, so Model Builder doesn't have to re-guess either.
  const imageShape = df.metadata?.imageShape as [number, number, number] | undefined;
  const modelMeta =
    (targetColumns && targetColumns.length > 0) || imageShape
      ? { targetColumns, imageShape }
      : undefined;

  const full: InlineDataSource = {
    access: "inline",
    id,
    name,
    headers,
    rows,
    records,
    parsed: { headers, rows },
    format: "derived",
    formatId: "derived",
    size: blob.size,
    blobKey,
    addedAt: Date.now(),
    origin: "preprocessing_output",
    sourceKind: "file",
    diskPath,
    modelMeta,
  };

  if (!shouldSpillInline(headers, rows)) return full;

  const inlineSpillKey = `inline-spill-${id}`;
  await storeBlob(inlineSpillKey, new Blob([JSON.stringify({ headers, rows, records })], { type: "application/json" }));
  return {
    ...full,
    rows: rows.slice(0, INLINE_SPILL_PREVIEW_ROWS),
    records: records.slice(0, INLINE_SPILL_PREVIEW_ROWS),
    parsed: { headers, rows: rows.slice(0, INLINE_SPILL_PREVIEW_ROWS) },
    inlineSpillKey,
  };
}
