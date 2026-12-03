"use client";

// Export: gathers each selected dataset's chosen versions with everything they reference, then
// streams manifest, metadata and blobs into a .dlway zip. Blobs are read lazily from OPFS, so the
// bundle can be far larger than memory when written to a file picked with the File System Access
// API. Where that API isn't available the bundle is assembled in memory and downloaded.

import { useDatasetStore } from "../store/datasetStore";
import { getBlobByHash } from "../storage/opfs";
import { getRecipe, type TransformRecipeRecord } from "../transform/recipeStore";
import { getCachedProfile, type CachedProfile } from "../profile/profileStore";
import type { DatasetAsset, DatasetVersion } from "../model/types";
import {
  BUNDLE_FORMAT,
  BUNDLE_FORMAT_VERSION,
  BUNDLE_MAX_BYTES,
  BUNDLE_README,
  assetBlobRefs,
  blobPath,
  datasetEntryPath,
  sanitizeDatasetEntry,
  type BundleBlobEntry,
  type BundleDatasetEntry,
  type BundleManifest,
} from "./format";
import { ZipWriter, type ZipSink } from "./zip";

export interface ExportSelection {
  datasetId: string;
  versionIds: string[];
}

export interface ExportPlan {
  entries: BundleDatasetEntry[];
  blobs: BundleBlobEntry[];
  /** Blob bytes (the bundle adds a little metadata on top). */
  totalBytes: number;
}

export interface ExportableVersion {
  version: DatasetVersion;
  /** Bytes of blobs this version's tree references. Versions often share blobs, so a selection's
   *  total is computed from the union, not the sum. */
  bytes: number;
  blobs: { hash: string; size: number }[];
}

async function treeAssets(treeId: string, cache: Map<string, DatasetAsset[]>): Promise<DatasetAsset[]> {
  const hit = cache.get(treeId);
  if (hit) return hit;
  const assets = await useDatasetStore.getState().listAllAssets(treeId);
  cache.set(treeId, assets);
  return assets;
}

/** Every version of a dataset with its blob footprint, newest first — for the version picker. */
export async function listExportableVersions(datasetId: string): Promise<ExportableVersion[]> {
  const history = await useDatasetStore.getState().loadVersionHistory(datasetId);
  const cache = new Map<string, DatasetAsset[]>();
  const out: ExportableVersion[] = [];
  for (const version of history) {
    const blobs = new Map<string, number>();
    for (const asset of await treeAssets(version.treeId, cache)) for (const ref of assetBlobRefs(asset)) blobs.set(ref.hash, ref.size);
    out.push({ version, bytes: [...blobs.values()].reduce((s, n) => s + n, 0), blobs: [...blobs].map(([hash, size]) => ({ hash, size })) });
  }
  return out;
}

export async function planExport(selections: ExportSelection[]): Promise<ExportPlan> {
  const store = useDatasetStore.getState();
  const blobs = new Map<string, BundleBlobEntry>();
  const entries: BundleDatasetEntry[] = [];
  const cache = new Map<string, DatasetAsset[]>();

  for (const selection of selections) {
    const dataset = store.datasets[selection.datasetId];
    if (!dataset) throw new Error("A selected dataset no longer exists.");
    if (dataset.archive) throw new Error(`${dataset.name} is archived to disk. Restore it before exporting.`);
    const wanted = new Set(selection.versionIds);
    const versions = (await store.loadVersionHistory(dataset.id)).filter((v) => wanted.has(v.id));
    if (versions.length === 0) throw new Error(`Pick at least one version of ${dataset.name}.`);

    const assets: DatasetAsset[] = [];
    const seenTrees = new Set<string>();
    const recipes: TransformRecipeRecord[] = [];
    const profiles: CachedProfile[] = [];
    for (const version of versions) {
      if (!seenTrees.has(version.treeId)) {
        seenTrees.add(version.treeId);
        for (const asset of await treeAssets(version.treeId, cache)) {
          assets.push(asset);
          for (const ref of assetBlobRefs(asset)) blobs.set(ref.hash, { hash: ref.hash, size: ref.size, contentType: ref.contentType });
        }
      }
      if (version.recipeRef && !recipes.some((r) => r.id === version.recipeRef!.assetId)) {
        const recipe = await getRecipe(version.recipeRef.assetId);
        if (recipe) recipes.push(recipe);
      }
      if (version.primaryAssetPath) {
        const profile = await getCachedProfile(version.id, version.primaryAssetPath);
        if (profile) profiles.push(profile);
      }
    }
    entries.push(sanitizeDatasetEntry({ dataset, versions, assets, recipes, profiles }));
  }

  const blobList = [...blobs.values()];
  const totalBytes = blobList.reduce((s, b) => s + b.size, 0);
  if (totalBytes > BUNDLE_MAX_BYTES) throw new Error("This selection is larger than 4 GB, the most one bundle can hold. Export fewer datasets or versions.");
  return { entries, blobs: blobList, totalBytes };
}

