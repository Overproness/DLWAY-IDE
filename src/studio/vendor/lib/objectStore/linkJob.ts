// "Query in place" for Parquet files in a bucket (W6): nothing is copied. The dataset gets one remote asset that lists the files by their plain addresses, keys and ETags; the data engine
// reads only the byte ranges a query needs, with the key this browser holds for the connection (lib/dataHub/engine/registerRemote.ts). A folder of Hive partitions (year=2025/…) is read
// as one table with its partition columns.

import type { JobContext } from "@/lib/jobs/types";
import type { BucketObjectRef, BucketRef, DatasetAsset, RemoteParquetRef } from "@/lib/dataHub/model/types";
import { useDatasetStore } from "@/lib/dataHub/store/datasetStore";
import { azureUrl } from "./azureClient";
import { requestForConnection } from "./connections";
import { gcsMediaUrl } from "./gcsClient";
import type { BucketImportJobInput } from "./importJob";
import { pathWithin } from "./importJob";
import { objectUrl } from "./s3Client";
import { sha256Hex } from "./sigv4";
import { isArchived, type ObjectStoreConnection } from "./types";

/** Whether every picked file can be read in place: Parquet, and not archived. */
export function canQueryInPlace(objects: { key: string; storageClass?: string }[]): boolean {
  return objects.length > 0 && objects.every((o) => /\.parquet$/i.test(o.key) && !isArchived(o));
}

/** A file's plain address: no key, no signature. The key is added when it is read. */
export function plainUrl(connection: ObjectStoreConnection, key: string): string {
  if (connection.provider === "azure") return azureUrl(connection, key);
  if (connection.provider === "gcs") return gcsMediaUrl(connection, key);
  return objectUrl(connection, key);
}

export interface LinkDeps {
  /** Counts the rows of the linked table (the engine reads the files' footers only); null when it cannot. */
  countRows?: (remote: RemoteParquetRef) => Promise<number | null>;
  fetchImpl?: typeof fetch;
}

/** Makes the dataset that reads the picked Parquet files where they are. */
export async function runBucketLink(ctx: JobContext, input: BucketImportJobInput, deps: LinkDeps = {}): Promise<{ datasetId: string }> {
  if (!canQueryInPlace(input.objects)) throw new Error("Only Parquet files can be queried in place. Download the others.");
  const request = await requestForConnection(input.connectionId, { signal: ctx.signal, fetchImpl: deps.fetchImpl });
  const { connection } = request;
  ctx.report({ unit: "steps", done: 0, total: 1, stage: "Linking to the bucket…" });

  const prefix = input.prefix && !input.prefix.endsWith("/") ? `${input.prefix}/` : input.prefix;
  const sorted = [...input.objects].sort((a, b) => a.key.localeCompare(b.key));
  const remote: RemoteParquetRef = {
    provider: connection.provider,
    key: `${connection.provider}:${connection.id}/${connection.bucket}/${prefix}#${(await sha256Hex(sorted.map((o) => `${o.key}\u0000${o.etag ?? ""}`).join("\n"))).slice(0, 16)}`,
    files: sorted.map((o) => ({ url: plainUrl(connection, o.key), size: o.size, objectKey: o.key, etag: o.etag, path: pathWithin(o.key, prefix) })),
    requiresToken: !connection.anonymous,
    connectionId: connection.id,
  };
  const rows = deps.countRows ? await deps.countRows(remote).catch(() => null) : null;
  const totalBytes = sorted.reduce((s, o) => s + o.size, 0);
  const path = `${input.datasetName.replace(/[\\/]/g, "-")}.parquet`;
  const asset: DatasetAsset = {
    treeId: "",
    path,
    parentPath: "",
    name: path,
    nameLower: path.toLowerCase(),
    kind: "file",
    role: "primary",
    formatId: "parquet",
    blob: null,
    remote,
    rowCount: rows ?? undefined,
    addedAt: Date.now(),
  };
  const store = useDatasetStore.getState();
  const dataset = await store.addDataset({
    name: input.datasetName,
    kind: "tabular",
    origin: "data_hub",
    initialVersion: { createdBy: "import", assets: [asset], primaryAssetPath: path, stats: { fileCount: sorted.length, totalBytes, rowCount: rows, columnCount: null }, label: `linked to ${connection.bucket}` },
  });
  const objects: BucketObjectRef[] = sorted.map((o) => ({ key: o.key, size: o.size, etag: o.etag, lastModified: o.lastModified, path: pathWithin(o.key, prefix) }));
  const bucketRef: BucketRef = {
    provider: connection.provider,
    connectionId: connection.id,
    connectionName: connection.name,
    ...(connection.endpoint ? { endpoint: connection.endpoint } : {}),
    region: connection.region,
    bucket: connection.bucket,
    prefix,
    ...(input.folders?.length ? { folders: input.folders } : {}),
    mode: "live",
    objects,
    importedAt: Date.now(),
  };
  await store.setDatasetBucketOrigin(dataset.id, bucketRef);
  ctx.report({ unit: "steps", done: 1, total: 1, stage: "Linked" });
  ctx.log("info", `Linked ${sorted.length.toLocaleString()} Parquet file${sorted.length === 1 ? "" : "s"} in ${connection.bucket}; nothing was copied.`);
  return { datasetId: dataset.id };
}
