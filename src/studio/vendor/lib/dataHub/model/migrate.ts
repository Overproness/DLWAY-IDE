// One-time, per-asset conversion from the old flat/unversioned DataSource shape (nested at
// ProjectAsset.metadata.dataset, or flattened directly onto ProjectAsset.metadata — the two
// branches components/studio/StudioShell.tsx's dataSourceFromAsset has always handled) into the new
// Dataset -> DatasetVersion -> DatasetAsset model (./types.ts).
//
// Pure and O(1) per asset — reads only metadata, never dataset bytes, so migrating a whole
// project's worth of assets is milliseconds regardless of dataset size. Zero byte movement:
// the existing flat OPFS key becomes a "legacy" BlobRef whose hash is a placeholder pointing
// straight back at that key (see isLegacyBlobHash/legacyBlobKeyFromHash) — real content
// hashing and per-project OPFS namespacing is chunk 3's job, not this migration's.

import type { ProjectAsset } from "@/lib/project-store";
import type { DataSource } from "@/lib/dataHub/types";
import type { DatasetSchema } from "@/lib/ml/preprocessing/columnSchema";
import type { Dataset, DatasetVersion, DatasetAsset, BlobRef, ContentHash } from "./types";
import { computeTreeId, splitAssetPath } from "./types";

export const LEGACY_BLOB_HASH_PREFIX = "legacy-";

/** True if this hash is a placeholder standing in for a not-yet-content-hashed OPFS key. */
export function isLegacyBlobHash(hash: ContentHash): boolean {
  return hash.startsWith(LEGACY_BLOB_HASH_PREFIX);
}

/** Recovers the original flat OPFS key from a legacy placeholder hash, or null if this isn't one. */
export function legacyBlobKeyFromHash(hash: ContentHash): string | null {
  return isLegacyBlobHash(hash) ? hash.slice(LEGACY_BLOB_HASH_PREFIX.length) : null;
}

function legacyBlobRef(opfsKey: string, size: number): BlobRef {
  return { hash: `${LEGACY_BLOB_HASH_PREFIX}${opfsKey}`, size };
}

export interface MigratedAsset {
  dataset: Dataset;
  version: DatasetVersion;
  assets: DatasetAsset[];
}

const MIGRATABLE_TYPES = new Set<ProjectAsset["type"]>(["dataSource", "dataset", "predictionDataset"]);

function legacyOriginToDatasetOrigin(
  origin: DataSource["origin"] | undefined,
  assetType: ProjectAsset["type"],
  format: string | undefined,
): Dataset["origin"] {
  // A database-imported table's asset has flat `metadata.format: "database"` (and no nested
  // `metadata.dataset`, so `origin` is always undefined) — importDatabaseTable in DataHub.tsx
  // builds it that way. `DataSource.origin` itself has no "database" member (the live-query
  // shape is carried by sourceKind/queryBacked instead), so this signal is the only reliable
  // one. Nothing consumes Dataset.origin for behavior — it's a library badge / filter /
  // smart-collection dimension — so this is a pure labeling correction.
  if (format === "database") return "database";
  if (origin === "kaggle_import") return "kaggle_import";
  if (origin === "preprocessing_output") return "transform";
  if (assetType === "predictionDataset") return "transform";
  return "data_hub";
}

/**
 * Converts one legacy dataSource/dataset/predictionDataset ProjectAsset into the new
 * Dataset + one initial DatasetVersion + one root DatasetAsset. Returns null for asset types
 * this model doesn't cover, or an asset with no resolvable blob reference at all (nothing to
 * migrate). A caller persists the result — this function never touches IndexedDB or OPFS.
 */