/** What a bundle can carry beyond datasets — a pipeline package adds its pipeline, models and workflows. A plain .dlway
 *  importer ignores entries and manifest fields it doesn't know. */
export interface BundleExtras {
  entries?: (writer: ZipWriter) => Promise<void>;
  manifest?: Record<string, unknown>;
  readme?: string;
}

export async function writeBundle(
  projectId: string,
  plan: ExportPlan,
  sink: ZipSink,
  opts: { signal?: AbortSignal; onProgress?: (bytesDone: number, bytesTotal: number) => void; extras?: BundleExtras } = {},
): Promise<number> {
  const writer = new ZipWriter(sink);
  const encoder = new TextEncoder();
  const manifest: BundleManifest & Record<string, unknown> = {
    ...opts.extras?.manifest,
    format: BUNDLE_FORMAT,
    formatVersion: BUNDLE_FORMAT_VERSION,
    createdAt: Date.now(),
    datasets: plan.entries.map((e) => ({ id: e.dataset.id, name: e.dataset.name, versionIds: e.versions.map((v) => v.id) })),
    blobs: plan.blobs,
    totalBytes: plan.totalBytes,
  };
  await writer.addBytes("manifest.json", encoder.encode(JSON.stringify(manifest, null, 2)));
  await writer.addBytes("README.txt", encoder.encode(opts.extras?.readme ?? BUNDLE_README));
  for (const entry of plan.entries) await writer.addBytes(datasetEntryPath(entry.dataset.id), encoder.encode(JSON.stringify(entry)));

  let done = 0;
  for (const blob of plan.blobs) {
    opts.signal?.throwIfAborted();
    const file = await getBlobByHash(projectId, blob.hash);
    if (!file) throw new Error("A file these datasets use is missing from browser storage, so the bundle would be incomplete. Re-import that dataset, then export again.");
    const base = done;
    const written = await writer.addStream(blobPath(blob.hash), file.stream(), { signal: opts.signal, onBytes: (b) => opts.onProgress?.(base + b, plan.totalBytes) });
    done += written;
  }
  await opts.extras?.entries?.(writer);
  await writer.finish();
  return writer.bytesWritten;
}

// ── Where the bundle goes ────────────────────────────────────────────────────────────────────────

export type BundleTarget = { kind: "file"; handle: FileSystemFileHandle } | { kind: "download"; name: string } | { kind: "directory"; dir: FileSystemDirectoryHandle; name: string };

type SavePickerWindow = Window & {
  showSaveFilePicker?: (opts: { suggestedName?: string; types?: { description: string; accept: Record<string, string[]> }[] }) => Promise<FileSystemFileHandle>;
};

export function canPickSaveFile(): boolean {
  return typeof window !== "undefined" && typeof (window as SavePickerWindow).showSaveFilePicker === "function";
}

/** Must run inside the click handler: browsers only open pickers during a user gesture. Returns
 *  null when the user cancels the picker. */
export async function chooseBundleTarget(suggestedName: string, kind: { description: string; extension: string } = { description: "DLWAY bundle", extension: ".dlway" }): Promise<BundleTarget | null> {
  const w = window as SavePickerWindow;
  if (!w.showSaveFilePicker) return { kind: "download", name: suggestedName };
  try {
    const handle = await w.showSaveFilePicker({ suggestedName, types: [{ description: kind.description, accept: { "application/zip": [kind.extension] } }] });
    return { kind: "file", handle };
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") return null;
    throw err;
  }
}

export function bundleFileName(names: string[]): string {
  const base = names.length === 1 ? names[0] : `${names.length}-datasets`;
  const safe = base.replace(/[^\w.-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80) || "datasets";
  return `${safe}.dlway`;
}

/** Writes the bundle to its target and returns the bytes written. */
export async function exportToTarget(
  projectId: string,
  plan: ExportPlan,
  target: BundleTarget,
  opts: { signal?: AbortSignal; onProgress?: (bytesDone: number, bytesTotal: number) => void; extras?: BundleExtras } = {},
): Promise<number> {
  return writeToTarget(target, (sink) => writeBundle(projectId, plan, sink, opts));
}

/** Runs `write` against a target (a picked file, a folder, or an in-memory download) and returns the bytes it wrote. */
export async function writeToTarget(target: BundleTarget, write: (sink: ZipSink) => Promise<number>): Promise<number> {
  if (target.kind === "download") {
    const chunks: Uint8Array[] = [];
    const bytes = await write(async (c) => void chunks.push(c.slice()));
    const url = URL.createObjectURL(new Blob(chunks as BlobPart[], { type: "application/zip" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = target.name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    return bytes;
  }
  const handle = target.kind === "file" ? target.handle : await target.dir.getFileHandle(target.name, { create: true });
  // FileSystemWritableFileStream is a WritableStream; a writer respects its backpressure.
  const writer = (await handle.createWritable()).getWriter();
  try {
    const bytes = await write((c) => writer.write(c));
    await writer.close();
    return bytes;
  } catch (err) {
    await writer.abort().catch(() => {});
    throw err;
  }
}
