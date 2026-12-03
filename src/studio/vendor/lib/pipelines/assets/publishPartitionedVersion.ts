// Publishes a table kept as PARTITIONS (lib/dataHub/partitions/manifest.ts) as the next version of a dataset: a manifest naming one Parquet file per partition. The partition
// files themselves are already stored (the caller wrote them, by content hash); a partition the table didn't change is the very same blob as in the last version, so publishing
// is the manifest plus tree rows, however big the table is.
//
// Like the other publishers, a step commits once per run: a second attempt hands back the version the first one wrote.

import "@/lib/dataHub/formats";
import { profileTableSql } from "@/lib/dataHub/engine/profile";
import type { EngineHandle } from "@/lib/dataHub/engine/types";
import type { DatasetVersion } from "@/lib/dataHub/model/types";
import { manifestBytes, manifestRowCount, partitionedAssets, serializeManifest, type PartitionManifest } from "@/lib/dataHub/partitions/manifest";
import { dropPartitions, registerPartitionsDetailed } from "@/lib/dataHub/partitions/read";
import { putCachedProfile } from "@/lib/dataHub/profile/profileStore";
import { putBlob } from "@/lib/dataHub/storage/opfs";
import { useDatasetStore } from "@/lib/dataHub/store/datasetStore";
import { recordLineage } from "@/lib/project-store";
import { stampPipelineCommit, type PipelineCommit } from "./commitProvenance";
import { ensureDatasetStoreLoaded } from "./ensureDatasetStoreLoaded";
import { versionAlreadyCommitted } from "./publishQueryAsVersion";

export interface PublishPartitionedInput {
  projectId: string;
  /** The OUTPUT dataset (see outputDataset.ts); the new version's parent is its previous version. */
  datasetId: string;
  manifest: PartitionManifest;
  createdBy: DatasetVersion["createdBy"];
  label?: string;
  inputVersionIds?: string[];
  commit?: PipelineCommit;
  /** Given, a profile of the table is kept with the version so Data Hub opens it without computing one (best effort). */
  engine?: EngineHandle;
}

export async function publishPartitionedVersion(input: PublishPartitionedInput): Promise<DatasetVersion> {
  const { projectId, manifest } = input;
  if (manifest.partitions.length === 0) throw new Error("A partitioned table needs at least one partition.");

  if (input.commit) {
    const already = await versionAlreadyCommitted(projectId, input.datasetId, input.commit);
    if (already) return already;
  }

  const stored = await putBlob(projectId, new File([serializeManifest(manifest)], "manifest.json", { type: "application/json" }));
  const assets = partitionedAssets(manifest, stored);
  const rowCount = manifestRowCount(manifest);

  await ensureDatasetStoreLoaded(projectId);
  const version = await useDatasetStore.getState().addVersion(input.datasetId, {
    createdBy: input.createdBy,
    assets,
    primaryAssetPath: assets[0].path,
    stats: { fileCount: assets.length, totalBytes: manifestBytes(manifest) + stored.size, rowCount, columnCount: manifest.columns.length },
    label: input.label,
  });
  if (input.inputVersionIds?.length) recordLineage(input.inputVersionIds, version.id, projectId);
  if (input.commit) stampPipelineCommit(projectId, version.id, input.commit);

  // Best effort: the engine reads every partition as one table for the profile. Failing to is not failing to publish; a later reader computes it on demand.
  if (input.engine) {
    const name = `profile-${version.id}`;
    let names: string[] = [];
    try {
      const registered = await registerPartitionsDetailed(projectId, manifest, input.engine, name);
      names = registered.names;
      const probe = await input.engine.query(`SELECT * FROM ${registered.sql} LIMIT 0`);
      await putCachedProfile(version.id, assets[0].path, await profileTableSql(input.engine, registered.sql, probe.columns));
    } catch {
      /* a later reader computes the profile on demand */
    } finally {
      await dropPartitions(input.engine, name, names.length);
    }
  }
  return version;
}
