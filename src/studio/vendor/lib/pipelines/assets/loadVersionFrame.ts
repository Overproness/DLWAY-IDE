// Reads one exact dataset version into an in-memory DataFrame through the query engine — the shared
// "get me the rows" step of the ML operations (split, train, evaluate). Never resolves "latest": a
// node's input is always the specific version the upstream node produced.

import { engineResultToDataFrame } from "@/lib/dataHub/transform/loadDatasetSource";
import type { EngineHandle } from "@/lib/dataHub/engine/types";
import type { DatasetVersion } from "@/lib/dataHub/model/types";
import type { CellValue, DataFrame } from "@/lib/ml/preprocessing/types";
import type { ArtifactReference } from "../types";
import { registerDatasetVersionTable } from "./registerDatasetVersionTable";
import { resolveDatasetVersion } from "./resolveDatasetVersion";

/** Above this many rows an ML step refuses rather than risk exhausting the tab's memory (the rows
 *  are copied into JS arrays, and for training into the worker as well). */
export const ML_MAX_ROWS = 200_000;

export type LoadVersionFrameResult =
  | { ok: true; df: DataFrame; version: DatasetVersion }
  /** `tooBig` (only when `maxRows` was given and the version has more): its table is registered with the engine and no row was read, for a step that can run in SQL instead. */
  | { ok: false; message: string; tooBig?: { version: DatasetVersion; tableSql: string; rowCount: number } };

export async function loadVersionFrame(input: {
  projectId: string;
  ref: ArtifactReference | undefined;
  engine: EngineHandle;
  /** Unique DuckDB virtual-file name for this read. */
  tableName: string;
  /** How the input is called in error messages, e.g. `the "data" input`. */
  label: string;
  /** More rows than this are not read into the page: the result says so (`tooBig`) instead. */
  maxRows?: number;
}): Promise<LoadVersionFrameResult> {
  const { ref } = input;
  if (!ref?.assetId || !ref.versionId) return { ok: false, message: `${input.label} isn't connected to a step that produced a dataset.` };

  const resolved = await resolveDatasetVersion(input.projectId, ref.assetId, { policy: "pinned", versionId: ref.versionId });
  if (!resolved.ok) return { ok: false, message: `${input.label}: ${resolved.message}` };

  try {
    const tableSql = await registerDatasetVersionTable(input.projectId, resolved.version, input.engine, input.tableName);
    if (input.maxRows !== undefined) {
      const known = resolved.version.stats.rowCount;
      const rowCount = typeof known === "number" ? known : Number((await input.engine.query(`SELECT count(*) FROM ${tableSql}`)).rows[0]?.[0] ?? 0);
      if (rowCount > input.maxRows) return { ok: false, message: `${input.label} has ${rowCount.toLocaleString()} rows, more than the ${input.maxRows.toLocaleString()} this step reads into the page.`, tooBig: { version: resolved.version, tableSql, rowCount } };
    }
    const df = engineResultToDataFrame(await input.engine.query(`SELECT * FROM ${tableSql}`));
    return { ok: true, df, version: resolved.version };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
}

export function columnOf(df: DataFrame, name: string): DataFrame["columns"][number] | undefined {
  return df.columns.find((c) => c.name === name);
}

/** Copies the rows at `indexes` (all rows by default) of the named columns into plain objects. */
export function frameToRecords(df: DataFrame, indexes?: number[], names?: string[]): Record<string, CellValue>[] {
  const columns = names ? names.map((n) => columnOf(df, n)).filter((c): c is NonNullable<typeof c> => !!c) : df.columns;
  const rows = indexes ?? Array.from({ length: df.rowCount }, (_, i) => i);
  return rows.map((i) => {
    const record: Record<string, CellValue> = {};
    for (const column of columns) record[column.name] = column.values[i];
    return record;
  });
}

export function isMissing(value: CellValue | undefined): boolean {
  return value === null || value === undefined || (typeof value === "number" && Number.isNaN(value)) || value === "";
}
