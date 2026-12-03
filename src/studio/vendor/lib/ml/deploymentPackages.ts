// Deployment packages built by a pipeline: what is stored, how to list them, and how to hand the
// files back to the user. A package is a `deploymentConfig` asset (metadata.source === "pipeline")
// whose files live in the content-addressed blob store; its `packageHash` is the hash of its
// manifest, so an identical rebuild is recognisable. A package is a ready-to-use file set — never a
// running endpoint.

import { getBlobByHash } from "@/lib/dataHub/storage/opfs";
import { getProjectAssets, type ProjectAsset } from "@/lib/project-store";
import type { ModelHeadInfo } from "./modelArtifact";
import type { SmokeCheckResult } from "./packageSmokeCheck";

export type PackageTarget = "browserDemo" | "modelFile";

export interface PackageFileEntry {
  name: string;
  /** What the file is: one of the package targets, or the manifest itself. */
  role: PackageTarget | "manifest";
  hash: string;
  size: number;
  contentType: string;
}

/** The manifest.json shipped inside the package. Deliberately free of timestamps and run ids, so
 *  the same model built the same way always has the same hash. */
export interface PackageManifest {
  formatVersion: 1;
  kind: "dlway-deployment-package";
  name: string;
  readiness: "ready-to-use";
  note: string;
  model: {
    name: string;
    hash: string;
    modality: { input: string; output: string };
    featureNames?: string[];
    classNames?: string[];
    /** For a model with several outputs: each one's target, task and classes, in output order. */
    heads?: ModelHeadInfo[];
  };
  files: Omit<PackageFileEntry, "role">[];
  gate?: { approved: true; summary: string };
  smokeCheck: SmokeCheckResult;
  /** For a package with a browser demo: the deployment bundle the page was made from (lib/deploy/), by its hash. */
  page?: { kind: "dlway-web-app"; bundleHash: string; runtimeVersion: string; sampleInputs: number };
}

export const PACKAGE_NOTE = "A generated package, ready to use. It is not a running endpoint, host or open the files yourself.";

export interface PipelinePackage {
  asset: ProjectAsset;
  name: string;
  /** The name the package's files are called (without the " — package" suffix the asset carries). */
  packageName: string;
  targets: PackageTarget[];
  files: PackageFileEntry[];
  packageHash: string;
  modelAssetId?: string;
  modelName?: string;
  smokeCheck?: SmokeCheckResult;
  gateSummary?: string;
  generatedAt?: number;
  totalBytes: number;
}

/** The package hash without its "sha256-" prefix, shortened for display. */
export function shortPackageHash(packageHash: string): string {
  return packageHash.replace(/^sha256-/, "").slice(0, 10);
}

export function isPipelinePackageAsset(asset: ProjectAsset): boolean {
  return asset.type === "deploymentConfig" && asset.metadata?.source === "pipeline" && typeof asset.metadata?.packageHash === "string" && Array.isArray(asset.metadata?.files);
}

export function describePackage(asset: ProjectAsset): PipelinePackage | null {
  if (!isPipelinePackageAsset(asset)) return null;
  const m = asset.metadata;
  const files = m.files as PackageFileEntry[];
  return {
    asset,
    name: asset.name,
    packageName: typeof m.packageName === "string" && m.packageName ? m.packageName : asset.name,
    targets: (m.targets as PackageTarget[] | undefined) ?? [],
    files,
    packageHash: m.packageHash as string,
    modelAssetId: m.modelAssetId as string | undefined,
    modelName: m.modelName as string | undefined,
    smokeCheck: m.smokeCheck as SmokeCheckResult | undefined,
    gateSummary: m.gateSummary as string | undefined,
    generatedAt: m.generatedAt as number | undefined,
    totalBytes: files.reduce((sum, f) => sum + f.size, 0),
  };
}

export function listPipelinePackages(projectId: string): PipelinePackage[] {
  return getProjectAssets(projectId)
    .map(describePackage)
    .filter((p): p is PipelinePackage => p !== null)
    .sort((a, b) => (b.generatedAt ?? 0) - (a.generatedAt ?? 0));
}

/** One stored file's bytes, or null when it has gone missing from browser storage. */
export async function readPackageFile(projectId: string, entry: PackageFileEntry): Promise<File | null> {
  const file = await getBlobByHash(projectId, entry.hash);
  return file ? new File([file], entry.name, { type: entry.contentType }) : null;
}

/** Zips stored files into one archive. Loads fflate on demand. Null when any file is missing. */
export async function zipEntries(projectId: string, files: PackageFileEntry[]): Promise<Blob | null> {
  const { zipSync } = await import("fflate");
  const entries: Record<string, Uint8Array> = {};
  for (const entry of files) {
    const file = await readPackageFile(projectId, entry);
    if (!file) return null;
    entries[entry.name] = new Uint8Array(await file.arrayBuffer());
  }
  const zipped = zipSync(entries);
  return new Blob([zipped.buffer as ArrayBuffer], { type: "application/zip" });
}

/** The whole package as one .zip. Null when any file is missing. */
export async function buildPackageZip(projectId: string, pkg: PipelinePackage): Promise<Blob | null> {
  return zipEntries(projectId, pkg.files);
}
