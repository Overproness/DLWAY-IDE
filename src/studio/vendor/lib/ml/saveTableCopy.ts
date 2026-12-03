// "Save a copy to Data Hub": freezes one of the live model tables as an ordinary dataset, which no longer changes when more models are scored.
import { putBlob } from "@/lib/dataHub/storage/opfs";
import { useDatasetStore } from "@/lib/dataHub/store/datasetStore";
import type { DatasetAsset } from "@/lib/dataHub/model/types";
import { liveTableCsv, type LiveTable } from "./modelTables";

/** Adds the table's current rows to the project's Data Hub as a new dataset named for the table and the day. Returns the dataset's id. */
export async function saveTableCopy(projectId: string, table: LiveTable): Promise<string> {
  const csv = liveTableCsv(table);
  const stamp = new Date().toISOString().slice(0, 10);
  const fileName = `${table.name.toLowerCase().replace(/\s+/g, "_")}_${stamp}.csv`;
  const stored = await putBlob(projectId, new File([csv], fileName, { type: "text/csv" }));
  const store = useDatasetStore.getState();
  const dataset = await store.addDataset({ name: `${table.name} (${stamp})`, kind: "tabular", origin: "data_hub" });
  const asset: DatasetAsset = {
    treeId: "",
    path: fileName,
    parentPath: "",
    name: fileName,
    nameLower: fileName.toLowerCase(),
    kind: "file",
    role: "primary",
    formatId: "csv",
    blob: { hash: stored.hash, size: stored.size, contentType: "text/csv" },
    addedAt: Date.now(),
  };
  await store.addVersion(dataset.id, {
    createdBy: "import",
    assets: [asset],
    primaryAssetPath: fileName,
    stats: { fileCount: 1, totalBytes: stored.size, rowCount: table.records.length, columnCount: table.headers.length },
  });
  return dataset.id;
}
