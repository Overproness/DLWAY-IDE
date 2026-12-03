// Export bundles: files a pipeline step generated for use OUTSIDE DLWAY (a fine-tuning script and the
// dataset it reads, say), kept in the content-addressed blob store and listed as one `exportBundle`
// asset. They are visibly an export — DLWAY never runs them — so they stay separate from models,
// which a pipeline can use directly.

import { putBlob } from "@/lib/dataHub/storage/opfs";
import type { ProjectAsset } from "@/lib/project-store";
import { readPackageFile, zipEntries, type PackageFileEntry } from "./deploymentPackages";

export interface ExportBundleFile {
  name: string;
  hash: string;
  size: number;
  contentType: string;
}

export function isExportBundleAsset(asset: ProjectAsset): boolean {
  return asset.type === "exportBundle" && Array.isArray(asset.metadata?.files);
}

export interface ExportBundle {
  asset: ProjectAsset;
  name: string;
  /** What kind of export this is, e.g. "fineTuneScript". */
  kind: string;
  files: ExportBundleFile[];
  totalBytes: number;
  note?: string;
}

export function describeBundle(asset: ProjectAsset): ExportBundle | null {
  if (!isExportBundleAsset(asset)) return null;
  const files = asset.metadata.files as ExportBundleFile[];
  return {
    asset,
    name: asset.name,
    kind: typeof asset.metadata.kind === "string" ? asset.metadata.kind : "export",
    files,
    totalBytes: files.reduce((sum, f) => sum + f.size, 0),
    note: typeof asset.metadata.note === "string" ? asset.metadata.note : undefined,
  };
}

/** Stores each text file as a blob and returns the entries to record on the bundle asset. */
export async function storeBundleFiles(projectId: string, files: { name: string; text: string; contentType: string }[]): Promise<ExportBundleFile[]> {
  const stored: ExportBundleFile[] = [];
  for (const file of files) {
    const blob = await putBlob(projectId, new Blob([file.text], { type: file.contentType }));
    stored.push({ name: file.name, hash: blob.hash, size: blob.size, contentType: file.contentType });
  }
  return stored;
}

export async function readBundleFile(projectId: string, entry: ExportBundleFile): Promise<File | null> {
  return readPackageFile(projectId, entry as PackageFileEntry);
}

/** The whole bundle as one .zip, or null when any file is missing from browser storage. */
export async function buildBundleZip(projectId: string, bundle: ExportBundle): Promise<Blob | null> {
  return zipEntries(projectId, bundle.files as PackageFileEntry[]);
}
