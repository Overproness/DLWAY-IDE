import type { TableRef } from "@/lib/database/types";
import type { DatabaseImportMode } from "@/lib/database/snapshotMode";
import type { ProjectAsset } from "@/lib/project-store";
import type { Dataset, DatasetVersion } from "./types";

/** Display names are editable and can collide across schemas or object kinds. */
export function databaseTableKey(connectionId: string, ref: TableRef, mode: DatabaseImportMode): string {
  return `${connectionId}::${JSON.stringify([ref.engine, ref.kind, ref.database ?? null, ref.schema ?? null, ref.name, mode])}`;
}

/** Saved current versions own import identity. The legacy asset bridges the short
 * interval between a successful import and its conversion into dataset records. */
export function importedDatabaseTables(
  projectId: string | null,
  datasets: Record<string, Dataset>,
  versions: Record<string, DatasetVersion>,
  projectAssets: ProjectAsset[],
): Set<string> {
  const keys = new Set<string>();
  if (!projectId) return keys;
  for (const dataset of Object.values(datasets)) {
    if (dataset.projectId !== projectId || dataset.deletedAt) continue;
    const version = versions[dataset.currentVersionId];
    if (!version || version.projectId !== projectId || version.datasetId !== dataset.id) continue;
    const ref = version.databaseRef;
    if (ref?.connectionId && ref.tableRef && (ref.mode === "live" || ref.mode === "snapshot")) {
      keys.add(databaseTableKey(ref.connectionId, ref.tableRef, ref.mode));
    }
  }
  for (const asset of projectAssets) {
    // A known dataset is authoritative, including its trash state. Never revive
    // it using old project metadata or count lazy-loaded historical versions.
    if (datasets[asset.id] || asset.type !== "dataSource") continue;
    const { connectionId, dbTableRef, dbImportMode } = asset.metadata;
    if (typeof connectionId !== "string" || !connectionId || (dbImportMode !== "live" && dbImportMode !== "snapshot")) continue;
    if (!dbTableRef || typeof dbTableRef !== "object") continue;
    const ref = dbTableRef as TableRef;
    if (typeof ref.engine !== "string" || typeof ref.name !== "string" || !ref.name || !["table", "view", "collection"].includes(ref.kind)) continue;
    keys.add(databaseTableKey(connectionId, ref, dbImportMode));
  }
  return keys;
}
