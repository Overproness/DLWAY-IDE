// Export to a bucket (W8): datasets written to a folder of a connected bucket, as their original files, as Parquet (tables), or as a .dlway bundle, straight from this browser.
//
// Outward-facing, so careful by construction: a connection must say it may be written to (and may limit where); nothing is ever deleted; and nothing is written over unless the person
// chose "replace". By default every name is checked before anything is sent and the export stops, having written nothing, when one is taken; each file is then sent create-only, so a
// file that appeared in the meantime is refused by the store rather than replaced. Each file is checked after it is sent: the bucket must hold it at the size that was sent.

import type { JobContext } from "@/lib/jobs/types";
import { createByteReporter } from "@/lib/jobs/throughput";
import { recordActivity } from "@/lib/governance/activity";
import type { DatasetVersion } from "@/lib/dataHub/model/types";
import { getBlobByHash } from "@/lib/dataHub/storage/opfs";
import { useDatasetStore } from "@/lib/dataHub/store/datasetStore";
import { requestForConnection } from "./connections";
import { headObject } from "./write";
import { sendFile, sentBefore } from "./writeRecord";
import { ObjectStoreError } from "./types";

export type BucketExportFormat = "original" | "parquet" | "bundle";

export interface BucketExportJobInput {
  bucketExport: true;
  connectionId: string;
  /** Each dataset's current version is written. */
  datasetIds: string[];
  /** The folder of the bucket ("exports/2026-11"), "" for the top. */
  folder: string;
  format: BucketExportFormat;
  /** A name that is taken: stop before writing anything (the default), give the new file a numbered name, or replace it. */
  onExisting: "fail" | "rename" | "replace";
}

export interface ExportFile {
  key: string;
  body: Blob;
  contentType?: string;
}

export interface BucketExportDeps {
  projectId: string;
  /** A table dataset's version as one Parquet file (the data engine writes it). */
  toParquet: (version: DatasetVersion) => Promise<Blob>;
  /** The datasets' current versions as one .dlway bundle. */
  toBundle: (datasetIds: string[]) => Promise<{ name: string; blob: Blob }>;
  fetchImpl?: typeof fetch;
}

/** A folder or a file name as part of a key: no slashes of its own, nothing empty, no dot segments. */
const safePart = (text: string) => text.replace(/[\\/]+/g, "-").trim().replace(/^\.+$/, "_") || "dataset";
export const joinKey = (...parts: string[]) =>
  parts
    .flatMap((p) => p.split("/"))
    .map((p) => p.trim())
    .filter((p) => p !== "" && p !== "." && p !== "..")
    .join("/");

/** What would be written, without writing it: the keys and their bytes. */
export async function planBucketExport(input: BucketExportJobInput, deps: BucketExportDeps): Promise<{ files: ExportFile[]; skipped: string[] }> {
  const store = useDatasetStore.getState();
  const files: ExportFile[] = [];
  const skipped: string[] = [];
  if (input.format === "bundle") {
    const { name, blob } = await deps.toBundle(input.datasetIds);
    return { files: [{ key: joinKey(input.folder, name), body: blob, contentType: "application/zip" }], skipped };
  }
  for (const id of input.datasetIds) {
    const dataset = store.datasets[id];
    const version = dataset ? store.versions[dataset.currentVersionId] : undefined;
    if (!dataset || !version) {
      skipped.push(`${id} (not found)`);
      continue;
    }
    if (input.format === "parquet") {
      if (!version.primaryAssetPath) {
        skipped.push(`${dataset.name} (a folder of files, not a table: export its original files instead)`);
        continue;
      }
      files.push({ key: joinKey(input.folder, `${safePart(dataset.name).replace(/\.[^.]+$/, "")}.parquet`), body: await deps.toParquet(version), contentType: "application/vnd.apache.parquet" });
      continue;
    }
    const assets = (await store.listAllAssets(version.treeId)).filter((a) => a.kind === "file");
    // one table file goes in the folder as itself; a dataset of many files keeps its layout in a folder named for it
    const own = version.primaryAssetPath && assets.length === 1 && input.datasetIds.length === 1 ? "" : safePart(dataset.name);
    for (const asset of assets) {
      if (!asset.blob) {
        skipped.push(`${dataset.name}/${asset.path} (read in place, not stored here)`);
        continue;
      }
      const blob = await getBlobByHash(deps.projectId, asset.blob.hash);
      if (!blob) {
        skipped.push(`${dataset.name}/${asset.path} (its bytes are not in this browser)`);
        continue;
      }
      files.push({ key: joinKey(input.folder, own, asset.path), body: blob, contentType: asset.blob.contentType });
    }
  }
  return { files, skipped };
}

