"use client";

// Import: reads a .dlway bundle through its zip central directory, stores every blob in OPFS
// (verifying each content hash as it's written), and only then writes dataset records. If anything
// fails before that point, the blobs this import stored are released and swept, so a half-imported
// bundle never shows up in the library.
//
// "copy" gives every dataset, version and recipe fresh ids — importing the same bundle twice makes
// two independent copies. "restore" keeps the ids (bringing an archived dataset back in place).

import { useDatasetStore } from "../store/datasetStore";
import { gcProject, putBlob, releaseBlob } from "../storage/opfs";
import { putImportedRecipe } from "../transform/recipeStore";
import { putCachedProfile } from "../profile/profileStore";
import { recordLineage } from "@/lib/project-store";
import type { ContentHash } from "../model/types";
import {
  blobPath,
  datasetEntryPath,
  isVerifiableHash,
  remapDatasetEntry,
  validateManifest,
  type BundleDatasetEntry,
  type BundleManifest,
} from "./format";
import { entryBlob, entryText, readZipDirectory, type ZipEntry } from "./zip";

export interface ImportBundleOptions {
  mode: "copy" | "restore";
  signal?: AbortSignal;
  onProgress?: (bytesDone: number, bytesTotal: number) => void;
}

export interface ImportBundleResult {
  datasetIds: string[];
  names: string[];
  bytes: number;
  /** Bundle's dataset id -> the id it has in this project (the same ids when restoring). */
  datasetIdMap: Record<string, string>;
  /** Bundle's version id -> the id it has in this project. */
  versionIdMap: Record<string, string>;
}

export interface BundleContents {
  manifest: BundleManifest;
  entries: BundleDatasetEntry[];
}

function newId(prefix: string): string {
  const rand = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return `${prefix}_${rand}`;
}

/** Reads and validates the manifest and dataset metadata without touching storage. */
export async function readBundle(file: Blob): Promise<BundleContents & { byName: Map<string, ZipEntry> }> {
  const byName = new Map((await readZipDirectory(file)).map((e) => [e.name, e]));
  const manifestEntry = byName.get("manifest.json");
  if (!manifestEntry) throw new Error("This file isn't a DLWAY bundle (it has no manifest).");
  let manifest: BundleManifest;
  try {
    manifest = validateManifest(JSON.parse(await entryText(file, manifestEntry)));
  } catch (err) {
    throw err instanceof SyntaxError ? new Error("This bundle's manifest is damaged.") : err;
  }
  const entries: BundleDatasetEntry[] = [];
  for (const d of manifest.datasets) {
    const entry = byName.get(datasetEntryPath(d.id));
    if (!entry) throw new Error(`The bundle lists ${d.name} but doesn't contain its metadata.`);
    entries.push(JSON.parse(await entryText(file, entry)) as BundleDatasetEntry);
  }
  for (const blob of manifest.blobs) {
    if (!byName.has(blobPath(blob.hash))) throw new Error("The bundle is missing a file its datasets need. It may have been cut short while copying.");
  }
  return { manifest, entries, byName };
}

export async function importBundle(projectId: string, file: Blob, opts: ImportBundleOptions): Promise<ImportBundleResult> {
  const { manifest, entries, byName } = await readBundle(file);
  const hashMap = new Map<ContentHash, ContentHash>();
  const stored: ContentHash[] = [];
  let done = 0;

  try {
    for (const blob of manifest.blobs) {
      opts.signal?.throwIfAborted();
      const data = await entryBlob(file, byName.get(blobPath(blob.hash))!);
      const base = done;
      const result = await putBlob(projectId, data, { signal: opts.signal, onProgress: (b) => opts.onProgress?.(base + b, manifest.totalBytes) });
      stored.push(result.hash);
      if (isVerifiableHash(blob.hash) && result.hash !== blob.hash) {
        throw new Error("A file in this bundle is damaged: its contents don't match its checksum. Nothing was imported.");
      }
      hashMap.set(blob.hash, result.hash);
      done += result.size;
    }
  } catch (err) {
    for (const hash of stored) await releaseBlob(projectId, hash).catch(() => {});
    await gcProject(projectId).catch(() => {});
    throw err;
  }

  const store = useDatasetStore.getState();
  const existingNames = new Set(Object.values(store.datasets).map((d) => d.name));
  const datasetIds: string[] = [];
  const names: string[] = [];
  const datasetIdMap: Record<string, string> = {};
  const versionIdMap: Record<string, string> = {};
  for (const raw of entries) {
    const entry = remapDatasetEntry(raw, {
      projectId,
      hashMap,
      newId: (kind, oldId) => {
        const id = opts.mode === "restore" ? oldId : newId(kind === "version" ? "dsv" : kind);
        if (kind === "dataset") datasetIdMap[oldId] = id;
        else if (kind === "version") versionIdMap[oldId] = id;
        return id;
      },
    });
    if (opts.mode === "copy" && existingNames.has(entry.dataset.name)) entry.dataset.name = `${entry.dataset.name} (imported)`;
    if (opts.mode === "copy") entry.dataset = { ...entry.dataset, createdAt: Date.now(), updatedAt: Date.now() };

    for (const recipe of entry.recipes) await putImportedRecipe(recipe);
    await store.importDatasetRecords(entry);
    for (const recipe of entry.recipes) recordLineage([recipe.baseVersionId], recipe.id, projectId);
    for (const profile of entry.profiles) await putCachedProfile(profile.versionId, profile.assetPath, profile.profiles, { analysis: profile.analysis, preview: profile.preview }).catch(() => {});

    datasetIds.push(entry.dataset.id);
    names.push(entry.dataset.name);
  }
  return { datasetIds, names, bytes: done, datasetIdMap, versionIdMap };
}

export function isBundleFile(file: { name: string }): boolean {
  return file.name.toLowerCase().endsWith(".dlway");
}
