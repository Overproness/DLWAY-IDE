// The generic "publish an already-computed DataFrame as a new dataset version" primitive neither
// applyRecipe (lib/dataHub/transform/apply.ts, entangled with recipe-specific SQL/JS dual-path
// execution and recipeRef bookkeeping) nor materializeStepOutput (lib/dataHub/materialize.ts,
// writes into the OLD DataSource/DataRegistry model via the old flat storeBlob — invisible to
// useDatasetStore/resolveDatasetVersion and everything built on them) can provide. Mirrors
// applyRecipe's own tail exactly (DataFrame -> putBlob -> one DatasetAsset -> addVersion).
//
// With an engine the table is written as typed Parquet (dataFrameToParquet.ts), so a column's type survives
// being saved: text like "00123" stays text and a Yes/No column the person made True/False stays that. A CSV is
// the way out when no engine is given or the write fails — it is read back by guessing types.

import { dataFrameToCsv } from "@/lib/dataHub/transform/dataFrameToCsv";
import { dataFrameToParquet } from "@/lib/dataHub/engine/dataFrameToParquet";
import type { EngineHandle } from "@/lib/dataHub/engine/types";
import type { ColumnFormats } from "@/lib/dataHub/transform/columnFormats";
import { putBlob } from "@/lib/dataHub/storage/opfs";
import { useDatasetStore, type NewVersionInput } from "@/lib/dataHub/store/datasetStore";
import { recordLineage } from "@/lib/project-store";
import { findStepOutputs, stampPipelineCommit, type PipelineCommit } from "./commitProvenance";
import type { DataFrame } from "@/lib/ml/preprocessing/types";
import type { DatasetAsset, DatasetVersion } from "@/lib/dataHub/model/types";
import { ensureDatasetStoreLoaded } from "./ensureDatasetStoreLoaded";

export interface PublishDataFrameAsVersionInput {
  projectId: string;
  /** The OUTPUT dataset (see outputDataset.ts) — the new version's parent is its previous version. */
  datasetId: string;
  df: DataFrame;
  createdBy: DatasetVersion["createdBy"];
  label?: string;
  /** The dataset versions this DataFrame was computed from. Recorded as lineage edges rather than
   *  as `parentVersionId`, which Data Hub's Versions panel assumes points inside the same dataset. */
  inputVersionIds?: string[];
  /** The pipeline step writing this version — stamped on it so an interrupted run can tell what it had already written. */
  commit?: PipelineCommit;
  /** The running engine. Given one, the table is saved as typed Parquet instead of CSV. */
  engine?: EngineHandle;
  /** The prediction target column(s) and image shape the table was prepared for, saved on the version so Model Builder doesn't have to guess them again. */
  modelMeta?: DatasetVersion["modelMeta"];
}

/** The version this run's step already committed to this dataset, if any. */
async function versionAlreadyCommitted(projectId: string, datasetId: string, commit: PipelineCommit): Promise<DatasetVersion | undefined> {
  await ensureDatasetStoreLoaded(projectId);
  const versions = useDatasetStore.getState().versions;
  for (const asset of findStepOutputs(projectId, commit.runId, commit.nodeId)) {
    if (asset.type !== "datasetVersion" || asset.metadata?.datasetId !== datasetId) continue;
    const version = versions[asset.id];
    if (version) return version;
  }
  return undefined;
}

/** The content of a version holding the table `df`: the table written to the project's blob store (typed Parquet when there is an engine, CSV otherwise) and described as the one file a version of a
 *  table is made of. Nothing is added to a dataset yet: the caller adds it as the next version of one (publishDataFrameAsVersion) or as the first version of a new one (addDataset's initialVersion). */
export async function buildDataFrameVersionInput(input: Pick<PublishDataFrameAsVersionInput, "projectId" | "df" | "createdBy" | "label" | "engine" | "modelMeta">): Promise<NewVersionInput> {
  let format: "parquet" | "csv" = "csv";
  let bytes: Uint8Array = new Uint8Array();
  let headers = input.df.columns.map((c) => c.name);
  if (input.engine && input.df.columns.length > 0) {
    try {
      const written = await dataFrameToParquet(input.engine, input.df);
      format = "parquet";
      bytes = written.bytes;
      headers = written.columns;
    } catch {
      // The engine couldn't write it; fall through to CSV below.
    }
  }
  if (format === "csv") bytes = new TextEncoder().encode(dataFrameToCsv(input.df));
  const fileName = format === "parquet" ? "data.parquet" : "data.csv";
  const contentType = format === "parquet" ? "application/vnd.apache.parquet" : "text/csv";
  const stored = await putBlob(input.projectId, new File([new Uint8Array(bytes)], fileName, { type: contentType }));

  const asset: DatasetAsset = {
    treeId: "", // datasetStore.addVersion recomputes and overwrites this for every asset
    path: fileName,
    parentPath: "",
    name: fileName,
    nameLower: fileName.toLowerCase(),
    kind: "file",
    role: "primary",
    formatId: format,
    blob: { hash: stored.hash, size: stored.size, contentType },
    headers,
    rowCount: input.df.rowCount,
    addedAt: Date.now(),
  };
  return {
    createdBy: input.createdBy,
    assets: [asset],
    primaryAssetPath: fileName,
    stats: {
      fileCount: 1,
      totalBytes: stored.size,
      rowCount: input.df.rowCount,
      columnCount: input.df.columns.length,
    },
    label: input.label,
    // A Format step in a PrepFlow graph leaves its formats on the table; they travel with the saved version.
    columnFormats: input.df.metadata?.columnFormats as ColumnFormats | undefined,
    ...(input.modelMeta ? { carryOver: { modelMeta: input.modelMeta } } : {}),
  };
}

export async function publishDataFrameAsVersion(input: PublishDataFrameAsVersionInput): Promise<DatasetVersion> {
  // A step commits its output exactly once per run: if this run and step already wrote a version to this dataset — an
  // attempt that wrote and then failed, or a step executed twice after a session takeover — that version is the result.
  // A second attempt must never leave a second copy of the same output behind.
  if (input.commit) {
    const already = await versionAlreadyCommitted(input.projectId, input.datasetId, input.commit);
    if (already) return already;
  }
  const versionInput = await buildDataFrameVersionInput(input);
  await ensureDatasetStoreLoaded(input.projectId);
  const version = await useDatasetStore.getState().addVersion(input.datasetId, versionInput);
  if (input.inputVersionIds?.length) recordLineage(input.inputVersionIds, version.id, input.projectId);
  if (input.commit) stampPipelineCommit(input.projectId, version.id, input.commit);
  return version;
}
