// Saving what a PrepFlow workflow produced. The result goes into Data Hub as typed, compressed Parquet like everything Transform and Pipelines make, either as the NEXT VERSION of the
// dataset it was made from (the default when the workflow reads one dataset: Versions then shows what changed, and any earlier version can be restored) or as a new dataset of its own.
//
// It used to be a new dataset every time, written as an uncompressed JSON copy of every row: a table that was 122 KB as Parquet came out 1.2 MB, had no profile and no version history,
// and sat in the library beside the dataset it was made from as if it were unrelated.

import type { Dataset, DatasetAsset, DatasetVersion } from "../../dataHub/model/types";
import type { DataSource } from "../../dataHub/types";
import { createEngine, type EngineHandle } from "../../dataHub/engine";
import { useDatasetStore, type NewVersionInput } from "../../dataHub/store/datasetStore";
import { track } from "@/lib/analytics/track";
import { ensureDatasetStoreLoaded } from "../../pipelines/assets/ensureDatasetStoreLoaded";
import { buildDataFrameVersionInput, publishDataFrameAsVersion } from "../../pipelines/assets/publishDataFrameAsVersion";
import { quoteLiteral } from "../../dataHub/engine/sql";
import { putBlob } from "../../dataHub/storage/opfs";
import { engineFileSource } from "@/lib/dataHub/engine/engineFileSource";
import { recordLineage } from "../../project-store";
import type { DataFrame } from "./types";

export interface FlowSaveSource {
  datasetId: string;
  name: string;
  /** The version this workflow read (the dataset's current one when it was loaded). */
  versionId?: string;
  versionNumber?: number;
  /** The dataset's current version now. Different from `versionNumber` when the dataset has moved on since the workflow read it. */
  currentVersionNumber?: number;
  /** False for a source that has no dataset of its own to add a version to (a live database query). */
  canTakeVersion: boolean;
}

export interface FlowSavePlan {
  sources: FlowSaveSource[];
  /** A workflow that reads exactly one dataset it can add to defaults to a new version of it; one that joins several defaults to a new dataset. */
  defaultKind: "version" | "dataset";
  defaultDatasetId?: string;
}

/** What the save dialog offers, from the datasets that feed the node being saved. Pure: the library's rows are passed in. */
export function planFlowSave(input: {
  feeding: string[];
  sources: Pick<DataSource, "id" | "name" | "versionId" | "queryBacked">[];
  datasets: Record<string, Pick<Dataset, "kind" | "deletedAt" | "archivedAt" | "currentVersionId">>;
  /** Current versions, by id. A version the workflow read that is no longer current is not in here, and is numbered from `readVersionNumbers`. */
  versions: Record<string, Pick<DatasetVersion, "versionNumber">>;
  /** The version of each dataset the workflow actually read, by dataset id (what its Source node loaded), where that is known. */
  readVersionIds?: Record<string, string | undefined>;
  /** Version numbers the workflow read, by dataset id, for a version that has been replaced as the current one. */
  readVersionNumbers?: Record<string, number | undefined>;
}): FlowSavePlan {
  const sources: FlowSaveSource[] = [];
  for (const datasetId of input.feeding) {
    const source = input.sources.find((s) => s.id === datasetId);
    const dataset = input.datasets[datasetId];
    if (!source) continue;
    const currentVersionId = source.versionId ?? dataset?.currentVersionId;
    const versionId = input.readVersionIds?.[datasetId] ?? currentVersionId;
    const currentVersionNumber = currentVersionId ? input.versions[currentVersionId]?.versionNumber : undefined;
    sources.push({
      datasetId,
      name: source.name,
      versionId,
      versionNumber: versionId === currentVersionId ? currentVersionNumber : (input.readVersionNumbers?.[datasetId] ?? (versionId ? input.versions[versionId]?.versionNumber : undefined)),
      currentVersionNumber,
      canTakeVersion: !!dataset && dataset.kind === "tabular" && !dataset.deletedAt && !dataset.archivedAt && !source.queryBacked,
    });
  }
  const only = sources.length === 1 && sources[0].canTakeVersion ? sources[0] : undefined;
  return { sources, defaultKind: only ? "version" : "dataset", defaultDatasetId: only?.datasetId ?? sources.find((s) => s.canTakeVersion)?.datasetId };
}

