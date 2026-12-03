"use client";

// "archive" jobs: move an archived dataset's files to the project folder, or bring them back.
// Like bundle export, the folder handle (and a picked replacement file, when the archive moved)
// comes from the click and waits here by job id rather than in the persisted job input.

import { registerJobHandler } from "../runner";
import { useJobStore } from "../jobStore";
import { createByteReporter } from "../throughput";
import type { JobContext } from "../types";

export interface ArchiveJobInput {
  action: "offload" | "restore";
  datasetId: string;
  datasetName: string;
}

const pending = new Map<string, { folder: FileSystemDirectoryHandle; file?: File }>();
let registered = false;

export function registerArchiveJobHandler(): void {
  if (registered) return;
  registered = true;
  registerJobHandler("archive", async (ctx: JobContext) => {
    const input = ctx.job.input as ArchiveJobInput;
    const target = pending.get(ctx.job.id);
    if (!target) throw new Error("Folder access was lost when the page reloaded. Start this again from Archived in the library.");
    const archive = await import("@/lib/dataHub/bundle/archive");

    if (input.action === "offload") {
      let writing: ((b: number) => void) | null = null;
      let verifying: ((b: number) => void) | null = null;
      const { archive: meta } = await archive.offloadDataset(ctx.job.projectId, input.datasetId, target.folder, {
        signal: ctx.signal,
        onProgress: (stage, done, total) => {
          if (stage === "writing") {
            writing ??= createByteReporter(ctx.report, { total, stage: "Writing archive to disk…" });
            writing(done);
          } else {
            verifying ??= createByteReporter(ctx.report, { total, stage: "Checking the archive…" });
            verifying(done);
          }
        },
      });
      pending.delete(ctx.job.id);
      ctx.log("info", `Moved ${input.datasetName} to ${meta.bundlePath}; freed ${meta.freedBytes.toLocaleString()} bytes of browser storage.`);
      return { freedBytes: meta.freedBytes, bundlePath: meta.bundlePath };
    }

    let report: ((b: number) => void) | null = null;
    await archive.restoreDataset(ctx.job.projectId, input.datasetId, target.folder, {
      signal: ctx.signal,
      file: target.file,
      onProgress: (done, total) => {
        report ??= createByteReporter(ctx.report, { total, stage: "Restoring files…" });
        report(done);
      },
    });
    pending.delete(ctx.job.id);
    return { restored: input.datasetId };
  });
}

export function enqueueArchiveJob(projectId: string, input: ArchiveJobInput, folder: FileSystemDirectoryHandle, file?: File): string {
  const id = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `job-${Date.now()}`;
  pending.set(id, { folder, file });
  const title = `${input.action === "offload" ? "Archive to disk" : "Restore"} · ${input.datasetName}`;
  useJobStore.getState().enqueue({ id, projectId, kind: "archive", title, input });
  return id;
}
