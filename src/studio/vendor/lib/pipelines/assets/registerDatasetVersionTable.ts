// Extracted from recipeAdapter.ts's private registerVersionTable (P0) — that file's own comment
// named this exact consolidation as a follow-up once a second adapter needed identical logic
// (prepFlowGraphAdapter.ts, P2). Behavior-preserving extraction: resolve a DatasetVersion's
// primary blob-backed asset into an engine-queryable SQL table reference. Still duplicated from
// (not imported from) loadDatasetSource.ts's private, unexported registerBlobAsset, for the same
// reason P0 gave: zero risk to that file's other live callers (TransformWindow,
// compileMultiInputSql.ts).

// In the live app only DataHub.tsx/FormatMatrix.tsx register the file formats, so without this a
// pipeline run after a page reload — before Data Hub's chunk ever loaded — would find an empty
// registry. A run must not depend on which panel happens to have been opened (same reason
// prepFlowGraphAdapter.ts self-imports the transform registry).
import "@/lib/dataHub/formats";
import { getFormat } from "@/lib/dataHub/formats/registry";
import { getBlobByHash } from "@/lib/dataHub/storage/opfs";
import { readableTable, resolveAssetFile } from "@/lib/dataHub/engine/readableTable";
import { useDatasetStore } from "@/lib/dataHub/store/datasetStore";
import type { EngineHandle } from "@/lib/dataHub/engine/types";
import type { DatasetVersion } from "@/lib/dataHub/model/types";
import { isPartitionManifestAsset } from "@/lib/dataHub/partitions/manifest";
import { registerPartitionedAsset } from "@/lib/dataHub/partitions/read";

/** A dataset asset no adapter built so far can source (a live Hugging Face query-in-place asset —
 *  this helper only handles blob-backed primary assets, matching every existing test fixture
 *  pattern in this repo). Thrown rather than silently producing wrong output. */
export class UnsupportedDatasetSourceError extends Error {}

export async function registerDatasetVersionTable(projectId: string, version: DatasetVersion, engine: EngineHandle, name: string): Promise<string> {
  if (!version.primaryAssetPath) {
    throw new Error(`Dataset version "${version.id}" has no primary asset.`);
  }
  const asset = await useDatasetStore.getState().getAsset(version.treeId, version.primaryAssetPath);
  if (!asset) {
    throw new Error(`Dataset version "${version.id}"'s primary asset "${version.primaryAssetPath}" was not found.`);
  }
  // A table kept as partitions: every partition's file is registered and read as one table.
  if (isPartitionManifestAsset(asset)) return registerPartitionedAsset(projectId, asset, engine, name);
  // A dataset read in place (Hugging Face, or a cloud bucket): its files are read where they are, with the key this browser holds for them.
  if (asset.remote) {
    const { registerRemote } = await import("@/lib/dataHub/engine/registerRemote");
    return registerRemote(engine, asset.remote, name);
  }
  const blobRef = asset.parquet ?? asset.blob;
  if (!blobRef) {
    throw new Error(`Dataset version "${version.id}"'s primary asset has no stored blob.`);
  }
  const file = await getBlobByHash(projectId, blobRef.hash);
  if (!file) {
    throw new Error(`Blob "${blobRef.hash}" for dataset version "${version.id}" was not found in storage.`);
  }
  const formatId = asset.parquet ? "parquet" : asset.formatId;
  const duckdbReader = getFormat(formatId)?.duckdbReader;
  if (!duckdbReader) {
    // A table the import parsed itself (a picture archive's manifest, one row per picture; a format the engine cannot read): its saved rows
    // are read the way the Data Hub reads them. Without this every pipeline step refused a dataset of pictures dropped on the Data Hub.
    const stored = await resolveAssetFile(projectId, asset);
    const readable = stored && stored.formatId !== formatId ? await readableTable(stored.file, stored.formatId) : null;
    if (!readable) throw new Error(`Format "${formatId}" has no DuckDB reader.`);
    await engine.registerFile(name, readable.file);
    return readable.reader(name);
  }
  await engine.registerFile(name, file);
  return duckdbReader(name);
}