/** The prediction target(s) and image shape a table was prepared for. The columns the table no longer has are not carried (a dropped target is no target). */
export function modelMetaFor(df: DataFrame, targetColumns: string[] | undefined, previous?: DatasetVersion["modelMeta"]): DatasetVersion["modelMeta"] | undefined {
  const present = new Set(df.columns.map((c) => c.name));
  const wanted = targetColumns && targetColumns.length > 0 ? targetColumns : previous?.targetColumns;
  const targets = wanted?.filter((name) => present.has(name));
  const imageShape = (df.metadata?.imageShape as [number, number, number] | undefined) ?? previous?.imageShape;
  if ((!targets || targets.length === 0) && !imageShape) return undefined;
  return { ...(targets && targets.length > 0 ? { targetColumns: targets } : {}), ...(imageShape ? { imageShape } : {}) };
}

export type FlowSaveTarget = { kind: "version"; datasetId: string } | { kind: "dataset"; name: string };

export interface SaveFlowResultInput {
  projectId: string;
  df: DataFrame;
  target: FlowSaveTarget;
  /** The datasets the table was computed from, with the version of each that was read. */
  inputs: { datasetId: string; versionId?: string }[];
  targetColumns?: string[];
  /** What the version is called in the history, e.g. "PrepFlow: Data type → Fill missing values". */
  label?: string;
  /** A result the data engine holds (graph/engineSteps.ts): the query that makes every row, run in `engineOverride`; `df` is then only its first rows. */
  engineSql?: string;
}

/** A version made from a query's rows, written as Parquet by the engine (the rows never come to the page), as publishQueryAsVersion writes a pipeline's. */
async function queryVersionInput(engine: EngineHandle, projectId: string, selectSql: string, label: string | undefined, modelMeta: DatasetVersion["modelMeta"] | undefined): Promise<NewVersionInput> {
  const counted = await engine.query(`SELECT count(*) AS n FROM (${selectSql}) AS prepflow_count`);
  const rowCount = Number(counted.rows[0]?.[0] ?? 0);
  const probe = await engine.query(`SELECT * FROM (${selectSql}) AS prepflow_probe LIMIT 0`);
  const headers = probe.columns.map((c) => c.name);
  const fileName = "data.parquet";
  const contentType = "application/vnd.apache.parquet";
  const outName = `prepflow-save-${crypto.randomUUID()}.parquet`;
  let stored: Awaited<ReturnType<typeof putBlob>>;
  try {
    await engine.query(`COPY (${selectSql}) TO ${quoteLiteral(outName)} (FORMAT PARQUET, COMPRESSION ZSTD)`);
    // Stored from the engine's own file: on the desktop Rust copies it into the project's store, and the rows' bytes never come to the page.
    stored = await putBlob(projectId, engineFileSource(engine, outName));
  } finally {
    await engine.dropFile(outName).catch(() => {});
  }
  const asset: DatasetAsset = {
    treeId: "",
    path: fileName,
    parentPath: "",
    name: fileName,
    nameLower: fileName,
    kind: "file",
    role: "primary",
    formatId: "parquet",
    blob: { hash: stored.hash, size: stored.size, contentType },
    headers,
    rowCount,
    addedAt: Date.now(),
  };
  return {
    createdBy: "prepflow",
    assets: [asset],
    primaryAssetPath: fileName,
    stats: { fileCount: 1, totalBytes: stored.size, rowCount, columnCount: headers.length },
    label,
    ...(modelMeta ? { carryOver: { modelMeta } } : {}),
  };
}

export interface SavedFlowResult {
  datasetId: string;
  datasetName: string;
  versionId: string;
  versionNumber: number;
  /** True when a dataset was made, false when a version was added to one. */
  created: boolean;
  bytes: number;
  rowCount: number;
  columnCount: number;
}