/** Writes the export. Returns what was written, key by key. */
export async function runBucketExport(ctx: JobContext, input: BucketExportJobInput, deps: BucketExportDeps): Promise<{ written: { key: string; bytes: number; replaced: boolean; reconciled?: boolean }[]; skipped: string[] }> {
  const request = await requestForConnection(input.connectionId, { signal: ctx.signal, fetchImpl: deps.fetchImpl });
  const { connection } = request;
  if (!connection.allowWrites) throw new ObjectStoreError("forbidden", `“${connection.name}” is not set to allow writing. Turn writing on for it (Connections → Cloud storage) if exports should go there; nothing was written.`);
  if (connection.anonymous) throw new ObjectStoreError("forbidden", `“${connection.name}” is read with no key, and nothing can be written without one.`);
  const allowed = joinKey(connection.writePrefix ?? "");
  const folder = joinKey(input.folder);
  if (allowed && folder !== allowed && !folder.startsWith(`${allowed}/`)) {
    throw new ObjectStoreError("forbidden", `“${connection.name}” only allows writing under “${allowed}/”, and this export goes to “${folder || "(the top of the bucket)"}”. Nothing was written.`);
  }

  ctx.report({ unit: "steps", done: 0, total: 1, stage: input.format === "parquet" ? "Writing Parquet…" : input.format === "bundle" ? "Building the bundle…" : "Collecting files…" });
  const { files, skipped } = await planBucketExport(input, deps);
  if (files.length === 0) throw new Error(`Nothing to write${skipped.length ? `: ${skipped.join("; ")}` : ""}.`);
  const seen = new Set<string>();
  for (const f of files) {
    if (seen.has(f.key)) throw new Error(`Two files would be written as ${f.key}. Export the datasets one at a time, or into different folders.`);
    seen.add(f.key);
  }

  // the export is one writer: what it already put there with the same bytes (an export that stopped part-way and is run again) is reconciled, not written again
  const source = { kind: "export" as const, jobId: (ctx.job as { id?: string } | undefined)?.id ?? `export-${Date.now()}` };
  const plans = files.map((f) => ({ projectId: deps.projectId, source, connectionName: connection.name, key: f.key, body: f.body, contentType: f.contentType, onExisting: input.onExisting }));

  // names first: with "stop", one name taken by anything else means nothing is written at all
  if (input.onExisting === "fail") {
    const clash: string[] = [];
    for (const plan of plans) if ((await headObject(request, plan.key)) && !(await sentBefore(request, plan))) clash.push(plan.key);
    if (clash.length > 0) throw new ObjectStoreError("exists", `${clash.length === 1 ? `${clash[0]} is` : `${clash.length} of the files are`} already in “${connection.name}” (${clash.slice(0, 3).join(", ")}${clash.length > 3 ? "…" : ""}). Nothing was written. Choose another folder, or to number or replace them.`);
  }

  const total = files.reduce((n, f) => n + f.body.size, 0);
  const report = createByteReporter(ctx.report, { total, stage: `Writing ${files.length.toLocaleString()} file${files.length === 1 ? "" : "s"} to ${connection.bucket}…` });
  const written: { key: string; bytes: number; replaced: boolean; reconciled?: boolean }[] = [];
  let done = 0;
  try {
    for (const plan of plans) {
      ctx.signal.throwIfAborted();
      const result = await sendFile(request, { ...plan, onProgress: (bytes) => report(done + bytes) });
      done += plan.body.size;
      report(done);
      written.push({ key: result.key, bytes: result.bytes, replaced: result.outcome === "replaced", ...(result.outcome === "reconciled" ? { reconciled: true } : {}) });
    }
  } catch (error) {
    if (written.length > 0 && error instanceof Error) error.message = `${error.message} ${written.length} file${written.length === 1 ? " was" : "s were"} written before it stopped: ${written.slice(0, 5).map((w) => w.key).join(", ")}${written.length > 5 ? "…" : ""}. Exporting again does not write them again.`;
    throw error;
  }
  // what was sent, apart from the files that were already there (reconciled, not sent)
  const fresh = written.filter((w) => !w.reconciled);
  const kept = written.length - fresh.length;
  const sentBytes = fresh.reduce((n, w) => n + w.bytes, 0);
  const where = `${connection.bucket}${folder ? `/${folder}` : ""}`;
  if (fresh.length > 0) void recordActivity(deps.projectId, { kind: "export", action: `Exported ${fresh.length} file${fresh.length === 1 ? "" : "s"} to ${connection.name}`, target: "Export to a bucket", detail: `${sentBytes.toLocaleString("en-US")} bytes under ${folder || "the top of the bucket"}` });
  const keptText = kept ? `${kept} file${kept === 1 ? " was" : "s were"} already there from an earlier export with the same content, not written again.` : "";
  ctx.log("info", `${fresh.length > 0 ? `Wrote ${fresh.length.toLocaleString()} file${fresh.length === 1 ? "" : "s"} (${sentBytes.toLocaleString()} bytes) to ${where}.${keptText ? ` ${keptText}` : ""}` : `Nothing new to write to ${where}: ${keptText}`}${skipped.length ? ` Left out: ${skipped.join("; ")}.` : ""}`);
  return { written, skipped };
}
