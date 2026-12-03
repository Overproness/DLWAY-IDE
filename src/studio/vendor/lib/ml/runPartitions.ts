// Which rows of the dataset a classical script used for training, validation and testing, kept with the model so it can be explained later on the
// rows it did not learn from. The script makes its own seeded split (and reports which rows went where), so the split cannot be worked out again from
// the data alone. The row numbers are stored in the project's blob store; the model's asset only carries the hash and the row count (the numbers
// would bloat the project manifest).

import { getAsset, upsertAsset, type ProjectAsset } from "@/lib/project-store";
import { getBlobByHash, putBlob } from "@/lib/dataHub/storage/opfs";

export interface SavedPartitions {
  train: number[];
  val: number[];
  test: number[];
}

/** Keeps the split with the model's asset. `rowCount` is how many rows the dataset had, so the split is only used on a dataset of the same size. */
export async function savePartitions(projectId: string, modelAssetId: string, partitions: SavedPartitions, rowCount: number): Promise<void> {
  const asset = getAsset(modelAssetId, projectId);
  if (!asset) return;
  const stored = await putBlob(projectId, new Blob([JSON.stringify(partitions)], { type: "application/json" }));
  upsertAsset({ ...asset, metadata: { partitionsHash: stored.hash, partitionRows: rowCount } }, projectId);
}

/** The split saved with a model, when there is one and the dataset has the same number of rows; null otherwise. */
export async function loadPartitions(projectId: string, model: Pick<ProjectAsset, "metadata">, rowCount: number): Promise<SavedPartitions | null> {
  const hash = model.metadata?.partitionsHash;
  if (typeof hash !== "string" || model.metadata?.partitionRows !== rowCount) return null;
  const blob = await getBlobByHash(projectId, hash);
  if (!blob) return null;
  try {
    const parsed = JSON.parse(await blob.text()) as Partial<SavedPartitions>;
    const list = (value: unknown): number[] => (Array.isArray(value) ? value.filter((i): i is number => Number.isInteger(i) && i >= 0 && i < rowCount) : []);
    return { train: list(parsed.train), val: list(parsed.val), test: list(parsed.test) };
  } catch {
    return null;
  }
}
