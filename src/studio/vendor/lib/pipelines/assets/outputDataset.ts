// Where a pipeline node publishes the dataset it produces (plan §7.2: "Outputs either create a
// named dataset or append an immutable version to an explicitly chosen dataset"). The default is a
// dedicated output dataset per node: created the first time the node runs, then one new version per
// run. Nothing a node reads is ever written to — writing back into an input made a node that reads
// "latest" re-read its own previous output on the next run.

import { get as idbGet, getAllByIndex } from "@/lib/idb/db";
import { openStudioDb } from "@/lib/idb/schema";
import { getProjectAssets, upsertAsset } from "@/lib/project-store";
import { useDatasetStore } from "@/lib/dataHub/store/datasetStore";
import type { Dataset } from "@/lib/dataHub/model/types";
import type { DatasetOutputPolicy } from "../types";
import { ensureDatasetStoreLoaded } from "./ensureDatasetStoreLoaded";

export interface ResolveOutputDatasetInput {
  projectId: string;
  definitionId: string;
  nodeId: string;
  /** Omitted means a dedicated dataset with the default name. */
  policy?: DatasetOutputPolicy;
  origin: Dataset["origin"];
  defaultName: string;
  /** Datasets this node reads. An `existing` target may not be one of them. */
  inputDatasetIds: string[];
  /** Dataset whose ML column roles the new output starts with. */
  inheritMlSchemaFrom?: string;
}

export interface ResolvedOutputDataset {
  datasetId: string;
  created: boolean;
}

interface PipelineOutputTag {
  definitionId: string;
  nodeId: string;
}

function isTagFor(value: unknown, definitionId: string, nodeId: string): value is PipelineOutputTag {
  const tag = value as Partial<PipelineOutputTag> | undefined;
  return !!tag && tag.definitionId === definitionId && tag.nodeId === nodeId;
}

/** The persisted Dataset row (IndexedDB is authoritative — the in-memory store can lag), or
 *  undefined when it doesn't exist or belongs to another project. */
export async function getDatasetRow(projectId: string, datasetId: string): Promise<Dataset | undefined> {
  const db = await openStudioDb();
  const row = await idbGet<Dataset>(db, "datasets", datasetId);
  return row && row.projectId === projectId ? row : undefined;
}

function uniqueName(base: string, existingNames: string[]): string {
  const taken = new Set(existingNames);
  if (!taken.has(base)) return base;
  let n = 2;
  while (taken.has(`${base} (${n})`)) n++;
  return `${base} (${n})`;
}

export async function resolveOutputDataset(input: ResolveOutputDatasetInput): Promise<ResolvedOutputDataset> {
  const { projectId, definitionId, nodeId, policy } = input;
  await ensureDatasetStoreLoaded(projectId);

  if (policy?.mode === "existing") {
    const row = await getDatasetRow(projectId, policy.datasetId);
    if (!row || row.deletedAt) {
      throw new Error(`Output dataset "${policy.datasetId}" doesn't exist in this project (or is in the Trash).`);
    }
    if (input.inputDatasetIds.includes(row.id)) {
      throw new Error(
        `This step can't write its output into "${row.name}", one of its own inputs, pick a different dataset, or use a dedicated output dataset.`,
      );
    }
    return { datasetId: row.id, created: false };
  }

  // Dedicated: reuse the dataset already created for this node, if it still exists.
  const tagged = getProjectAssets(projectId).find((a) => a.type === "dataSource" && isTagFor(a.metadata?.pipelineOutput, definitionId, nodeId));
  if (tagged) {
    const row = await getDatasetRow(projectId, tagged.id);
    if (row && !row.deletedAt) return { datasetId: row.id, created: false };
  }

  const db = await openStudioDb();
  const existingNames = (await getAllByIndex<Dataset>(db, "datasets", "by_project", projectId)).filter((d) => !d.deletedAt).map((d) => d.name);
  const name = uniqueName((policy?.mode === "dedicated" && policy.name) || input.defaultName, existingNames);
  const mlSchema = input.inheritMlSchemaFrom ? (await getDatasetRow(projectId, input.inheritMlSchemaFrom))?.mlSchema : undefined;

  const dataset = await useDatasetStore.getState().addDataset({ name, kind: "tabular", origin: input.origin, mlSchema });
  // upsertAsset merges metadata into the dataSource asset addDataset just wrote.
  upsertAsset(
    { id: dataset.id, type: "dataSource", name, module: "dataHub", status: "ready", metadata: { pipelineOutput: { definitionId, nodeId } satisfies PipelineOutputTag } },
    projectId,
  );
  return { datasetId: dataset.id, created: true };
}
