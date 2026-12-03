// The portable project as a zip, for a browser that cannot write to a folder (Firefox, Safari) or to hand to someone: `<project>.dlway-project.zip`, which the
// Desktop opens by extracting. It is not the Data Hub's `.dlway` bundle (that holds datasets only).
//
// Size policy (docs/module-plans/M3 §5.5): a zip is classic ZIP, under 4 GiB and 65,535 entries. A dataset version over 2 GB, or one with more files than a zip
// can hold, is left out of the archive, and `dlway.json` inside it says so: the version's `storage` is "external" and its files are not listed. The runner
// then reports DATA_NOT_PRESENT for it instead of failing on a missing file it does not know about.

import { ZipWriter, type ZipSink } from "@/lib/dataHub/bundle/zip";
import type { ExportedFile } from "./data/exportVersion";
import type { BuiltProject } from "./export";
import { sha256 } from "./hash";
import { projectSchema } from "./schema";

export const ZIP_DATA_LIMIT_BYTES = 2 * 1024 ** 3;
/** Entries a classic zip can hold, with room kept for the rest of the project. */
export const ZIP_MAX_ENTRIES = 60000;

export interface ZipPlan {
  /** What goes in the archive, `dlway.json` last. */
  files: ExportedFile[];
  /** Dataset versions left out (their folder), and why. */
  excluded: { path: string; reason: string }[];
}

/** Decides what the archive holds. `limits` is for tests. */
export async function planZip(built: BuiltProject, limits: { dataBytes?: number; entries?: number } = {}): Promise<ZipPlan> {
  const dataLimit = limits.dataBytes ?? ZIP_DATA_LIMIT_BYTES;
  const entryLimit = limits.entries ?? ZIP_MAX_ENTRIES;
  const excluded: ZipPlan["excluded"] = [];
  const leftOut = new Set<string>();

  const others = built.files.filter((f) => !f.path.startsWith("dlway/datasets/") && f.path !== "dlway.json");
  let entries = others.length + 1;
  for (const dataset of built.project.datasets) {
    for (const version of dataset.versions) {
      const folder = `${version.path}/`;
      const versionFiles = built.files.filter((f) => f.path.startsWith(folder));
      if (versionFiles.length === 0) continue;
      const bytes = versionFiles.reduce((sum, f) => sum + f.bytes.byteLength, 0);
      if (bytes > dataLimit) excluded.push({ path: version.path, reason: `${(bytes / 1024 ** 3).toFixed(1)} GB is more than the ${(dataLimit / 1024 ** 3).toFixed(0)} GB a zip carries` });
      else if (entries + versionFiles.length > entryLimit) excluded.push({ path: version.path, reason: `its ${versionFiles.length.toLocaleString()} files are more than a zip can hold` });
      else {
        entries += versionFiles.length;
        continue;
      }
      for (const f of versionFiles) leftOut.add(f.path);
    }
  }

  const files = built.files.filter((f) => f.path !== "dlway.json" && !leftOut.has(f.path));
  const excludedPaths = new Set(excluded.map((e) => e.path));
  const files_: Record<string, string> = {};
  for (const [path, hash] of Object.entries(built.project.files)) if (!leftOut.has(path)) files_[path] = hash;
  const project = projectSchema.parse({
    ...built.project,
    files: files_,
    datasets: built.project.datasets.map((d) => ({ ...d, versions: d.versions.map((v) => (excludedPaths.has(v.path) ? { ...v, storage: "external" as const } : v)) })),
  });
  files.push({ path: "dlway.json", bytes: new TextEncoder().encode(JSON.stringify(project, null, 2) + "\n") });
  return { files, excluded };
}

/** Writes the archive to `sink` (a stream to a file, or a collector for tests) and returns what it did. */
export async function writeProjectZip(built: BuiltProject, sink: ZipSink, onProgress?: (done: number, total: number) => void): Promise<ZipPlan & { bytes: number }> {
  const plan = await planZip(built);
  const zip = new ZipWriter(sink);
  let done = 0;
  for (const file of plan.files) {
    await zip.addBytes(file.path, file.bytes);
    onProgress?.(++done, plan.files.length);
  }
  await zip.finish();
  return { ...plan, bytes: zip.bytesWritten };
}

/** The hash of what was archived, for a download's checksum line. */
export async function zipContentHash(plan: ZipPlan): Promise<string> {
  const lines = plan.files.map((f) => f.path).join("\n");
  return `sha256:${await sha256(lines)}`;
}