export function migrateLegacyAsset(projectId: string, asset: ProjectAsset): MigratedAsset | null {
  if (!MIGRATABLE_TYPES.has(asset.type)) return null;

  // Every normal DataHub ingest nests the full legacy DataSource at metadata.dataset; a
  // narrower flat-metadata shape (blobKey/rowIndexKey/schema.headers directly on metadata,
  // no nested `dataset`) exists for some cursor/database-backed sources — dataSourceFromAsset
  // in components/studio/StudioShell.tsx has always handled both, and this checks both the same way.
  const legacy = asset.metadata.dataset as Partial<DataSource> | undefined;
  const flatMeta = asset.metadata as Record<string, unknown>;

  const blobKey = legacy?.blobKey ?? (typeof flatMeta.blobKey === "string" ? flatMeta.blobKey : undefined);
  if (!blobKey) return null;

  const size =
    legacy?.size ?? (typeof flatMeta.size === "number" ? flatMeta.size : undefined) ?? 0;
  const format = legacy?.format ?? (typeof flatMeta.format === "string" ? flatMeta.format : undefined);
  const folderPath =
    legacy?.folderPath ?? (typeof flatMeta.folderPath === "string" ? flatMeta.folderPath : undefined);
  const rowIndexKey =
    legacy?.rowIndexKey ?? (typeof flatMeta.rowIndexKey === "string" ? flatMeta.rowIndexKey : undefined);
  const inferredSchema =
    (legacy?.inferredSchema as DatasetSchema | undefined) ??
    undefined;
  const rowCount: number | undefined =
    typeof flatMeta.rowCount === "number"
      ? flatMeta.rowCount
      : legacy?.access === "cursor"
        ? (legacy as { totalRows?: number }).totalRows
        : Array.isArray((legacy as { rows?: unknown[] } | undefined)?.rows)
          ? (legacy as { rows: unknown[] }).rows.length
          : undefined;
  const columnCount: number | undefined =
    typeof flatMeta.columnCount === "number"
      ? flatMeta.columnCount
      : legacy?.headers?.length;
  const modelMeta = legacy?.modelMeta ?? (flatMeta.modelMeta as DataSource["modelMeta"] | undefined);
  const kaggleRef = legacy?.kaggleRef ?? (flatMeta.kaggleRef as DataSource["kaggleRef"] | undefined);
  const databaseRef: DatasetVersion["databaseRef"] =
    format === "database" && typeof flatMeta.connectionId === "string"
      ? {
          connectionId: flatMeta.connectionId,
          engine: typeof flatMeta.dbEngine === "string" ? flatMeta.dbEngine : "database",
          table: typeof flatMeta.dbTable === "string" ? flatMeta.dbTable : asset.name,
          ...(flatMeta.dbTableRef && typeof flatMeta.dbTableRef === "object" ? { tableRef: flatMeta.dbTableRef as NonNullable<DatasetVersion["databaseRef"]>["tableRef"] } : {}),
          ...(flatMeta.dbImportMode === "live" || flatMeta.dbImportMode === "snapshot" ? { mode: flatMeta.dbImportMode } : {}),
          ...(typeof flatMeta.dbRowCountEstimate === "number" ? { rowCountEstimate: flatMeta.dbRowCountEstimate } : {}),
          ...(flatMeta.dbSnapshotTruncated === true ? { snapshotTruncated: true } : {}),
          ...(flatMeta.dbSnapshotConsistency === "key" || flatMeta.dbSnapshotConsistency === "offset" ? { snapshotConsistency: flatMeta.dbSnapshotConsistency } : {}),
        }
      : undefined;
  const diskPath = legacy?.diskPath ?? (typeof flatMeta.diskPath === "string" ? flatMeta.diskPath : undefined);
  const flatSchemaHeaders = (flatMeta.schema as { headers?: unknown } | undefined)?.headers;
  const headers =
    legacy?.headers ??
    (Array.isArray(flatSchemaHeaders)
      ? flatSchemaHeaders.filter((h): h is string => typeof h === "string")
      : undefined);
  // Matches dataSourceFromAsset's exact precedence: the nested legacy object's own `addedAt`
  // (set at original ingest time) wins over the ProjectAsset's `createdAt` — they usually
  // coincide, but a re-imported/overwritten asset's `createdAt` can drift from when the
  // dataset itself was first added, and callers (e.g. the registry's sort-by-addedAt) depend
  // on this being the *original* add time, not the most recent write time.
  const addedAt = legacy?.addedAt || asset.createdAt;

  const path = asset.name;
  const { parentPath, name } = splitAssetPath(path);
  const blob = legacyBlobRef(blobKey, size);
  const treeId = computeTreeId([{ path, blobHash: blob.hash }]);

  const datasetAsset: DatasetAsset = {
    treeId,
    path,
    parentPath,
    name,
    nameLower: name.toLowerCase(),
    kind: "file",
    role: "primary",
    formatId: format ?? "unknown",
    blob,
    rowIndex: rowIndexKey ? legacyBlobRef(rowIndexKey, 0) : undefined,
    headers,
    schema: inferredSchema,
    rowCount,
    addedAt,
  };

  const version: DatasetVersion = {
    id: `dsv_${asset.id}_v1`,
    datasetId: asset.id,
    projectId,
    versionNumber: 1,
    createdAt: addedAt,
    createdBy: "import",
    parentVersionId: null,
    treeId,
    stats: {
      fileCount: 1,
      totalBytes: size,
      rowCount: rowCount ?? null,
      columnCount: columnCount ?? null,
    },
    primaryAssetPath: path,
    schema: inferredSchema,
    modelMeta,
    kaggleRef,
    databaseRef,
    diskPath,
    status: "ready",
  };

  const dataset: Dataset = {
    id: asset.id,
    projectId,
    name: asset.name,
    kind: legacy?.kind ?? "tabular",
    createdAt: addedAt,
    updatedAt: asset.updatedAt,
    currentVersionId: version.id,
    versionCount: 1,
    folderPath,
    origin: legacyOriginToDatasetOrigin(legacy?.origin, asset.type, format),
    sourceAssetVersion: asset.version,
  };

  return { dataset, version, assets: [datasetAsset] };
}
