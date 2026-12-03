// The .dlway bundle — a portable copy of one or more datasets: their versions, file trees, the
// recipes that produced them, cached profiles, schema, structure mapping, and every blob they
// reference. A plain zip, so it can live in a git repo (under LFS when large) or be emailed.
//
//   manifest.json                  format, version, what's inside, every blob's hash and size
//   README.txt                     what this file is, for someone who finds it in a repo
//   datasets/<datasetId>.json      BundleDatasetEntry: dataset, versions, assets, recipes, profiles
//   blobs/<contentHash>            raw bytes, stored uncompressed (Parquet/images already are)
//
// Pure: no IndexedDB, no OPFS. Reading and writing live in exportBundle.ts / importBundle.ts.

import type { ContentHash, Dataset, DatasetAsset, DatasetVersion } from "../model/types";
import { assetTreeEntries, computeTreeId } from "../model/types";
import type { TransformRecipeRecord } from "../transform/recipeStore";
import type { CachedProfile } from "../profile/profileStore";

export const BUNDLE_FORMAT = "dlway-bundle";
export const BUNDLE_FORMAT_VERSION = 1;
export const BUNDLE_EXTENSION = ".dlway";
/** fflate writes classic (non-Zip64) archives, whose offsets and sizes are 32-bit. */
export const BUNDLE_MAX_BYTES = 4 * 1024 * 1024 * 1024 - 64 * 1024 * 1024;

export interface BundleBlobEntry {
  hash: ContentHash;
  size: number;
  contentType?: string;
}

export interface BundleManifest {
  format: typeof BUNDLE_FORMAT;
  formatVersion: number;
  createdAt: number;
  datasets: { id: string; name: string; versionIds: string[] }[];
  blobs: BundleBlobEntry[];
  totalBytes: number;
}

export interface BundleDatasetEntry {
  dataset: Dataset;
  versions: DatasetVersion[];
  /** Every asset of every included version's tree (deduplicated by treeId + path). */
  assets: DatasetAsset[];
  recipes: TransformRecipeRecord[];
  profiles: CachedProfile[];
}

export const BUNDLE_README = `This is a DLWAY dataset bundle (.dlway).

It holds one or more datasets with their versions, recipes, schema and every file they use.
Open DLWAY, go to Data Hub → Add data, and drop this file in to import it.

It is a zip archive: manifest.json lists the contents, datasets/ holds the metadata as JSON, and
blobs/ holds the files, each named by its content hash.
`;

export function datasetEntryPath(datasetId: string): string {
  return `datasets/${datasetId}.json`;
}

export function blobPath(hash: ContentHash): string {
  return `blobs/${hash}`;
}

/** Content hashes this app computes itself and can re-verify on import. Legacy-adopted blobs
 *  ("legacy-…") have no recomputable hash; they're imported under a fresh one. */
export function isVerifiableHash(hash: string): boolean {
  return hash.startsWith("sha256-") || hash.startsWith("mrkl-");
}

/** Every blob an asset needs: its bytes, Parquet sidecar and row index. */
export function assetBlobRefs(asset: DatasetAsset): { hash: ContentHash; size: number; contentType?: string }[] {
  return [asset.blob, asset.parquet, asset.rowIndex, asset.parsedTable].filter((b): b is NonNullable<typeof b> => !!b);
}

/** Strips what's specific to this browser: cloud-drive account ids and names, database connection ids (credentials never leave the
 *  server anyway), the on-disk mirror path, trash and archive state, and pins or current-version
 *  pointers to versions that aren't in the bundle. */
export function sanitizeDatasetEntry(entry: BundleDatasetEntry): BundleDatasetEntry {
  const included = new Set(entry.versions.map((v) => v.id));
  const newest = [...entry.versions].sort((a, b) => b.versionNumber - a.versionNumber)[0];
  const dataset: Dataset = {
    ...entry.dataset,
    deletedAt: undefined,
    archivedAt: undefined,
    archive: undefined,
    currentVersionId: included.has(entry.dataset.currentVersionId) ? entry.dataset.currentVersionId : (newest?.id ?? entry.dataset.currentVersionId),
    pinnedVersionId: entry.dataset.pinnedVersionId && included.has(entry.dataset.pinnedVersionId) ? entry.dataset.pinnedVersionId : undefined,
  };
  const versions = entry.versions.map((v) => ({
    ...v,
    diskPath: undefined,
    parentVersionId: v.parentVersionId && included.has(v.parentVersionId) ? v.parentVersionId : null,
    databaseRef: v.databaseRef ? { ...v.databaseRef, connectionId: "" } : undefined,
    // which account of this browser read the files is not part of the bundle (and neither is its name); the file ids stay, which grant nothing without access
    driveRef: v.driveRef ? { ...v.driveRef, accountId: "", accountLabel: "" } : undefined,
  }));
  return { ...entry, dataset, versions };
}

