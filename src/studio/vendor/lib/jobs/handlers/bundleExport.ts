"use client";

// The "export" job: writes a .dlway bundle. The save target (a picked file handle, a project
// subfolder, or an in-memory download) has to be chosen during the click, before the job starts,
// and file handles aren't something to persist with the job — so targets wait here, keyed by job
// id. A job reloaded from IndexedDB without its target fails with a clear "export again".

import { registerJobHandler } from "../runner";
import { useJobStore } from "../jobStore";
import { createByteReporter } from "../throughput";
import type { JobContext } from "../types";
import type { BundleTarget, ExportSelection } from "@/lib/dataHub/bundle/exportBundle";
import type { BucketExportJobInput } from "@/lib/objectStore/exportJob";

export interface BundleExportJobInput {
  selections: ExportSelection[];
  fileName: string;
}

const targets = new Map<string, BundleTarget>();
let registered = false;

export function registerBundleExportJobHandler(): void {
  if (registered) return;
  registered = true;
  registerJobHandler("export", async (ctx: JobContext) => {
    // Export to a bucket: no save target to wait for; the connection is named in the input and its key read now.
    if ((ctx.job.input as { bucketExport?: boolean }).bucketExport) return runBucketExportJob(ctx);
    const input = ctx.job.input as BundleExportJobInput;
    const target = targets.get(ctx.job.id);
    if (!target) throw new Error("The save location was lost when the page reloaded. Export the bundle again.");
    const { planExport, exportToTarget } = await import("@/lib/dataHub/bundle/exportBundle");
    ctx.report({ unit: "steps", done: 0, stage: "Collecting versions…" });
    const plan = await planExport(input.selections);
    let report: ((bytes: number) => void) | null = null;
    const bytes = await exportToTarget(ctx.job.projectId, plan, target, {
      signal: ctx.signal,
      onProgress: (done, total) => {
        report ??= createByteReporter(ctx.report, { total, stage: `Writing ${input.fileName}…` });
        report(done);
      },
    });
    ctx.log("info", `Wrote ${input.fileName} (${plan.entries.length} dataset${plan.entries.length === 1 ? "" : "s"}, ${bytes.toLocaleString()} bytes).`);
    // Kept until success, so Retry on a failed export writes to the same place.
    targets.delete(ctx.job.id);
    return { bytes, fileName: input.fileName, target: target.kind };
  });
}

export function enqueueBundleExport(projectId: string, input: BundleExportJobInput, target: BundleTarget): string {
  const id = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `job-${Date.now()}`;
  targets.set(id, target);
  useJobStore.getState().enqueue({ id, projectId, kind: "export", title: input.fileName, input });
  return id;
}

/** Enqueues an export to a bucket (lib/objectStore/exportJob.ts). */
export function enqueueBucketExport(projectId: string, input: BucketExportJobInput, title: string): string {
  const id = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `job-${Date.now()}`;
  useJobStore.getState().enqueue({ id, projectId, kind: "export", title, input });
  return id;
}

async function runBucketExportJob(ctx: JobContext) {
  const input = ctx.job.input as BucketExportJobInput;
  const projectId = ctx.job.projectId;
  const [{ runBucketExport }, { createEngine }, { withScopedFiles }, { registerDatasetVersionTable }, { copySelectToParquet }, bundle] = await Promise.all([
    import("@/lib/objectStore/exportJob"),
    import("@/lib/dataHub/engine"),
    import("@/lib/dataHub/engine/scopedFiles"),
    import("@/lib/pipelines/assets/registerDatasetVersionTable"),
    import("@/lib/dataHub/engine/convert"),
    import("@/lib/dataHub/bundle/exportBundle"),
  ]);
  const result = await runBucketExport(ctx, input, {
    projectId,
    toParquet: async (version) => {
      const engine = withScopedFiles(await createEngine());
      try {
        const sql = await registerDatasetVersionTable(projectId, version, engine, `export-${version.id}-${Date.now()}`);
        const { bytes } = await copySelectToParquet(engine, `SELECT * FROM ${sql}`);
        return new Blob([bytes as BlobPart], { type: "application/vnd.apache.parquet" });
      } finally {
        await engine.close().catch(() => {});
      }
    },
    toBundle: async (datasetIds) => {
      const { useDatasetStore } = await import("@/lib/dataHub/store/datasetStore");
      const state = useDatasetStore.getState();
      const plan = await bundle.planExport(datasetIds.map((id) => ({ datasetId: id, versionIds: [state.datasets[id]?.currentVersionId].filter((v): v is string => !!v) })));
      const chunks: Uint8Array[] = [];
      await bundle.writeBundle(projectId, plan, async (c) => void chunks.push(c.slice()), { signal: ctx.signal });
      return { name: bundle.bundleFileName(datasetIds.map((id) => state.datasets[id]?.name ?? id)), blob: new Blob(chunks as BlobPart[], { type: "application/zip" }) };
    },
  });
  // files an earlier export already put there with the same content are counted apart: they were not sent again. The summary is what the Jobs panel shows for the finished job.
  const written = result.written.filter((w) => !w.reconciled).length;
  const alreadyThere = result.written.length - written;
  const files = (n: number) => `${n} file${n === 1 ? "" : "s"}`;
  const summary = written > 0 ? `${files(written)} written${alreadyThere ? `, ${alreadyThere} already there` : ""}` : `nothing new: ${files(alreadyThere)} already there`;
  return { written, alreadyThere, keys: result.written.map((w) => w.key), summary };
}
