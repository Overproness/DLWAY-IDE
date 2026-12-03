// Reading a dataset that is too large to hold in the registry — one that is read in pages, or whose
// rows were too many to keep inline — for a fine-tune. The exact version the Studio shows is resolved
// and read through the query engine, as a pipeline step reads its input (lib/pipelines/assets), but
// with a limit: one row past `limit` is enough to know there are too many, and the data is refused
// with the limit stated instead of being read in full and exhausting the tab.
//
// Loaded on demand, when the dataset is chosen; nothing here runs on opening the screen.

import { FINE_TUNE_MAX_ROWS } from "./defaults";

export type LoadedRows = { ok: true; headers: string[]; records: Record<string, unknown>[] } | { ok: false; message: string };

export async function loadDatasetRows(projectId: string, datasetId: string, versionId: string, limit = FINE_TUNE_MAX_ROWS): Promise<LoadedRows> {
  // Everything heavy is imported here, not at the top: the screen stays light until a large dataset is asked for.
  const [{ createEngine }, { withScopedFiles }, { resolveDatasetVersion }, { registerDatasetVersionTable }, { engineResultToDataFrame }, { frameToRecords }] = await Promise.all([
    import("@/lib/dataHub/engine"),
    import("@/lib/dataHub/engine/scopedFiles"),
    import("@/lib/pipelines/assets/resolveDatasetVersion"),
    import("@/lib/pipelines/assets/registerDatasetVersionTable"),
    import("@/lib/dataHub/transform/loadDatasetSource"),
    import("@/lib/pipelines/assets/loadVersionFrame"),
  ]);
  const resolved = await resolveDatasetVersion(projectId, datasetId, { policy: "pinned", versionId });
  if (!resolved.ok) return { ok: false, message: resolved.message };
  const engine = withScopedFiles(await createEngine());
  try {
    const tableSql = await registerDatasetVersionTable(projectId, resolved.version, engine, `fine-tune-${datasetId}`);
    const df = engineResultToDataFrame(await engine.query(`SELECT * FROM ${tableSql} LIMIT ${limit + 1}`));
    if (df.rowCount > limit) return { ok: false, message: `This dataset has more than ${limit.toLocaleString()} rows; fine-tuning in the browser is limited to ${limit.toLocaleString()}. Use PrepFlow or a pipeline to take a sample first.` };
    return { ok: true, headers: df.columns.map((column) => column.name), records: frameToRecords(df) };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  } finally {
    await engine.close().catch(() => {});
  }
}