export function validateManifest(raw: unknown): BundleManifest {
  const m = raw as Partial<BundleManifest> | null;
  if (!m || m.format !== BUNDLE_FORMAT) throw new Error("This file isn't a DLWAY bundle.");
  if (typeof m.formatVersion !== "number" || m.formatVersion > BUNDLE_FORMAT_VERSION) {
    throw new Error("This bundle was made by a newer version of DLWAY. Update DLWAY, then import it again.");
  }
  if (!Array.isArray(m.datasets) || !Array.isArray(m.blobs)) throw new Error("This bundle's manifest is damaged.");
  return m as BundleManifest;
}

export interface RemapOptions {
  /** Fresh ids for a copy; identity for a restore of the same dataset. */
  newId: (kind: "dataset" | "version" | "recipe", oldId: string) => string;
  /** Imported blobs' hash as stored in this browser (differs only for legacy hashes). */
  hashMap: Map<ContentHash, ContentHash>;
  projectId: string;
}

/** Rewrites every id, cross-reference, blob hash and tree id for the importing project. */
export function remapDatasetEntry(entry: BundleDatasetEntry, opts: RemapOptions): BundleDatasetEntry {
  const datasetId = opts.newId("dataset", entry.dataset.id);
  const versionIds = new Map(entry.versions.map((v) => [v.id, opts.newId("version", v.id)]));
  const recipeIds = new Map(entry.recipes.map((r) => [r.id, opts.newId("recipe", r.id)]));
  const hash = (h: ContentHash) => opts.hashMap.get(h) ?? h;
  const blobRef = <T extends { hash: ContentHash } | undefined | null>(b: T): T => (b ? { ...b, hash: hash(b.hash) } : b);

  // Hashes can change, so tree ids (derived from paths + hashes) are recomputed per old tree.
  const assetsByTree = new Map<string, DatasetAsset[]>();
  for (const a of entry.assets) assetsByTree.set(a.treeId, [...(assetsByTree.get(a.treeId) ?? []), a]);
  const treeIds = new Map<string, string>();
  const assets: DatasetAsset[] = [];
  for (const [oldTreeId, list] of assetsByTree) {
    const rehashed = list.map((a) => ({ ...a, blob: blobRef(a.blob), parquet: blobRef(a.parquet), rowIndex: blobRef(a.rowIndex), parsedTable: blobRef(a.parsedTable) }));
    const treeId = computeTreeId(assetTreeEntries(rehashed));
    treeIds.set(oldTreeId, treeId);
    for (const a of rehashed) assets.push({ ...a, treeId });
  }

  const versions = entry.versions.map((v) => ({
    ...v,
    id: versionIds.get(v.id)!,
    datasetId,
    projectId: opts.projectId,
    treeId: treeIds.get(v.treeId) ?? computeTreeId([]),
    parentVersionId: v.parentVersionId ? (versionIds.get(v.parentVersionId) ?? null) : null,
    recipeRef: v.recipeRef ? { ...v.recipeRef, assetId: recipeIds.get(v.recipeRef.assetId) ?? v.recipeRef.assetId } : undefined,
    hfRef: v.hfRef ? { ...v.hfRef, files: v.hfRef.files.map((f) => ({ ...f, hash: f.hash ? hash(f.hash) : undefined })) } : undefined,
    bucketRef: v.bucketRef ? { ...v.bucketRef, objects: v.bucketRef.objects.map((o) => ({ ...o, hash: o.hash ? hash(o.hash) : undefined })) } : undefined,
    driveRef: v.driveRef ? { ...v.driveRef, items: v.driveRef.items.map((i) => ({ ...i, hash: i.hash ? hash(i.hash) : undefined })) } : undefined,
  }));

  const dataset: Dataset = {
    ...entry.dataset,
    id: datasetId,
    projectId: opts.projectId,
    currentVersionId: versionIds.get(entry.dataset.currentVersionId) ?? versions[versions.length - 1]?.id ?? entry.dataset.currentVersionId,
    pinnedVersionId: entry.dataset.pinnedVersionId ? versionIds.get(entry.dataset.pinnedVersionId) : undefined,
    versionCount: Math.max(entry.dataset.versionCount, ...versions.map((v) => v.versionNumber)),
  };

  const recipes = entry.recipes.map((r) => ({
    ...r,
    id: recipeIds.get(r.id)!,
    projectId: opts.projectId,
    datasetId,
    baseVersionId: versionIds.get(r.baseVersionId) ?? r.baseVersionId,
  }));

  const profiles = entry.profiles.filter((p) => versionIds.has(p.versionId)).map((p) => ({ ...p, versionId: versionIds.get(p.versionId)! }));

  return { dataset, versions, assets, recipes, profiles };
}
