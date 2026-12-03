// The first real job handler wired through lib/jobs' actual runner — every other job kind
// (import/extract/convert/profile/transform/export/sync) is still declared in JobKind but has no
// handler and nothing enqueues it yet; the code editor is the first caller of
// useJobStore.enqueue() (it reconciles transform storage when a project closes). Deliberately self-contained: gcProject (chunk 3) only ever touches a
// project's own per-project blobs/ directory and its `blobs` IDB rows — never DataHub.tsx's
// ingest path — so wiring this in carries none of the risk that rewiring addFile's ~30
// pushQueueItem/updateQueueItem call sites onto the job system would.

import { registerJobHandler } from "../runner";
import { gcProject } from "@/lib/dataHub/storage/opfs";
import type { JobContext } from "../types";

let registered = false;

export function registerGcJobHandler(): void {
  if (registered) return;
  registered = true;
  registerJobHandler("gc", async (ctx: JobContext) => {
    ctx.report({ unit: "files", done: 0, stage: "Scanning storage…" });
    const { deletedKeys, freedBytes, failedKeys } = await gcProject(ctx.job.projectId);
    if (failedKeys.length > 0) {
      ctx.log("warn", `${failedKeys.length} file(s) could not be removed: ${failedKeys.join(", ")}`);
    }
    ctx.report({ unit: "files", done: deletedKeys.length, total: deletedKeys.length, stage: "Done" });
    return { deletedKeys, freedBytes, failedKeys };
  });
}