export async function saveFlowResult(input: SaveFlowResultInput, engineOverride?: EngineHandle): Promise<SavedFlowResult> {
  const { projectId, df, target } = input;
  await ensureDatasetStoreLoaded(projectId);
  const store = useDatasetStore.getState();
  const inputVersionIds = input.inputs.map((i) => i.versionId).filter((id): id is string => !!id);

  // Checked before anything is written, so a refused save leaves no empty dataset behind.
  let previousModelMeta: DatasetVersion["modelMeta"] | undefined;
  if (target.kind === "version") {
    const dataset = store.datasets[target.datasetId];
    if (!dataset || dataset.deletedAt) throw new Error("That dataset isn't in the library any more, so there is nothing to add a version to. Save the result as a new dataset instead.");
    previousModelMeta = store.versions[dataset.currentVersionId]?.modelMeta;
  } else if (!target.name.trim()) {
    throw new Error("Give the new dataset a name.");
  }

  // The engine writes the Parquet. One that can't start is not fatal: the table is then kept as CSV, which is read back by guessing its types.
  let engine = engineOverride;
  let ownsEngine = false;
  if (!engine) {
    try {
      engine = await createEngine();
      ownsEngine = true;
    } catch {
      engine = undefined;
    }
  }
  try {
    const modelMeta = modelMetaFor(df, input.targetColumns, previousModelMeta);
    if (input.engineSql) {
      // Every row is the engine's: it writes the file, and the page only hands it to the library.
      if (!engine) throw new Error("The data engine did not start, so a result it holds cannot be saved.");
      const versionInput = await queryVersionInput(engine, projectId, input.engineSql, input.label, modelMeta);
      const rowCount = versionInput.stats.rowCount ?? 0;
      const columnCount = versionInput.stats.columnCount ?? df.columns.length;
      if (target.kind === "version") {
        const version = await useDatasetStore.getState().addVersion(target.datasetId, versionInput);
        if (inputVersionIds.length > 0) recordLineage(inputVersionIds, version.id, projectId);
        track("flow_saved");
        return { datasetId: target.datasetId, datasetName: useDatasetStore.getState().datasets[target.datasetId]?.name ?? store.datasets[target.datasetId].name, versionId: version.id, versionNumber: version.versionNumber, created: false, bytes: version.stats.totalBytes, rowCount, columnCount };
      }
      const inherits = input.inputs[0] ? store.datasets[input.inputs[0].datasetId]?.mlSchema : undefined;
      const dataset = await store.addDataset({ name: target.name.trim(), kind: "tabular", origin: "preprocessing_output", mlSchema: inherits, initialVersion: versionInput });
      recordLineage(input.inputs.map((i) => i.datasetId), dataset.id, projectId);
      if (inputVersionIds.length > 0) recordLineage(inputVersionIds, dataset.currentVersionId, projectId);
      track("flow_saved");
      return { datasetId: dataset.id, datasetName: dataset.name, versionId: dataset.currentVersionId, versionNumber: 1, created: true, bytes: versionInput.stats.totalBytes, rowCount, columnCount };
    }
    if (target.kind === "version") {
      const version = await publishDataFrameAsVersion({ projectId, datasetId: target.datasetId, df, createdBy: "prepflow", label: input.label, inputVersionIds, engine, modelMeta });
      const dataset = useDatasetStore.getState().datasets[target.datasetId];
      track("flow_saved");
      return { datasetId: target.datasetId, datasetName: dataset?.name ?? store.datasets[target.datasetId].name, versionId: version.id, versionNumber: version.versionNumber, created: false, bytes: version.stats.totalBytes, rowCount: df.rowCount, columnCount: df.columns.length };
    }
    // A new dataset starts with the result as its first version (made before the dataset exists, so it never has an empty one).
    const initialVersion = await buildDataFrameVersionInput({ projectId, df, createdBy: "prepflow", label: input.label, engine, modelMeta });
    const inherits = input.inputs[0] ? store.datasets[input.inputs[0].datasetId]?.mlSchema : undefined;
    const dataset = await store.addDataset({ name: target.name.trim(), kind: "tabular", origin: "preprocessing_output", mlSchema: inherits, initialVersion });
    recordLineage(input.inputs.map((i) => i.datasetId), dataset.id, projectId);
    if (inputVersionIds.length > 0) recordLineage(inputVersionIds, dataset.currentVersionId, projectId);
    track("flow_saved");
    return { datasetId: dataset.id, datasetName: dataset.name, versionId: dataset.currentVersionId, versionNumber: 1, created: true, bytes: initialVersion.stats.totalBytes, rowCount: df.rowCount, columnCount: df.columns.length };
  } finally {
    if (ownsEngine) await engine?.close().catch(() => {});
  }
}
